// provider-uptime の env 数値ガードを固定する。
// Infinity は truthy なため旧式の `Number(env) || default` をすり抜け、
// タイマー縮退・gap 不発・永久 measuring へ黙って倒れる。PR #298 と同じく
// 未設定/空文字は既定値、不正値は warning つきで既定値へ倒す契約を検証する。

jest.mock('../../src/core/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const providerUptime = require('../../src/reputation/provider-uptime');
const UptimeRepository = require('../../src/db/json/UptimeRepository');
const { logger } = require('../../src/core/logger');

const ENV_KEYS = [
  'UPTIME_FLUSH_INTERVAL_MS',
  'UPTIME_GAP_THRESHOLD_MS',
  'UPTIME_MIN_BEATS',
  'UPTIME_BREACH_PENALTY',
  'TEST_UPTIME_ENV_MS',
  'TEST_UPTIME_ENV_COUNT',
  'TEST_UPTIME_ENV_RATE',
];

function restoreEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
}

function loadFreshWithEnv(key, value) {
  const saved = process.env[key];
  process.env[key] = value;
  let fresh;
  try {
    jest.isolateModules(() => {
      fresh = require('../../src/reputation/provider-uptime');
    });
  } finally {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  }
  return fresh;
}

function deleteUptime(providerId) {
  const rec = UptimeRepository.getByProviderId(providerId);
  if (rec) UptimeRepository.delete(rec.id);
}

