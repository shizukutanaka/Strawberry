// Order time-ceiling validation: a single order must not be able to monopolize a
// GPU's calendar via an unbounded duration, nor reserve a slot beyond the system's
// 90-day pending retention via an unbounded future schedule.
const request = require('supertest');
const { app } = require('../../src/api/server');
const GpuRepository = require('../../src/db/json/GpuRepository');
const OrderRepository = require('../../src/db/json/OrderRepository');
const orderRouter = require('../../src/api/routes/order');

describe('Order time ceilings (duration + schedule horizon)', () => {
  let token, gpuId;

  beforeAll(async () => {
    const u = `olim${Date.now().toString(36)}`.slice(0, 20);
    await request(app).post('/api/v1/users/register')
      .send({ username: u, email: `${u}@example.com`, password: 'Test1234!' });
    token = (await request(app).post('/api/v1/users/login')
      .send({ email: `${u}@example.com`, password: 'Test1234!' })).body.token;
  });

  beforeEach(() => {
    gpuId = GpuRepository.create({
      name: 'Limit GPU', vendor: 'NVIDIA', model: 'RTX-LIM', memoryGB: 16, pricePerHour: 100,
    }).id;
  });

  it('rejects an absurd duration that would monopolize the GPU calendar (400, capped by schema)', async () => {
    const res = await request(app).post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ gpuId, durationMinutes: 525600000 }); // ~1000 years
    expect(res.statusCode).toBe(400);
  });

  it('accepts a duration at the 30-day cap (201)', async () => {
    const res = await request(app).post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ gpuId, durationMinutes: 30 * 24 * 60 }); // exactly 30 days
    expect(res.statusCode).toBe(201);
  });

  it('rejects a schedule far beyond the 90-day retention horizon (400)', async () => {
    const farFuture = new Date(Date.now() + 200 * 24 * 60 * 60 * 1000).toISOString();
    const res = await request(app).post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ gpuId, durationMinutes: 60, scheduledStartAt: farFuture });
    expect(res.statusCode).toBe(400);
    expect(res.body.error?.message || res.body.error || res.body.message).toMatch(/more than 90 days in the future/i);
  });

  it('rejects a non-date scheduledStartAt (400) rather than silently treating it as NaN', async () => {
    const res = await request(app).post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ gpuId, durationMinutes: 60, scheduledStartAt: 'not-a-date' });
    expect(res.statusCode).toBe(400);
  });

  it('accepts a near-future schedule within the horizon (201)', async () => {
    const soon = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const res = await request(app).post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ gpuId, durationMinutes: 60, scheduledStartAt: soon });
    expect(res.statusCode).toBe(201);
  });
});

