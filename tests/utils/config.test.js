// tests/utils/config.test.js
// config.json マージの回帰テスト。旧実装は { ...defaultConfig, ...fileConfig }
// の浅いマージで、部分ファイルが兄弟既定値を全消しし、かつ getConfig の
// fileConfig || envConfig で環境変数オーバーライドを丸ごと捨てていた。
const { _deepMergeConfig } = require('../../src/utils/config');

describe('deepMergeConfig', () => {
  const base = {
    server: { port: 3000, host: 'localhost', corsOrigins: '*', rateLimitMax: 100 },
    gpu: { minMemoryGB: 4 },
    list: [1, 2],
  };

  it('overrides a nested key while preserving sibling defaults', () => {
    const out = _deepMergeConfig(base, { server: { port: 4000 } });
    expect(out.server.port).toBe(4000);
    // 旧実装はここが全て undefined になっていた
    expect(out.server.host).toBe('localhost');
    expect(out.server.corsOrigins).toBe('*');
    expect(out.server.rateLimitMax).toBe(100);
    expect(out.gpu.minMemoryGB).toBe(4);
  });

  it('replaces arrays wholesale instead of element-merging them', () => {
    const out = _deepMergeConfig(base, { list: [9] });
    expect(out.list).toEqual([9]);
  });

  it('adds new sections and keeps scalars override-able', () => {
    const out = _deepMergeConfig(base, { newSection: { a: 1 }, gpu: { minMemoryGB: 8 } });
    expect(out.newSection.a).toBe(1);
    expect(out.gpu.minMemoryGB).toBe(8);
  });

  it('does not mutate the base object', () => {
    _deepMergeConfig(base, { server: { port: 4000 } });
    expect(base.server.port).toBe(3000);
  });

  it('skips __proto__/constructor/prototype keys (no prototype pollution)', () => {
    const poison = JSON.parse('{"__proto__":{"polluted":true},"server":{"port":4000}}');
    const out = _deepMergeConfig(base, poison);
    expect(out.server.port).toBe(4000);
    expect({}.polluted).toBeUndefined();
    expect(out.polluted).toBeUndefined();
  });

  it('handles empty/null override gracefully', () => {
    expect(_deepMergeConfig(base, null)).toEqual(base);
    expect(_deepMergeConfig(base, {})).toEqual(base);
  });
});

// validateConfigShape（弱所#9）: config.json の綴りミスキーと型違反の検出。
// require は上部で済んでいるので内部関数を直接検証する。
const { _validateConfigShape } = require('../../src/utils/config');

describe('validateConfigShape', () => {
  it('flags unknown keys (typos like "sever") as silently-ignored problems', () => {
    const problems = _validateConfigShape({ sever: { port: 1 } });
    expect(problems.some((p) => p.includes('sever'))).toBe(true);
  });

  it('flags type mismatches on known leaf keys', () => {
    const problems = _validateConfigShape({ server: { port: 'abc' } });
    expect(problems.some((p) => p.includes('server.port') && p.includes('number'))).toBe(true);
  });

  it('flags object-vs-scalar shape mismatches', () => {
    const problems = _validateConfigShape({ server: 'oops' });
    expect(problems.some((p) => p.includes('server'))).toBe(true);
  });

  it('does not print the offending value (secrets in config.json must not reach logs)', () => {
    const problems = _validateConfigShape({ security: { jwtSecret: 12345 } });
    expect(problems.some((p) => p.includes('12345'))).toBe(false);
  });

  it('returns no problems for a well-formed partial config', () => {
    const problems = _validateConfigShape({ server: { port: 4000 }, gpu: { minMemoryGB: 8 } });
    expect(problems).toEqual([]);
  });
});

// sanitizeConfig: validateConfigShape は警告のみで、型違反・範囲外の値が
// そのまま実設定へ流れていた（bcryptRounds 5 の無言受理＝ハッシュ弱体化、
// 100 や "10" は起動時 bcrypt 例外で全体が落ちる、port "abc" は listen が
// IPC パイプに化ける、scanIntervalMs 負値は 1ms 暴走）。env 経路の safeInt と
// 同じ流儀で、既知キーの不正値を検証済みの値（fallback）へ戻すことを固定する。
const { _sanitizeConfig } = require('../../src/utils/config');

