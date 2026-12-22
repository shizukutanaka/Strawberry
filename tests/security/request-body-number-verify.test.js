// 第347波: API リクエストボディ由来の数値が検証業務ロジックへ無検査で流れ込むことの回帰固定。
// 特に JSON では `1e999` がパース時に Infinity になり、JSON.stringify では null 化する。
// null 化した出力どうしが「一致」して verified になる経路を境界で拒否する。
const request = require('supertest');
const crypto = require('crypto');
const { app } = require('../../src/api/server');
const UserRepository = require('../../src/db/json/UserRepository');
const VerificationRepository = require('../../src/db/json/VerificationRepository');

const uniq = `rn${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`.slice(0, 20);
let adminToken;
let providerId;
let seq = 0;

beforeAll(async () => {
  const password = 'Test1234!';
  const adminName = `${uniq}adm`.slice(0, 20);
  const adminEmail = `${adminName}@example.com`;
  await request(app).post('/api/v1/users/register')
    .send({ username: adminName, email: adminEmail, password });
  const admin = UserRepository.getByEmail(adminEmail);
  UserRepository.update(admin.id, { role: 'admin' });
  adminToken = (await request(app).post('/api/v1/users/login')
    .send({ email: adminEmail, password })).body.token;

  const providerName = `${uniq}pro`.slice(0, 20);
  const providerEmail = `${providerName}@example.com`;
  await request(app).post('/api/v1/users/register')
    .send({ username: providerName, email: providerEmail, password, role: 'provider' });
  providerId = UserRepository.getByEmail(providerEmail).id;
});

function jobId(label) {
  seq += 1;
  return `reqnum-${uniq}-${label}-${seq}`;
}

function validBody(overrides = {}) {
  return {
    jobId: jobId('base'),
    providerId,
    primaryOutput: 42,
    utilSamples: [50, 55, 60],
    replicas: [42],
    auditRate: 1,
    ...overrides,
  };
}

function rawBodyWithNumericLiteral(obj, replacements) {
  let text = JSON.stringify(obj);
  for (const [encoded, raw] of replacements) {
    text = text.split(encoded).join(raw);
  }
  return text;
}

async function postVerifyRaw(text) {
  return request(app)
    .post('/api/v1/marketplace/verify')
    .set('Authorization', `Bearer ${adminToken}`)
    .set('Content-Type', 'application/json')
    .send(text);
}

describe('POST /marketplace/verify のリクエスト数値境界', () => {
  it('通常の有限数値では従来どおり audited job を verified にする', async () => {
    const body = validBody();
    const res = await postVerifyRaw(JSON.stringify(body));
    expect(res.statusCode).toBe(200);
    expect(res.body.verdict).toBe('verified');
    expect(VerificationRepository.getByJobId(body.jobId)).not.toBeNull();
  });

  it('負数や巨大な有限数は計算出力としては受理し、利用不可能な値へ丸めない', async () => {
    for (const value of [-1, 1e15]) {
      const body = validBody({ primaryOutput: value, replicas: [value] });
      const res = await postVerifyRaw(JSON.stringify(body));
      expect(res.statusCode).toBe(200);
      expect(res.body.verdict).toBe('verified');
    }
  });

  it('primaryOutput/replicas の 1e999 は Infinity 化→null 化の一致誤判定を起こさず 400 で拒否し、レコードを作らない', async () => {
    const id = jobId('nonfinite-output');
    const text = `{"jobId":"${id}","providerId":"${providerId}","primaryOutput":1e999,"utilSamples":[50,50],"replicas":[1e999],"auditRate":1}`;
    const res = await postVerifyRaw(text);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/finite|number|output/i);
    expect(VerificationRepository.getByJobId(id)).toBeNull();
  });

  it('入れ子の出力配列・オブジェクト内の ±Infinity も拒否する', async () => {
    for (const sign of ['', '-']) {
      const id = jobId('nested-nonfinite');
      const obj = validBody({
        jobId: id,
        primaryOutput: { matrix: [[1, '__RAW__']] },
        replicas: [{ matrix: [[1, '__RAW__']] }],
      });
      const text = rawBodyWithNumericLiteral(obj, [['"__RAW__"', `${sign}1e999`]]);
      const res = await postVerifyRaw(text);
      expect(res.statusCode).toBe(400);
      expect(VerificationRepository.getByJobId(id)).toBeNull();
    }
  });

  it.each([
    ['1e999（Infinity化）', '1e999'],
    ['-1e999（-Infinity化）', '-1e999'],
  ])('auditRate が %s のとき 400 で拒否し、レコードを作らない', async (_label, raw) => {
    const id = jobId('audit-rate');
    const body = validBody({ jobId: id, auditRate: '__RAW__' });
    const res = await postVerifyRaw(rawBodyWithNumericLiteral(body, [['"__RAW__"', raw]]));
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/auditRate/);
    expect(VerificationRepository.getByJobId(id)).toBeNull();
  });

  it.each([-1, 1.5, 1e15, '0'])('auditRate の範囲外・文字列数値 %p は 400 で拒否する', async (value) => {
    const body = validBody({ auditRate: value });
    const res = await postVerifyRaw(JSON.stringify(body));
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/auditRate/);
  });

  it.each([-1, 100.1, 1e15, '50'])('utilSamples の不正な利用率 %p は 400 で拒否する', async (value) => {
    const body = validBody({ utilSamples: [50, value] });
    const res = await postVerifyRaw(JSON.stringify(body));
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/utilSamples/);
  });

  it('utilSamples 内の 1e999 はアクティブ率計算へ入れず 400 で拒否する', async () => {
    const id = jobId('util-nonfinite');
    const body = validBody({ jobId: id, utilSamples: [50, '__RAW__'] });
    const res = await postVerifyRaw(rawBodyWithNumericLiteral(body, [['"__RAW__"', '1e999']]));
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/utilSamples/);
    expect(VerificationRepository.getByJobId(id)).toBeNull();
  });

  it('utilSamples の境界値 0 と 100 は利用率として受理する', async () => {
    const body = validBody({ utilSamples: [0, 100, 100, 100] });
    const res = await postVerifyRaw(JSON.stringify(body));
    expect(res.statusCode).toBe(200);
  });
});