// env 数値ガード: Number(process.env.X) || 既定値 だと負値・小数・範囲外が素通りして
// 上限が実質1件化・全滅化・ゲート不発化する。mailer.js envInt / rate-limit.js envLimit
// と同流儀（未設定・空文字は既定値、違反は warn して既定値へフォールバック）を検証する。
describe('order route env 数値ガード（_resolvePositiveIntEnv / _resolvePositiveMsEnv / _resolveRateEnv）', () => {
  const { _resolvePositiveIntEnv, _resolvePositiveMsEnv, _resolveRateEnv } = orderRouter;
  const KEY = 'TEST_ORDER_ENV_GUARD';

  afterEach(() => { delete process.env[KEY]; });

  it('正の整数: 未設定・空文字は既定値、正当な正の整数はそのまま受理', () => {
    delete process.env[KEY];
    expect(_resolvePositiveIntEnv(KEY, 10)).toBe(10);
    process.env[KEY] = '';
    expect(_resolvePositiveIntEnv(KEY, 10)).toBe(10);
    process.env[KEY] = '20';
    expect(_resolvePositiveIntEnv(KEY, 10)).toBe(20);
    process.env[KEY] = '1';
    expect(_resolvePositiveIntEnv(KEY, 10)).toBe(1);
  });

  it('正の整数: 負値・0・小数・非数値は既定値へフォールバック', () => {
    for (const bad of ['-5', '-1', '0', '0.5', '2.7', 'abc', 'NaN', 'Infinity']) {
      process.env[KEY] = bad;
      expect(_resolvePositiveIntEnv(KEY, 10)).toBe(10);
    }
  });

  it('率 (0 < r <= 1): 正当な小数は受理、範囲外・非数値は既定値へフォールバック', () => {
    process.env[KEY] = '0.5';
    expect(_resolveRateEnv(KEY, 0.67)).toBe(0.5);
    process.env[KEY] = '1';
    expect(_resolveRateEnv(KEY, 0.67)).toBe(1);
    for (const bad of ['-0.5', '0', '2', '1.5', 'abc', 'NaN', 'Infinity', '-Infinity']) {
      process.env[KEY] = bad;
      expect(_resolveRateEnv(KEY, 0.67)).toBe(0.67);
    }
  });

  it('正の ms: 有限の正値は受理・下限はクランプ、非有限・非数値・0以下は既定値へフォールバック', () => {
    delete process.env[KEY];
    expect(_resolvePositiveMsEnv(KEY, 10000, 1000)).toBe(10000);
    process.env[KEY] = '';
    expect(_resolvePositiveMsEnv(KEY, 10000, 1000)).toBe(10000);
    process.env[KEY] = '20000';
    expect(_resolvePositiveMsEnv(KEY, 10000, 1000)).toBe(20000);
    process.env[KEY] = '500';
    expect(_resolvePositiveMsEnv(KEY, 10000, 1000)).toBe(1000);
    for (const bad of ['0', '-1', 'abc', 'NaN', 'Infinity', '-Infinity', '1e999']) {
      process.env[KEY] = bad;
      expect(_resolvePositiveMsEnv(KEY, 10000, 1000)).toBe(10000);
    }
  });

  it('ORDER_CREATE_RATE_LIMIT="-5" でモジュール再読み込みしても既定10件まで許可する', () => {
    const ENV_KEY = 'ORDER_CREATE_RATE_LIMIT';
    const saved = process.env[ENV_KEY];
    process.env[ENV_KEY] = '-5';
    let fresh;
    try {
      jest.isolateModules(() => { fresh = require('../../src/api/routes/order'); });
    } finally {
      if (saved === undefined) delete process.env[ENV_KEY];
      else process.env[ENV_KEY] = saved;
    }
    // 負値が素通りすれば1件目以降全て false になる。既定10件まで許可され、11件目で false。
    for (let i = 0; i < 10; i++) {
      expect(fresh._checkOrderCreateRateLimit('env-guard-user')).toBe(true);
    }
    expect(fresh._checkOrderCreateRateLimit('env-guard-user')).toBe(false);
  });
});

describe('HEARTBEAT_MIN_INTERVAL_MS env ガード（実 endpoint）', () => {
  const ENV_KEY = 'HEARTBEAT_MIN_INTERVAL_MS';
  const saved = {};

  beforeAll(() => { saved[ENV_KEY] = process.env[ENV_KEY]; });
  afterAll(() => {
    if (saved[ENV_KEY] === undefined) delete process.env[ENV_KEY];
    else process.env[ENV_KEY] = saved[ENV_KEY];
  });

  it('Infinity でも初回 heartbeat を 429 へ固定せず、既定 10s の頻度制限へ倒す', async () => {
    const suffix = Date.now().toString(36);
    const password = 'TestPass123!';
    async function registerAndLogin(name, role) {
      const email = `${name}@example.com`;
      await request(app).post('/api/v1/users/register')
        .send({ username: name, email, password, ...(role ? { role } : {}) });
      const login = await request(app).post('/api/v1/users/login').send({ email, password });
      return {
        token: login.body.token,
        id: JSON.parse(Buffer.from(login.body.token.split('.')[1], 'base64url').toString('utf8')).id,
      };
    }
    const provider = await registerAndLogin(`hbp${suffix}`.slice(0, 20), 'provider');
    const renter = await registerAndLogin(`hbr${suffix}`.slice(0, 20));
    const order = OrderRepository.create({
      gpuId: `gpu-hb-${suffix}`,
      userId: renter.id,
      providerId: provider.id,
      status: 'active',
      durationMinutes: 60,
      pricePerHour: 100,
      totalPrice: 100,
    });

    process.env[ENV_KEY] = 'Infinity';
    const beat = () => request(app).post(`/api/v1/orders/${order.id}/heartbeat`)
      .set('Authorization', `Bearer ${provider.token}`)
      .send({ role: 'lender' });
    const first = await beat();
    const second = await beat();

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(429);
    expect(second.body.error).toContain('Minimum interval: 10s');

    orderRouter._usageSessions.delete(order.id);
  });
});
