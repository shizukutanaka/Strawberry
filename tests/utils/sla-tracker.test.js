// sla-tracker の updateSLA / 配線テスト。
// - /health 相当の fetch を mock して up/down 集計を検証
// - 再入ガード: checkAlive 滞留中の2回目呼び出しがカウンタを進めないこと
// - startSLATracker が NODE_ENV=test ではタイマーを張らないこと
const fs = require('fs');
const path = require('path');

const { resolveDataDir } = require('../../src/db/json/data-dir');
const SLA_PATH = path.join(resolveDataDir(), 'sla.json');
const tracker = require('../../src/utils/sla-tracker');
const { logger } = require('../../src/utils/logger');

function readSLA() {
  return JSON.parse(fs.readFileSync(SLA_PATH, 'utf-8'));
}

describe('sla-tracker', () => {
  let savedFile = null;
  let fetchSpy;

  beforeAll(() => {
    savedFile = fs.existsSync(SLA_PATH) ? fs.readFileSync(SLA_PATH, 'utf-8') : null;
    fs.writeFileSync(SLA_PATH, JSON.stringify({ total: 0, up: 0, down: 0, history: [] }));
  });
  afterAll(() => {
    if (savedFile === null) {
      try { fs.unlinkSync(SLA_PATH); } catch (_) {}
    } else {
      fs.writeFileSync(SLA_PATH, savedFile);
    }
  });
  afterEach(() => {
    if (fetchSpy) fetchSpy.mockRestore();
    fetchSpy = undefined;
    fs.writeFileSync(SLA_PATH, JSON.stringify({ total: 0, up: 0, down: 0, history: [] }));
  });

  it('updateSLA counts a healthy /health as up', async () => {
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true });
    await tracker.updateSLA();
    const sla = readSLA();
    expect(sla.total).toBe(1);
    expect(sla.up).toBe(1);
    expect(sla.down).toBe(0);
    expect(tracker.getSLAStats().uptimeRate).toBe(1);
  });

  it('updateSLA counts a failed /health as down', async () => {
    fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unreachable'));
    await tracker.updateSLA();
    const sla = readSLA();
    expect(sla.total).toBe(1);
    expect(sla.down).toBe(1);
  });

  it('re-entrant updateSLA calls do not double-count while a check is in flight', async () => {
    let resolveFetch;
    fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(
      () => new Promise((r) => { resolveFetch = r; })
    );
    const first = tracker.updateSLA();
    const second = tracker.updateSLA(); // checkAlive 滞留中 — ガードで即 return
    await second; // 早期 return を待つ
    resolveFetch({ ok: true });
    await first;
    const sla = readSLA();
    expect(sla.total).toBe(1); // 2回呼んでも1回分しかカウントしない
  });

  describe('loadSLA shape guard (malformed but parseable JSON)', () => {
    const malformedCases = [
      ['null', 'null'],
      ['array', '[]'],
      ['missing history', JSON.stringify({ total: 3, up: 2, down: 1 })],
      ['history as string', JSON.stringify({ total: 3, up: 2, down: 1, history: 'x' })],
      ['string counters', JSON.stringify({ total: '5', up: '4', down: '1', history: [] })],
    ];

    for (const [label, contents] of malformedCases) {
      it(`getSLAStats does not throw and updateSLA writes back correct types for ${label}`, async () => {
        fs.writeFileSync(SLA_PATH, contents);
        expect(() => tracker.getSLAStats()).not.toThrow();
        const stats = tracker.getSLAStats();
        expect(typeof stats.total).toBe('number');
        expect(typeof stats.up).toBe('number');
        expect(typeof stats.down).toBe('number');

        fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true });
        await tracker.updateSLA();
        const sla = readSLA();
        expect(typeof sla.total).toBe('number');
        expect(typeof sla.up).toBe('number');
        expect(typeof sla.down).toBe('number');
        expect(sla.total).toBe(stats.total + 1);
        expect(sla.up).toBe(stats.up + 1);
        expect(Array.isArray(sla.history)).toBe(true);
        expect(sla.history).toHaveLength(1);
        expect(sla.history[0].alive).toBe(true);
      });
    }
  });

  it('quarantines unparseable sla.json with a reason instead of overwriting the history', async () => {
    const dir = path.dirname(SLA_PATH);
    const corruptPayload = `{broken-sla-${process.pid}-${Date.now()}`;
    fs.writeFileSync(SLA_PATH, corruptPayload);
    const before = new Set(
      fs.readdirSync(dir).filter((name) => name.startsWith('sla.json.corrupt-'))
    );
    const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true });
    let created = [];
    try {
      await tracker.updateSLA();
      const sla = readSLA();
      expect(sla.total).toBe(1);
      expect(sla.up).toBe(1);

      created = fs.readdirSync(dir)
        .filter((name) => name.startsWith('sla.json.corrupt-') && !before.has(name));
      expect(created).toHaveLength(1);
      expect(fs.readFileSync(path.join(dir, created[0]), 'utf-8')).toBe(corruptPayload);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('corrupt sla.json quarantined'),
        expect.objectContaining({
          error: expect.any(String),
          quarantinedTo: expect.stringContaining('sla.json.corrupt-'),
        })
      );
    } finally {
      errorSpy.mockRestore();
      for (const name of created) {
        try { fs.unlinkSync(path.join(dir, name)); } catch (_) {}
      }
    }
  });

  describe('normalizeSLA history cap', () => {
    it('trims an over-cap history to the latest 1440 entries, dropping the oldest', () => {
      const oversized = Array.from({ length: 1441 }, (_, i) => ({ time: `t${i}`, alive: true }));
      const normalized = tracker.normalizeSLA({ total: 1, up: 1, down: 0, history: oversized });
      expect(normalized.history).toHaveLength(1440);
      expect(normalized.history[0].time).toBe('t1');
      expect(normalized.history[1439].time).toBe('t1440');
    });

    it('leaves an at-or-under-cap history unchanged', () => {
      const atCap = Array.from({ length: 1440 }, (_, i) => ({ time: `t${i}`, alive: i % 2 === 0 }));
      const normalized = tracker.normalizeSLA({ total: 1, up: 1, down: 0, history: atCap });
      expect(normalized.history).toEqual(atCap);
    });
  });

  it('startSLATracker installs no interval under NODE_ENV=test', () => {
    const spy = jest.spyOn(global, 'setInterval');
    tracker.startSLATracker();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });


  it('PORT が不正でも server 側の既定 3000 とはぐれず健康チェック URL を固定する', async () => {
    const saved = process.env.PORT;
    process.env.PORT = 'abc';
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true });
    try {
      await tracker.updateSLA();
      expect(fetchSpy).toHaveBeenCalledWith('http://localhost:3000/health', expect.any(Object));
    } finally {
      if (saved === undefined) delete process.env.PORT;
      else process.env.PORT = saved;
    }
  });

  it('_resolvePort は config.js と同じ 1–65535 の整数契約を使う', () => {
    expect(tracker._resolvePort({})).toBe(3000);
    expect(tracker._resolvePort({ PORT: '3010' })).toBe(3010);
    for (const raw of ['abc', 'NaN', 'Infinity', '0', '-1', '65536', '3000.5']) {
      expect(tracker._resolvePort({ PORT: raw })).toBe(3000);
    }
  });
});