function singleBreachScore(fresh, label) {
  const pid = `${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  fresh._resetVolatileState();
  try {
    fresh.recordProviderHeartbeat(pid, `${label}-order`, 1000);
    fresh.recordSlaBreach(pid, 2000);
    return fresh.getReliability(pid).score;
  } finally {
    fresh._resetVolatileState();
    deleteUptime(pid);
  }
}

describe('provider-uptime env 数値ガード', () => {
  afterEach(() => {
    restoreEnv();
    logger.warn.mockClear();
  });

  it('ms env: 未設定・空文字は既定値、正の値は受理し下限値は従来どおりクランプする', () => {
    expect(providerUptime._resolvePositiveMsEnv('TEST_UPTIME_ENV_MS', 30000, 1000)).toBe(30000);
    process.env.TEST_UPTIME_ENV_MS = '';
    expect(providerUptime._resolvePositiveMsEnv('TEST_UPTIME_ENV_MS', 30000, 1000)).toBe(30000);
    process.env.TEST_UPTIME_ENV_MS = '45000';
    expect(providerUptime._resolvePositiveMsEnv('TEST_UPTIME_ENV_MS', 30000, 1000)).toBe(45000);
    process.env.TEST_UPTIME_ENV_MS = '500';
    expect(providerUptime._resolvePositiveMsEnv('TEST_UPTIME_ENV_MS', 30000, 1000)).toBe(1000);
  });

  it.each(['abc', 'NaN', 'Infinity', '-Infinity', '1e999', '0', '-1'])(
    'ms env: 不正値 "%s" は既定値へフォールバックする',
    (raw) => {
      process.env.TEST_UPTIME_ENV_MS = raw;
      expect(providerUptime._resolvePositiveMsEnv('TEST_UPTIME_ENV_MS', 30000, 1000)).toBe(30000);
    }
  );

  it('timer 上限を超える有限値も 1ms 縮退を避けるため既定値へフォールバックする', () => {
    process.env.TEST_UPTIME_ENV_MS = String(providerUptime._MAX_TIMER_INTERVAL_MS + 1);
    expect(providerUptime._resolvePositiveMsEnv(
      'TEST_UPTIME_ENV_MS', 30000, 1000, providerUptime._MAX_TIMER_INTERVAL_MS,
    )).toBe(30000);
    process.env.TEST_UPTIME_ENV_MS = String(providerUptime._MAX_TIMER_INTERVAL_MS);
    expect(providerUptime._resolvePositiveMsEnv(
      'TEST_UPTIME_ENV_MS', 30000, 1000, providerUptime._MAX_TIMER_INTERVAL_MS,
    )).toBe(providerUptime._MAX_TIMER_INTERVAL_MS);
  });

  it('min-beats env: 正の整数だけを受理し、小数・非有限・0以下は既定値へフォールバックする', () => {
    process.env.TEST_UPTIME_ENV_COUNT = '7';
    expect(providerUptime._resolvePositiveIntEnv('TEST_UPTIME_ENV_COUNT', 20)).toBe(7);
    for (const raw of ['1.5', 'abc', 'NaN', 'Infinity', '1e999', '0', '-2']) {
      process.env.TEST_UPTIME_ENV_COUNT = raw;
      expect(providerUptime._resolvePositiveIntEnv('TEST_UPTIME_ENV_COUNT', 20)).toBe(20);
    }
  });

  it('unit-interval env: 未設定・空文字は既定値、0・1・小数は契約どおり受理する', () => {
    expect(providerUptime._resolveUnitIntervalEnv('TEST_UPTIME_ENV_RATE', 0.2)).toBe(0.2);
    process.env.TEST_UPTIME_ENV_RATE = '';
    expect(providerUptime._resolveUnitIntervalEnv('TEST_UPTIME_ENV_RATE', 0.2)).toBe(0.2);
    process.env.TEST_UPTIME_ENV_RATE = '0';
    expect(providerUptime._resolveUnitIntervalEnv('TEST_UPTIME_ENV_RATE', 0.2)).toBe(0);
    process.env.TEST_UPTIME_ENV_RATE = '0.35';
    expect(providerUptime._resolveUnitIntervalEnv('TEST_UPTIME_ENV_RATE', 0.2)).toBe(0.35);
    process.env.TEST_UPTIME_ENV_RATE = '1';
    expect(providerUptime._resolveUnitIntervalEnv('TEST_UPTIME_ENV_RATE', 0.2)).toBe(1);
  });

  it.each(['abc', 'NaN', 'Infinity', '-Infinity', '1e999', '-0.1', '-1', '1.1', '2'])(
    'unit-interval env: 契約外の "%s" は既定値へフォールバックする',
    (raw) => {
      process.env.TEST_UPTIME_ENV_RATE = raw;
      expect(providerUptime._resolveUnitIntervalEnv('TEST_UPTIME_ENV_RATE', 0.2)).toBe(0.2);
    }
  );

  it('不正値の warning に変数名・生値・既定値を含める', () => {
    process.env.TEST_UPTIME_ENV_MS = 'Infinity';
    providerUptime._resolvePositiveMsEnv('TEST_UPTIME_ENV_MS', 30000, 1000);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('TEST_UPTIME_ENV_MS="Infinity"'));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('30000'));
  });

  it.each([
    ['UPTIME_FLUSH_INTERVAL_MS', 'Infinity', 'FLUSH_INTERVAL_MS', 30000],
    ['UPTIME_FLUSH_INTERVAL_MS', 'NaN', 'FLUSH_INTERVAL_MS', 30000],
    ['UPTIME_FLUSH_INTERVAL_MS', '-1', 'FLUSH_INTERVAL_MS', 30000],
    ['UPTIME_GAP_THRESHOLD_MS', 'Infinity', 'GAP_THRESHOLD_MS', 60000],
    ['UPTIME_GAP_THRESHOLD_MS', 'NaN', 'GAP_THRESHOLD_MS', 60000],
    ['UPTIME_GAP_THRESHOLD_MS', '-1', 'GAP_THRESHOLD_MS', 60000],
    ['UPTIME_MIN_BEATS', 'Infinity', 'MIN_BEATS_FOR_SCORE', 20],
    ['UPTIME_MIN_BEATS', 'NaN', 'MIN_BEATS_FOR_SCORE', 20],
    ['UPTIME_MIN_BEATS', '-1', 'MIN_BEATS_FOR_SCORE', 20],
  ])('モジュール配線: %s=%s は %s を既定値 %i へ倒す', (envKey, raw, exportKey, fallback) => {
    const fresh = loadFreshWithEnv(envKey, raw);
    expect(fresh[exportKey]).toBe(fallback);
  });

  it('UPTIME_GAP_THRESHOLD_MS=Infinity でも 1 日空けのビートを gap として数える', () => {
    const fresh = loadFreshWithEnv('UPTIME_GAP_THRESHOLD_MS', 'Infinity');
    const pid = `env-gap-${Date.now()}`;
    fresh._resetVolatileState();
    try {
      fresh.recordProviderHeartbeat(pid, 'order-env-gap', 1000);
      fresh.recordProviderHeartbeat(pid, 'order-env-gap', 1000 + 24 * 60 * 60 * 1000);
      fresh._flushPending(2000 + 24 * 60 * 60 * 1000);
      expect(UptimeRepository.getByProviderId(pid).gapEvents).toBe(1);
    } finally {
      fresh._resetVolatileState();
      deleteUptime(pid);
    }
  });

  it('UPTIME_MIN_BEATS=Infinity でも 21 clean beats で measuring のまま固定されない', () => {
    const fresh = loadFreshWithEnv('UPTIME_MIN_BEATS', 'Infinity');
    const pid = `env-min-${Date.now()}`;
    fresh._resetVolatileState();
    try {
      for (let i = 0; i < 21; i++) {
        fresh.recordProviderHeartbeat(pid, 'order-env-min', 1000 + i * 1000);
      }
      const rel = fresh.getReliability(pid);
      expect(rel.beats).toBe(21);
      expect(rel.measuring).toBe(false);
      expect(rel.score).toBe(1);
    } finally {
      fresh._resetVolatileState();
      deleteUptime(pid);
    }
  });

  it('UPTIME_BREACH_PENALTY=-1 は減点を 0 化せず、warning つきで既定 0.2 を使う', () => {
    const fresh = loadFreshWithEnv('UPTIME_BREACH_PENALTY', '-1');
    expect(singleBreachScore(fresh, 'env-breach-negative')).toBe(0.8);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('UPTIME_BREACH_PENALTY="-1"'));
  });

  it('UPTIME_BREACH_PENALTY=0 は公開済み [0,1] 契約どおり減点なしの明示設定として受理する', () => {
    logger.warn.mockClear();
    const fresh = loadFreshWithEnv('UPTIME_BREACH_PENALTY', '0');
    expect(singleBreachScore(fresh, 'env-breach-zero')).toBe(1);
    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('UPTIME_BREACH_PENALTY'));
  });
});
