// GPU障害履歴記録・取得の自動テスト雛形（Jest）
const fs = require('fs');
const path = require('path');
const { recordGpuError, getGpuErrorHistory } = require('../../src/gpu/gpu-error-history');
const { logger } = require('../../src/utils/logger');

const HISTORY_PATH = path.join(__dirname, '../../logs/gpu-error-history.json');

function expectGpuErrorHistoryEntryContract(entry) {
  expect(Object.keys(entry).sort()).toEqual(['context', 'error', 'stack', 'time']);
  expect(new Date(entry.time).toISOString()).toBe(entry.time);
  expect(typeof entry.error).toBe('string');
  expect(entry.stack === null || typeof entry.stack === 'string').toBe(true);
  expect(entry.context).not.toBeNull();
  expect(typeof entry.context).toBe('object');
  expect(Array.isArray(entry.context)).toBe(false);
}

describe('GPU障害履歴', () => {
  beforeEach(() => {
    if (fs.existsSync(HISTORY_PATH)) fs.unlinkSync(HISTORY_PATH);
  });

  it('障害記録・履歴取得ができる', async () => {
    await recordGpuError('gpu-1', 'overheat', { temp: 99 });
    await recordGpuError('gpu-1', 'fan error', { fan: 0 });
    const hist = getGpuErrorHistory('gpu-1');
    expect(hist.length).toBe(2);
    expect(hist[0].error).toBe('overheat');
    expect(hist[1].context.fan).toBe(0);
  });

  it('履歴は最大100件でローテーション', async () => {
    for (let i = 0; i < 110; ++i) await recordGpuError('gpu-2', `err${i}`);
    const hist = getGpuErrorHistory('gpu-2');
    expect(hist.length).toBe(100);
    expect(hist[0].error).toBe('err10');
    expect(hist[99].error).toBe('err109');
  });

  it('読み込み時もGPU別履歴を新しい100件へ制限し、切り捨て件数を警告ログへ出す', async () => {
    fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
    const oversized = Array.from({ length: 150 }, (_, i) => ({
      time: `t${i}`, error: `old-${i}`, stack: null, context: {}
    }));
    fs.writeFileSync(HISTORY_PATH, JSON.stringify({ oversized, other: [] }));
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});

    try {
      const read = getGpuErrorHistory('oversized');
      expect(read).toHaveLength(100);
      expect(read[0].error).toBe('old-50');
      expect(read[99].error).toBe('old-149');
      expect(warnSpy).toHaveBeenCalledWith(
        '[GPUエラー履歴] persisted history truncated to cap: gpuId="oversized" originalCount=150 droppedCount=50 keptCount=100',
        {
          truncations: [{
            gpuId: 'oversized',
            originalCount: 150,
            droppedCount: 50,
            keptCount: 100
          }]
        }
      );

      await recordGpuError('other', 'unrelated-write');
      const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf-8'));
      expect(raw.oversized).toHaveLength(100);
      expect(raw.oversized[0].error).toBe('old-50');
      expect(raw.oversized[99].error).toBe('old-149');
      expect(raw.other).toHaveLength(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('上限以内の履歴では切り捨て警告を出さない', () => {
    fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
    const entries = Array.from({ length: 100 }, (_, i) => ({
      time: `t${i}`, error: `kept-${i}`, stack: null, context: {}
    }));
    fs.writeFileSync(HISTORY_PATH, JSON.stringify({ withinCap: entries }));
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});

    try {
      expect(getGpuErrorHistory('withinCap')).toHaveLength(100);
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('producer が書く要素形を将来 reader 用の契約として固定する', async () => {
    await recordGpuError('contract-string', 'string-error', { source: 'string-producer' });
    await recordGpuError('contract-error-object', new Error('object-error'), { orderId: 'order-1' });

    const stringEntry = getGpuErrorHistory('contract-string')[0];
    const errorObjectEntry = getGpuErrorHistory('contract-error-object')[0];
    expectGpuErrorHistoryEntryContract(stringEntry);
    expectGpuErrorHistoryEntryContract(errorObjectEntry);
    expect(stringEntry.error).toBe('string-error');
    expect(stringEntry.stack).toBeNull();
    expect(errorObjectEntry.error).toBe('object-error');
    expect(typeof errorObjectEntry.stack).toBe('string');
    expect(errorObjectEntry.context).toEqual({ orderId: 'order-1' });
  });

  it('並行 recordGpuError がエントリを失わない（lost-update 回帰）', async () => {
    // health/liveness 両モニタが同時発火し得る。ロック無しだと read-modify-write で
    // 後勝ちとなり一方のエントリが消える。
    await Promise.all(
      Array.from({ length: 50 }, (_, i) => recordGpuError(`gpu-par-${i}`, `err${i}`))
    );
    const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf-8'));
    expect(Object.keys(raw).filter(k => k.startsWith('gpu-par-'))).toHaveLength(50);
  });

  it('破損した履歴ファイルは .corrupt-* へ退避され上書きされない', async () => {
    fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
    fs.writeFileSync(HISTORY_PATH, '{broken json!!!');
    await recordGpuError('gpu-x', 'after-corruption');
    const files = fs.readdirSync(path.dirname(HISTORY_PATH));
    const quarantined = files.filter(f => f.startsWith('gpu-error-history.json.corrupt-'));
    expect(quarantined.length).toBeGreaterThanOrEqual(1);
    // 退避ファイルは破損のまま保持（証跡）
    expect(fs.readFileSync(path.join(path.dirname(HISTORY_PATH), quarantined[0]), 'utf-8'))
      .toBe('{broken json!!!');
    // 新規履歴は正常に再開している
    expect(getGpuErrorHistory('gpu-x').length).toBe(1);
    // 後始末
    for (const f of quarantined) fs.unlinkSync(path.join(path.dirname(HISTORY_PATH), f));
  });

  it('未知 gpuId が MAX_GPU_KEYS(1000) 超の新規鍵を作る場合は最古鍵を除き件数を警告する', async () => {
    fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
    const seed = {};
    for (let i = 0; i < 1000; i++) {
      seed[`old-${i}`] = [{
        time: 't',
        error: `secret-body-${i}`,
        stack: `secret-stack-${i}`,
        context: { secret: `secret-context-${i}` }
      }];
    }
    fs.writeFileSync(HISTORY_PATH, JSON.stringify(seed));
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});

    try {
      await recordGpuError('brand-new-gpu', 'overflow');
      const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf-8'));
      expect(Object.keys(raw)).toHaveLength(1000);
      expect(raw['old-0']).toBeUndefined();   // 最古の挿入キーが除かれた
      expect(raw['old-1']).toBeDefined();
      expect(raw['brand-new-gpu']).toHaveLength(1);

      const message = '[GPUエラー履歴] GPU key eviction removed old keys: inputGpuCount=1000 evictedGpuCount=1 evictedEntryCount=1 resultingGpuCount=1000 maxGpuKeys=1000';
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(message, {
        eviction: {
          inputGpuCount: 1000,
          evictedGpuCount: 1,
          evictedEntryCount: 1,
          resultingGpuCount: 1000,
          maxGpuKeys: 1000
        }
      });
      expect(message).not.toContain('old-0');
      expect(message).not.toContain('secret-body');
      expect(message).not.toContain('secret-stack');
      expect(message).not.toContain('secret-context');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('既存履歴が既に上限超過している場合は上限まで戻し、複数鍵の eviction を1回の警告へ集約する', async () => {
    fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
    const seed = {};
    for (let i = 0; i < 1200; i++) seed[`old-${i}`] = [{ time: 't', error: 'e', stack: null, context: {} }];
    fs.writeFileSync(HISTORY_PATH, JSON.stringify(seed));
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});

    try {
      await recordGpuError('brand-new-gpu', 'overflow');
      const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf-8'));
      expect(Object.keys(raw)).toHaveLength(1000);
      expect(raw['brand-new-gpu']).toHaveLength(1);
      // 最古の201キーが除かれ、残りは上限内
      expect(raw['old-200']).toBeUndefined();
      expect(raw['old-201']).toBeDefined();

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        '[GPUエラー履歴] GPU key eviction removed old keys: inputGpuCount=1200 evictedGpuCount=201 evictedEntryCount=201 resultingGpuCount=1000 maxGpuKeys=1000',
        {
          eviction: {
            inputGpuCount: 1200,
            evictedGpuCount: 201,
            evictedEntryCount: 201,
            resultingGpuCount: 1000,
            maxGpuKeys: 1000
          }
        }
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('既に上限超過している履歴は既存鍵への書き込みでも上限まで戻る', async () => {
    fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
    const seed = {};
    for (let i = 0; i < 1200; i++) seed[`old-${i}`] = [{ time: 't', error: 'e', stack: null, context: {} }];
    fs.writeFileSync(HISTORY_PATH, JSON.stringify(seed));
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});

    try {
      await recordGpuError('old-500', 'existing-key-write');
      const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf-8'));
      expect(Object.keys(raw)).toHaveLength(1000);
      // 最古の200キーが除かれ、記録対象の履歴は保持されたまま追記される
      expect(raw['old-199']).toBeUndefined();
      expect(raw['old-200']).toBeDefined();
      expect(raw['old-500']).toHaveLength(2);
      expect(raw['old-500'][1].error).toBe('existing-key-write');

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        '[GPUエラー履歴] GPU key eviction removed old keys: inputGpuCount=1200 evictedGpuCount=200 evictedEntryCount=200 resultingGpuCount=1000 maxGpuKeys=1000',
        {
          eviction: {
            inputGpuCount: 1200,
            evictedGpuCount: 200,
            evictedEntryCount: 200,
            resultingGpuCount: 1000,
            maxGpuKeys: 1000
          }
        }
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('上限超過時に記録対象が最古鍵でも自分自身は除去されない', async () => {
    fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
    const seed = {};
    for (let i = 0; i < 1200; i++) seed[`old-${i}`] = [{ time: 't', error: 'e', stack: null, context: {} }];
    fs.writeFileSync(HISTORY_PATH, JSON.stringify(seed));
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});

    try {
      await recordGpuError('old-0', 'oldest-key-write');
      const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf-8'));
      expect(Object.keys(raw)).toHaveLength(1000);
      // 最古鍵である記録対象は残り、除去は次の古い鍵から行われる
      expect(raw['old-0']).toHaveLength(2);
      expect(raw['old-0'][1].error).toBe('oldest-key-write');
      expect(raw['old-1']).toBeUndefined();
      expect(raw['old-200']).toBeUndefined();
      expect(raw['old-201']).toBeDefined();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('整数様キーが混ざっても eviction は列挙順でなく最古エントリ時刻の鍵から除く', async () => {
    // JS のプロパティ列挙では整数様キー（"3" 等）が数値順に先行するため、
    // Object.keys の順序を「古さ」とみなすと最近の整数様キーを最古と誤認する。
    // 挿入順は gpu-true-oldest → "7" → "3" → "42" → filler-* で、
    // 時刻も gpu-true-oldest が最古。"3" は挿入3番目・時刻も新しい側。
    fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
    const entry = (iso) => [{ time: iso, error: 'e', stack: null, context: {} }];
    const seed = {};
    seed['gpu-true-oldest'] = entry('2020-01-01T00:00:00.000Z');
    seed['7'] = entry('2024-01-01T00:00:00.000Z');
    seed['3'] = entry('2025-01-01T00:00:00.000Z');
    seed['42'] = entry('2026-01-01T00:00:00.000Z');
    for (let i = 0; i < 996; i++) seed[`filler-${i}`] = entry('2023-01-01T00:00:00.000Z');
    fs.writeFileSync(HISTORY_PATH, JSON.stringify(seed));
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});

    try {
      await recordGpuError('brand-new-gpu', 'overflow');
      const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf-8'));
      expect(Object.keys(raw)).toHaveLength(1000);
      expect(raw['gpu-true-oldest']).toBeUndefined(); // 最古エントリ時刻の鍵が除かれた
      expect(raw['3']).toBeDefined();  // 列挙順で先行する整数様キーでも新しいものは残る
      expect(raw['7']).toBeDefined();
      expect(raw['42']).toBeDefined();
      expect(raw['brand-new-gpu']).toHaveLength(1);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        '[GPUエラー履歴] GPU key eviction removed old keys: inputGpuCount=1000 evictedGpuCount=1 evictedEntryCount=1 resultingGpuCount=1000 maxGpuKeys=1000',
        {
          eviction: {
            inputGpuCount: 1000,
            evictedGpuCount: 1,
            evictedEntryCount: 1,
            resultingGpuCount: 1000,
            maxGpuKeys: 1000
          }
        }
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('整数様キー同士でも数値順でなく時刻順に除き、時刻の無い鍵は先に除く', async () => {
    // "2" は数値順では "10" より前だが時刻は最古、"10" は最新。
    // "no-evidence"（空配列＝時刻の証跡なし）は最後に挿入されても先に除かれる。
    fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
    const entry = (iso) => [{ time: iso, error: 'e', stack: null, context: {} }];
    const seed = {};
    seed['10'] = entry('2026-01-01T00:00:00.000Z');
    seed['2'] = entry('2020-01-01T00:00:00.000Z');
    for (let i = 0; i < 998; i++) seed[`filler-${i}`] = entry('2023-01-01T00:00:00.000Z');
    seed['no-evidence'] = [];
    fs.writeFileSync(HISTORY_PATH, JSON.stringify(seed));
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});

    try {
      await recordGpuError('brand-new-gpu', 'overflow');
      const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf-8'));
      expect(Object.keys(raw)).toHaveLength(1000);
      // 除去は2件: 時刻なし → 最古時刻 "2" の順。数値順の先行だけでは決まらない
      expect(raw['no-evidence']).toBeUndefined();
      expect(raw['2']).toBeUndefined();
      expect(raw['10']).toBeDefined();
      expect(raw['filler-0']).toBeDefined();
      expect(raw['brand-new-gpu']).toHaveLength(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('上限ちょうどの履歴への既存鍵書き込みでは eviction も警告も出ない', async () => {
    fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
    const seed = {};
    for (let i = 0; i < 1000; i++) seed[`old-${i}`] = [{ time: 't', error: 'e', stack: null, context: {} }];
    fs.writeFileSync(HISTORY_PATH, JSON.stringify(seed));
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});

    try {
      await recordGpuError('old-500', 'at-cap-write');
      const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf-8'));
      expect(Object.keys(raw)).toHaveLength(1000);
      expect(raw['old-0']).toBeDefined();
      expect(raw['old-500']).toHaveLength(2);
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  for (const root of [null, [], 'x', 42, true]) {
    it(`normalizes non-object root ${JSON.stringify(root)} before recording`, async () => {
      fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
      fs.writeFileSync(HISTORY_PATH, JSON.stringify(root));
      await recordGpuError('probe-gpu', 'root-shape');
      const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf-8'));
      expect(Array.isArray(raw)).toBe(false);
      expect(raw['probe-gpu']).toHaveLength(1);
      expect(getGpuErrorHistory('probe-gpu')).toHaveLength(1);
    });
  }

  for (const [label, value] of [
    ['object', { legacy: true }],
    ['string', 'corrupt'],
    ['number', 42],
    ['boolean', true]
  ]) {
    it(`normalizes non-array GPU history value ${label} on read and write`, async () => {
      fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
      fs.writeFileSync(HISTORY_PATH, JSON.stringify({
        probe: value,
        healthy: [{ time: 't', error: 'kept', stack: null, context: {} }]
      }));

      expect(Array.isArray(getGpuErrorHistory('probe'))).toBe(true);
      await recordGpuError('probe', 'value-shape');

      const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf-8'));
      expect(raw.probe).toHaveLength(1);
      expect(raw.probe[0].error).toBe('value-shape');
      expect(raw.healthy).toHaveLength(1);
      expect(raw.healthy[0].error).toBe('kept');
    });
  }
});
