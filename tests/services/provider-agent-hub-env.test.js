// provider-agent-hub の env 数値ガードを固定する。
// envInt は有限・正だけを見ていたが、Node タイマーの signed 32bit 上限を超える
// 有限値（例: 1e12）は setTimeout/setInterval で 1ms へ縮退する。上限超過を
// warning つきで既定値へ倒し、ping 暴走・即時タイムアウトを防ぐ契約を検証する。

jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const { EventEmitter } = require('events');
const { ProviderAgentHub, _envInt, _MAX_TIMER_MS } = require('../../src/services/provider-agent-hub');
const { logger } = require('../../src/utils/logger');

const HEARTBEAT_KEY = 'STRAWBERRY_AGENT_HEARTBEAT_MS';
const REQUEST_TIMEOUT_KEY = 'STRAWBERRY_AGENT_REQUEST_TIMEOUT_MS';
const TEST_KEY = 'TEST_AGENT_HUB_ENV_MS';

function fakeWs() {
  const ws = new EventEmitter();
  ws.ping = () => {};
  ws.destroy = () => {};
  ws.sendText = () => {};
  return ws;
}

function registeredAgent(hub) {
  const ws = fakeWs();
  hub._register('provider-env-test', ws);
  return [...hub._byProvider.get('provider-env-test')][0];
}

describe('provider-agent-hub env 数値ガード', () => {
  afterEach(() => {
    delete process.env[HEARTBEAT_KEY];
    delete process.env[REQUEST_TIMEOUT_KEY];
    delete process.env[TEST_KEY];
    logger.warn.mockClear();
  });

  it('未設定・空文字は既定値、正の有限値は受理する', () => {
    expect(_envInt(TEST_KEY, 123)).toBe(123);
    process.env[TEST_KEY] = '';
    expect(_envInt(TEST_KEY, 123)).toBe(123);
    process.env[TEST_KEY] = '456';
    expect(_envInt(TEST_KEY, 123)).toBe(456);
    process.env[TEST_KEY] = String(_MAX_TIMER_MS);
    expect(_envInt(TEST_KEY, 123)).toBe(_MAX_TIMER_MS);
  });

  it.each(['abc', 'NaN', 'Infinity', '-Infinity', '1e999', '0', '-1', '2147483648', '1000000000000'])(
    '不正値 "%s" は既定値へフォールバックする',
    (raw) => {
      process.env[TEST_KEY] = raw;
      expect(_envInt(TEST_KEY, 123)).toBe(123);
    }
  );

  it('不正値の warning に変数名・生値・既定値を含める', () => {
    process.env[TEST_KEY] = '1000000000000';
    _envInt(TEST_KEY, 123);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(`${TEST_KEY}="1000000000000"`));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('123'));
  });

  it('heartbeat env の signed-32bit 上限超過は 1ms タイマーへ縮退せず既定 30s を使う', () => {
    process.env[HEARTBEAT_KEY] = '2147483648';
    const hub = new ProviderAgentHub();
    const agent = registeredAgent(hub);
    try {
      expect(agent.heartbeatTimer._idleTimeout).toBe(30000);
    } finally {
      clearInterval(agent.heartbeatTimer);
      hub.closeAll();
    }
  });

  it('request timeout env の signed-32bit 上限超過は即時 timeout へ縮退せず既定 120s を使う', () => {
    process.env[REQUEST_TIMEOUT_KEY] = '2147483648';
    const hub = new ProviderAgentHub();
    const agent = registeredAgent(hub);
    const pending = hub.forward('provider-env-test', {
      method: 'GET', path: '/', headers: {}, body: Buffer.alloc(0),
    });
    pending.catch(() => {});
    try {
      const entry = [...agent.pending.values()][0];
      expect(entry.timer._idleTimeout).toBe(120000);
      clearTimeout(entry.timer);
    } finally {
      clearInterval(agent.heartbeatTimer);
      hub.closeAll();
    }
  });
});
