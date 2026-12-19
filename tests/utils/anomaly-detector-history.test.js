const fs = require('fs');
const path = require('path');

jest.mock('../../src/utils/log-rotate', () => ({ appendRotated: jest.fn() }));
jest.mock('../../src/utils/resilient-notify', () => ({ resilientNotify: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../src/utils/audit-log', () => ({ appendAuditLog: jest.fn() }));

const { reportAnomaly } = require('../../src/utils/anomaly-detector');
const { logger } = require('../../src/utils/logger');

const HISTORY_PATH = path.join(__dirname, '../../logs/anomaly-history.json');

async function waitForPersistedProbe() {
  for (let i = 0; i < 100; i++) {
    try {
      const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf-8'));
      if (Array.isArray(raw) && raw.some((entry) => entry && entry.type === 'probe_type')) return raw;
    } catch (_) {}
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for anomaly history persistence');
}

describe('anomaly-detector history root shape', () => {
  let backup = null;

  beforeEach(() => {
    backup = fs.existsSync(HISTORY_PATH) ? fs.readFileSync(HISTORY_PATH) : null;
    fs.rmSync(HISTORY_PATH, { force: true });
  });

  afterEach(() => {
    if (backup) fs.writeFileSync(HISTORY_PATH, backup);
    else fs.rmSync(HISTORY_PATH, { force: true });
  });

  for (const root of [null, {}, 'x', 42, true]) {
    it(`normalizes non-array root ${JSON.stringify(root)} before appending`, async () => {
      fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
      fs.writeFileSync(HISTORY_PATH, JSON.stringify(root));
      reportAnomaly('probe_type', { root });
      const history = await waitForPersistedProbe();
      expect(history).toHaveLength(1);
      expect(history[0].type).toBe('probe_type');
    });
  }

  it('preserves existing entries when the root is already an array', async () => {
    fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
    fs.writeFileSync(HISTORY_PATH, JSON.stringify([{ time: 't', type: 'existing', detail: {} }]));
    reportAnomaly('probe_type', {});
    const history = await waitForPersistedProbe();
    expect(history).toHaveLength(2);
    expect(history[0].type).toBe('existing');
    expect(history[1].type).toBe('probe_type');
  });

  it('normalizes an over-cap persisted history back to the newest 1000 entries', async () => {
    fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
    const seed = Array.from({ length: 1200 }, (_, i) => ({
      time: `seed-${i}`,
      type: 'seed',
      detail: {},
    }));
    fs.writeFileSync(HISTORY_PATH, JSON.stringify(seed));
    reportAnomaly('probe_type', {});
    const history = await waitForPersistedProbe();
    expect(history).toHaveLength(1000);
    expect(history[0].time).toBe('seed-201');
    expect(history[999].type).toBe('probe_type');
  });

  it('quarantines unparseable history with a reason instead of overwriting the evidence', async () => {
    const dir = path.dirname(HISTORY_PATH);
    fs.mkdirSync(dir, { recursive: true });
    const corruptPayload = `{broken-anomaly-${process.pid}-${Date.now()}`;
    fs.writeFileSync(HISTORY_PATH, corruptPayload);
    const before = new Set(
      fs.readdirSync(dir).filter((name) => name.startsWith('anomaly-history.json.corrupt-'))
    );
    const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
    let created = [];
    try {
      reportAnomaly('probe_type', {});
      const history = await waitForPersistedProbe();
      expect(history).toHaveLength(1);
      expect(history[0].type).toBe('probe_type');

      created = fs.readdirSync(dir)
        .filter((name) => name.startsWith('anomaly-history.json.corrupt-') && !before.has(name));
      expect(created).toHaveLength(1);
      expect(fs.readFileSync(path.join(dir, created[0]), 'utf-8')).toBe(corruptPayload);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('corrupt anomaly-history.json quarantined'),
        expect.objectContaining({
          error: expect.any(String),
          quarantinedTo: expect.stringContaining('anomaly-history.json.corrupt-'),
        })
      );
    } finally {
      errorSpy.mockRestore();
      for (const name of created) {
        try { fs.unlinkSync(path.join(dir, name)); } catch (_) {}
      }
    }
  });
});