describe('sanitizeConfig', () => {
  const fallback = {
    server: { port: 3000, host: 'localhost', rateLimitMax: 100, rateLimitWindowMs: 900000 },
    p2p: { bootstrapNodes: ['/dns4/default'], port: 9090 },
    gpu: { minMemoryGB: 4, scanIntervalMs: 60000, virtualGpuEnabled: true },
    security: { bcryptRounds: 10, jwtExpiresIn: '1h' },
  };
  const defaults = {
    server: { port: 3000, host: 'localhost', rateLimitMax: 100, rateLimitWindowMs: 900000 },
    p2p: { bootstrapNodes: ['/dns4/default'], port: 9090 },
    gpu: { minMemoryGB: 4, scanIntervalMs: 60000, virtualGpuEnabled: true },
    security: { bcryptRounds: 10, jwtExpiresIn: '1h' },
  };
  const run = (merged) => _sanitizeConfig(merged, fallback, defaults);

  it('rejects bcryptRounds below the security floor (env path enforces 10–31)', () => {
    expect(run({ security: { bcryptRounds: 5 } }).security.bcryptRounds).toBe(10);
    expect(run({ security: { bcryptRounds: 9 } }).security.bcryptRounds).toBe(10);
  });

  it('rejects bcryptRounds that would crash bcrypt at startup (100 / "10" / 3.5)', () => {
    expect(run({ security: { bcryptRounds: 100 } }).security.bcryptRounds).toBe(10);
    expect(run({ security: { bcryptRounds: '10' } }).security.bcryptRounds).toBe(10);
    expect(run({ security: { bcryptRounds: 3.5 } }).security.bcryptRounds).toBe(10);
  });

  it('keeps in-range bcryptRounds', () => {
    expect(run({ security: { bcryptRounds: 12 } }).security.bcryptRounds).toBe(12);
    expect(run({ security: { bcryptRounds: 31 } }).security.bcryptRounds).toBe(31);
  });

  it('rejects a non-numeric or out-of-range server port (listen would become an IPC pipe or throw)', () => {
    expect(run({ server: { port: 'abc' } }).server.port).toBe(3000);
    expect(run({ server: { port: 70000 } }).server.port).toBe(3000);
    expect(run({ server: { port: 0 } }).server.port).toBe(3000);
    expect(run({ server: { port: 3000.5 } }).server.port).toBe(3000);
    expect(run({ server: { port: 4000 } }).server.port).toBe(4000);
  });

  it('rejects non-positive intervals and rate-limit windows', () => {
    expect(run({ gpu: { scanIntervalMs: -1000 } }).gpu.scanIntervalMs).toBe(60000);
    expect(run({ gpu: { scanIntervalMs: 500 } }).gpu.scanIntervalMs).toBe(60000);
    expect(run({ server: { rateLimitWindowMs: 0 } }).server.rateLimitWindowMs).toBe(900000);
    expect(run({ server: { rateLimitMax: 0 } }).server.rateLimitMax).toBe(100);
  });

  it('restores a whole section replaced by a scalar', () => {
    const out = run({ server: 'oops' });
    expect(out.server).toEqual(fallback.server);
  });

  it('rejects wrong-typed leaves (boolean / string / array shapes)', () => {
    expect(run({ gpu: { virtualGpuEnabled: 'yes' } }).gpu.virtualGpuEnabled).toBe(true);
    expect(run({ security: { jwtExpiresIn: 123 } }).security.jwtExpiresIn).toBe('1h');
    expect(run({ p2p: { bootstrapNodes: 'just-a-string' } }).p2p.bootstrapNodes).toEqual(['/dns4/default']);
    expect(run({ p2p: { bootstrapNodes: ['/dns4/x', 42] } }).p2p.bootstrapNodes).toEqual(['/dns4/default']);
    expect(run({ p2p: { bootstrapNodes: ['/dns4/x'] } }).p2p.bootstrapNodes).toEqual(['/dns4/x']);
  });

  it('leaves unknown keys and valid values untouched (forward compatibility)', () => {
    const out = run({ newSection: { a: 1 }, server: { port: 4000 }, gpu: { minMemoryGB: 8 } });
    expect(out.newSection).toEqual({ a: 1 });
    expect(out.server.port).toBe(4000);
    expect(out.gpu.minMemoryGB).toBe(8);
  });

  it('falls back per-key, preserving valid siblings in the same section', () => {
    const out = run({ server: { port: 'abc', host: 'example.internal' } });
    expect(out.server.port).toBe(3000);
    expect(out.server.host).toBe('example.internal');
  });
});

// P2P_BOOTSTRAP_NODES（env 経路）: JSON.parse の成功だけでは形を保証しない。
// 数値・文字列など配列でない JSON は既定値へ倒すことを、モジュール再読み込みで固定する。
describe('loadFromEnv P2P_BOOTSTRAP_NODES shape guard', () => {
  const KEY = 'P2P_BOOTSTRAP_NODES';
  const saved = process.env[KEY];
  afterEach(() => {
    if (saved === undefined) delete process.env[KEY];
    else process.env[KEY] = saved;
  });

  function loadConfigFresh() {
    let mod;
    jest.isolateModules(() => {
      mod = require('../../src/utils/config');
    });
    return mod.config;
  }

  it('ignores a non-array JSON value and keeps the default bootstrap nodes', () => {
    process.env[KEY] = '123';
    const cfg = loadConfigFresh();
    expect(Array.isArray(cfg.p2p.bootstrapNodes)).toBe(true);
    expect(cfg.p2p.bootstrapNodes.length).toBeGreaterThan(0);
    expect(cfg.p2p.bootstrapNodes.every((v) => typeof v === 'string')).toBe(true);
  });

  it('ignores an array with non-string elements', () => {
    process.env[KEY] = '["/dns4/x", 42]';
    const cfg = loadConfigFresh();
    expect(cfg.p2p.bootstrapNodes).not.toContain(42);
    expect(cfg.p2p.bootstrapNodes.every((v) => typeof v === 'string')).toBe(true);
  });

  it('accepts a valid array of strings', () => {
    process.env[KEY] = '["/dns4/example"]';
    const cfg = loadConfigFresh();
    expect(cfg.p2p.bootstrapNodes).toEqual(['/dns4/example']);
  });
});