describe('POST /marketplace/quote のリクエスト数値境界', () => {
  function quoteBody(overrides = {}) {
    return {
      gpu: { vramGB: 24, memBandwidthGBs: 900, benchmarkScore: 100, generationScore: 1 },
      market: { utilization: 0.5 },
      ...overrides,
    };
  }

  async function postQuote(bodyOrText) {
    const r = request(app)
      .post('/api/v1/marketplace/quote')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Content-Type', 'application/json');
    return r.send(typeof bodyOrText === 'string' ? bodyOrText : JSON.stringify(bodyOrText));
  }

  it('通常値・欠落した任意特徴量では 200 を返し、応答の数値は有限である', async () => {
    for (const body of [quoteBody(), quoteBody({ gpu: {} })]) {
      const res = await postQuote(body);
      expect(res.statusCode).toBe(200);
      expect(Number.isFinite(res.body.pricePerHour)).toBe(true);
      expect(Number.isFinite(res.body.pricePer5Min)).toBe(true);
      expect(Number.isFinite(res.body.breakdown.featureMultiplier)).toBe(true);
    }
  });

  it('安全な巨大有限数は拒否せず、breakdown も有限に保つ', async () => {
    const res = await postQuote(quoteBody({
      gpu: { vramGB: 1e15, memBandwidthGBs: 1e15, benchmarkScore: 1e15, generationScore: 1e15 },
      market: { utilization: 1 },
    }));
    expect(res.statusCode).toBe(200);
    expect(Number.isFinite(res.body.pricePerHour)).toBe(true);
    expect(Number.isFinite(res.body.breakdown.featureMultiplier)).toBe(true);
  });

  it.each([
    ['vramGB', -1],
    ['memBandwidthGBs', -1],
    ['benchmarkScore', -1],
    ['generationScore', -1],
    ['vramGB', 1e16],
    ['vramGB', '24'],
  ])('gpu.%s=%p は黙ってゼロへ正規化せず 400 で拒否する', async (field, value) => {
    const gpu = { vramGB: 24, memBandwidthGBs: 900, benchmarkScore: 100, generationScore: 1 };
    gpu[field] = value;
    const res = await postQuote(quoteBody({ gpu }));
    expect(res.statusCode).toBe(400);
  });

  it('gpu の 1e999 は Infinity 化しても価格計算へ入れず 400 で拒否する', async () => {
    const res = await postQuote('{"gpu":{"vramGB":1e999,"memBandwidthGBs":900,"benchmarkScore":100,"generationScore":1},"market":{"utilization":0.5}}');
    expect(res.statusCode).toBe(400);
  });

  it.each([-0.1, 1.1, 1e16, '0.5'])('market.utilization=%p は [0,1] の有限数以外 400 で拒否する', async (value) => {
    const res = await postQuote(quoteBody({ market: { utilization: value } }));
    expect(res.statusCode).toBe(400);
  });
});

afterAll((done) => {
  const { server } = require('../../src/api/server');
  if (server && server.close) server.close(() => done());
  else done();
});
