const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const request = require('supertest');
const { app } = require('../../src/api/server');
const { resolveDataDir } = require('../../src/db/json/data-dir');

const DATA_DIR = resolveDataDir();
function writeJsonRaw(name, text) {
  fs.writeFileSync(path.join(DATA_DIR, name), text, 'utf-8');
}

async function registerAndLoginDetailed(prefix, admin = false) {
  const uniq = `${prefix}${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`.slice(0, 20);
  const email = `${uniq}@example.com`;
  const password = 'Test1234!';
  await request(app).post('/api/v1/users/register').send({ username: uniq, email, password });
  const UserRepository = require('../../src/db/json/UserRepository');
  const user = UserRepository.getByEmail(email);
  if (admin) {
    UserRepository.update(user.id, { role: 'admin' });
  }
  const login = await request(app).post('/api/v1/users/login').send({ email, password });
  return { token: login.body.token, userId: user.id };
}

async function registerAndLogin(prefix, admin = false) {
  return (await registerAndLoginDetailed(prefix, admin)).token;
}

describe('uptime.json の非有限カウンタ', () => {
  const providerUptime = require('../../src/reputation/provider-uptime');

  beforeEach(() => {
    providerUptime._resetVolatileState();
  });

  it('beats=1e999 を実績無限大として採用せず、満点 reliability にしない', () => {
    writeJsonRaw('uptime.json', '[{"id":"u1","providerId":"p-inf","beats":1e999,"gapEvents":0,"sessions":1,"breaches":0}]');
    const rel = providerUptime.getReliability('p-inf');
    expect(rel.score).toBeNull();
    expect(rel.tier).toBe('measuring');
    for (const key of ['beats', 'gapEvents', 'sessions', 'breaches']) {
      expect(Number.isFinite(rel[key])).toBe(true);
    }
  });

  it.each(['1e999', '-1e999'])('フラッシュ時も beats=%s を既存カウンタへ加算しない', async (raw) => {
    writeJsonRaw('uptime.json', `[{"id":"u1","providerId":"p-flush","beats":${raw},"gapEvents":0,"sessions":1,"breaches":0}]`);
    providerUptime._resetVolatileState();
    providerUptime.recordSlaBreach('p-flush', Date.now());
    providerUptime._flushPending(Date.now());
    const rel = providerUptime.getReliability('p-flush');
    expect(Number.isFinite(rel.beats)).toBe(true);
    expect(Number.isFinite(rel.breaches)).toBe(true);
  });
});

describe('price-watch の非有限価格', () => {
  const { notifyPriceWatchers } = require('../../src/services/price-watch');

  function probe(gpuPrice, targetPrice, previousPrice) {
    const repo = {
      getByGpu: () => [{ id: 'w1', userId: 'renter', gpuId: 'gpu1', targetPrice }],
      update: jest.fn(),
    };
    const notify = jest.fn();
    const count = notifyPriceWatchers(
      { id: 'gpu1', name: 'GPU', pricePerHour: gpuPrice, providerId: 'provider', available: true },
      previousPrice,
      { repo, notify },
    );
    return { count, calls: notify.mock.calls.length };
  }

  it('targetPrice=±Infinity を採用しない（誤通知も沈黙も起こさない）', () => {
    expect(probe(50, Infinity, 100)).toEqual({ count: 0, calls: 0 });
    expect(probe(50, -Infinity, 100)).toEqual({ count: 0, calls: 0 });
  });

  it('GPU 価格と previousPrice の ±Infinity は値下げ根拠にしない', () => {
    expect(probe(Infinity, 100, 200)).toEqual({ count: 0, calls: 0 });
    expect(probe(-Infinity, 100, 200)).toEqual({ count: 0, calls: 0 });
    expect(probe(50, 100, Infinity)).toEqual({ count: 0, calls: 0 });
    expect(probe(50, 100, -Infinity)).toEqual({ count: 0, calls: 0 });
  });

  it('通常値では従来どおり目標到達時に通知する', () => {
    expect(probe(50, 100, 200)).toEqual({ count: 1, calls: 1 });
  });
});

describe('verifications.json の非有限 utilization sample', () => {
  it('1e999 を活動サンプルとして数えず、ゼロ負荷検知を fail-closed に保つ', () => {
    writeJsonRaw('verifications.json', '[{"id":"v1","jobId":"job-inf","providerId":"p","audited":false,"hasPrimary":true,"primaryOutput":1,"replicaOutputs":[],"utilSamples":[0,0,0,0,1e999],"verdict":"pending"}]');
    const { createVerificationService } = require('../../src/verification/verification-service');
    const result = createVerificationService().finalize('job-inf');
    expect(result.record.suspectedZeroLoad).toBe(true);
    expect(result.verdict).toBe('failed');
  });
});

describe('users.json の非有限係争カウンタ', () => {
  it('deniedDisputeCount=-1e999 からの加算は -Infinity のまま滞留せず有限値へ回復する', async () => {
    writeJsonRaw('users.json', '[{"id":"u-inf","deniedDisputeCount":-1e999,"vindicatedDisputeCount":0}]');
    const { incrementDisputeCount } = require('../../src/api/utils/user-dispute-count');
    const next = await incrementDisputeCount('u-inf', 'deniedDisputeCount');
    expect(next).toBe(1);
  });
});

describe('注文価格の非有限値', () => {
  it('computeOrderPricing は ±Infinity の price/total/duration を採用しない', () => {
    const { computeOrderPricing } = require('../../src/utils/order-pricing');
    for (const bad of [Infinity, -Infinity]) {
      const byPrice = computeOrderPricing({ gpuId: 'missing', pricePerHour: bad, durationMinutes: 60 });
      expect(byPrice.pricePerHour).toBe(0);
      expect(byPrice.totalPrice).toBe(0);

      const locked = computeOrderPricing({ gpuId: 'missing', pricePerHour: 100, totalPrice: bad, durationMinutes: 60 });
      expect(locked.totalPrice).toBe(100);

      const badDuration = computeOrderPricing({ gpuId: 'missing', pricePerHour: 100, durationMinutes: bad });
      expect(badDuration.totalPrice).toBe(0);
    }
  });

  it('gpus.json の pricePerHour=1e999 で注文を作成しない（400）', async () => {
    const token = await registerAndLogin('nfprice');
    const gpuId = crypto.randomUUID();
    writeJsonRaw('gpus.json', `[{"id":"${gpuId}","name":"InfGPU","model":"M","vendor":"NVIDIA","memoryGB":16,"pricePerHour":1e999,"providerId":"provider","available":true}]`);
    const res = await request(app).post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ gpuId, durationMinutes: 60 });
    expect(res.statusCode).toBe(400);
  });
});

describe('GPU 集計・レビュー・占有判定の非有限値', () => {
  it('market stats / market-rate は pricePerHour=1e999 を集計へ混ぜない', async () => {
    const goodId = crypto.randomUUID();
    const badId = crypto.randomUUID();
    writeJsonRaw('gpus.json', `[{"id":"${goodId}","name":"Good","model":"M","vendor":"NVIDIA","memoryGB":16,"pricePerHour":100,"providerId":"p","available":true},{"id":"${badId}","name":"Bad","model":"M","vendor":"NVIDIA","memoryGB":16,"pricePerHour":1e999,"providerId":"p","available":true}]`);
    writeJsonRaw('orders.json', '[]');

    const stats = await request(app).get('/api/v1/marketplace/stats');
    expect(stats.statusCode).toBe(200);
    expect(stats.body.pricing).toEqual({
      avgPricePerHour: 100,
      minPricePerHour: 100,
      maxPricePerHour: 100,
    });

    const rate = await request(app).get(`/api/v1/gpus/${goodId}/market-rate`);
    expect(rate.statusCode).toBe(200);
    expect(rate.body.sampleCount).toBe(1);
    expect(rate.body.medianPricePerHour).toBe(100);
    expect(rate.body.maxPricePerHour).toBe(100);
  });

  it('orders.json の review.rating=1e999 は GPU 詳細・レビュー集計へ採用しない', async () => {
    const gpuId = crypto.randomUUID();
    const orderId = crypto.randomUUID();
    const at = new Date().toISOString();
    writeJsonRaw('gpus.json', `[{"id":"${gpuId}","name":"ReviewGPU","model":"M","vendor":"NVIDIA","memoryGB":16,"pricePerHour":100,"providerId":"p","available":true}]`);
    writeJsonRaw('orders.json', `[{"id":"${orderId}","gpuId":"${gpuId}","userId":"u","status":"completed","createdAt":"${at}","review":{"rating":1e999,"comment":"bad","reviewedAt":"${at}"}}]`);

    const detail = await request(app).get(`/api/v1/gpus/${gpuId}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.body.gpu.rating).toEqual({ average: null, count: 0 });

    const reviews = await request(app).get(`/api/v1/gpus/${gpuId}/reviews`);
    expect(reviews.statusCode).toBe(200);
    expect(reviews.body.total).toBe(0);
    expect(reviews.body.ratingAverage).toBeNull();
    expect(reviews.body.reviews).toEqual([]);
  });

  it('orders.json の durationMinutes=-1e999 を zero-length 扱いせず占有判定を fail-closed にする', async () => {
    const token = await registerAndLogin('nfslot');
    const gpuId = crypto.randomUUID();
    const orderId = crypto.randomUUID();
    const past = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
    writeJsonRaw('gpus.json', `[{"id":"${gpuId}","name":"SlotGPU","model":"M","vendor":"NVIDIA","memoryGB":16,"pricePerHour":100,"providerId":"provider","available":true}]`);
    writeJsonRaw('orders.json', `[{"id":"${orderId}","gpuId":"${gpuId}","userId":"other","status":"active","durationMinutes":-1e999,"scheduledStartAt":"${past}","createdAt":"${past}","startedAt":"${past}"}]`);

    const res = await request(app).post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ gpuId, durationMinutes: 60 });
    expect(res.statusCode).toBe(409);
  });
});

describe('reputations.json の非有限カウンタ', () => {
  it('slashCount=-1e999 を無スラッシュへ回復せず、後続の slash 後も保守側カウンタを維持する', () => {
    writeJsonRaw('reputations.json', '[{"id":"r1","providerId":"p-rep-inf","stats":{"completedJobs":20,"failedJobs":0,"auditPasses":0,"auditFails":0,"slaUptimePct":100,"interruptionRate":0,"stake":0,"slashCount":-1e999}}]');
    const { createReputationService } = require('../../src/reputation/reputation-service');
    const { NONFINITE_COUNT_CEILING } = require('../../src/reputation/reputation-scorer');
    const svc = createReputationService();
    const before = svc.getScore('p-rep-inf');
    expect(before.components.slashPenalty).toBe(1);
    expect(before.score).toBe(0);
    svc.slash('p-rep-inf');
    const stats = svc.getStats('p-rep-inf');
    expect(stats.slashCount).toBeGreaterThan(NONFINITE_COUNT_CEILING);
    expect(Number.isFinite(stats.slashCount)).toBe(true);
    expect(Number.isFinite(stats.completedJobs)).toBe(true);
    expect(svc.getScore('p-rep-inf').score).toBe(0);
  });

  it('slaUptimePct/interruptionRate の 1e999 を未指定の満点既定へ倒さず reliability 0 にする', () => {
    writeJsonRaw('reputations.json', '[{"id":"r1","providerId":"p-sla-inf","stats":{"slaUptimePct":1e999}},{"id":"r2","providerId":"p-int-inf","stats":{"interruptionRate":1e999}}]');
    const { createReputationService } = require('../../src/reputation/reputation-service');
    const svc = createReputationService();

    expect(svc.getScore('p-sla-inf').components.reliability).toBe(0);
    expect(svc.getScore('p-int-inf').components.reliability).toBe(0);
    expect(svc.getScore('p-absent').components.reliability).toBe(1);
    expect(svc.getScore('p-sla-inf').score).toBeLessThan(svc.getScore('p-absent').score);
    expect(svc.getScore('p-int-inf').score).toBeLessThan(svc.getScore('p-absent').score);
  });

  it('failedJobs/auditFails の 1e999 を実績ゼロ件へ倒さず低い成功・検証率にする', () => {
    writeJsonRaw('reputations.json', '[{"id":"r1","providerId":"p-fail-inf","stats":{"completedJobs":20,"failedJobs":1e999,"auditPasses":10,"auditFails":0}},{"id":"r2","providerId":"p-audit-inf","stats":{"completedJobs":20,"failedJobs":0,"auditPasses":10,"auditFails":1e999}}]');
    const { createReputationService } = require('../../src/reputation/reputation-service');
    const svc = createReputationService();
    const failed = svc.getScore('p-fail-inf');
    const auditFailed = svc.getScore('p-audit-inf');
    const clean = svc.getScore('p-absent-clean');

    expect(failed.components.jobSuccess).toBeLessThan(1e-12);
    expect(auditFailed.components.verification).toBeLessThan(1e-12);
    expect(clean.components.jobSuccess).toBe(0.8);
    expect(clean.components.verification).toBe(0.8);
  });

  it('mutation で非有限の SLA 値を既定満点ではなく保守側の有限値として保存する', () => {
    writeJsonRaw('reputations.json', '[{"id":"r1","providerId":"p-sla-mutate","stats":{"completedJobs":20,"slaUptimePct":1e999,"interruptionRate":-1e999}}]');
    const { createReputationService } = require('../../src/reputation/reputation-service');
    const svc = createReputationService();
    svc.recordJobResult('p-sla-mutate', true);
    const stats = svc.getStats('p-sla-mutate');
    expect(stats.slaUptimePct).toBe(0);
    expect(stats.interruptionRate).toBe(1);
    expect(Number.isFinite(stats.completedJobs)).toBe(true);
  });
});

describe('gpus.json の非有限 minRenterRating', () => {
  it('minRenterRating=-1e999 を下限なしとして採用せず、資格判定を fail-closed にする', async () => {
    const { token, userId } = await registerAndLoginDetailed('nfelig');
    const gpuId = crypto.randomUUID();
    const at = new Date().toISOString();
    writeJsonRaw('gpus.json', `[{"id":"${gpuId}","name":"EligGPU","model":"M","vendor":"NVIDIA","memoryGB":16,"pricePerHour":100,"providerId":"provider","available":true,"minRenterRating":-1e999}]`);
    writeJsonRaw('orders.json', `[{"id":"${crypto.randomUUID()}","gpuId":"other","userId":"${userId}","status":"completed","createdAt":"${at}","renterReview":{"rating":1,"reviewedAt":"${at}"}}]`);

    const res = await request(app).get(`/api/v1/gpus/${gpuId}/eligibility`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.statusCode).toBe(200);
    expect(res.body.eligible).toBe(false);
    expect(res.body.reason).toBe('invalid_rating_floor');
  });
});

describe('GPU 一覧 filter/sort の非有限スペック', () => {
  it('memoryGB=1e999 をメモリ条件通過・メモリ順首位として採用しない', async () => {
    const goodId = crypto.randomUUID();
    const badId = crypto.randomUUID();
    writeJsonRaw('gpus.json', `[{"id":"${goodId}","name":"GoodMem","model":"M","vendor":"NVIDIA","memoryGB":16,"pricePerHour":100,"providerId":"p","available":true},{"id":"${badId}","name":"BadMem","model":"M","vendor":"NVIDIA","memoryGB":1e999,"pricePerHour":100,"providerId":"p","available":true}]`);
    writeJsonRaw('orders.json', '[]');

    const filtered = await request(app).get('/api/v1/gpus?minMemoryGB=16');
    expect(filtered.statusCode).toBe(200);
    expect(filtered.body.gpus.map(g => g.id)).toEqual([goodId]);

    const sorted = await request(app).get('/api/v1/gpus?sort=memory');
    expect(sorted.statusCode).toBe(200);
    expect(sorted.body.gpus[0].id).toBe(goodId);
  });

  it('pricePerHour=-1e999 を価格条件通過・価格順首位として採用しない', async () => {
    const goodId = crypto.randomUUID();
    const badId = crypto.randomUUID();
    writeJsonRaw('gpus.json', `[{"id":"${goodId}","name":"GoodPrice","model":"M","vendor":"NVIDIA","memoryGB":16,"pricePerHour":100,"providerId":"p","available":true},{"id":"${badId}","name":"BadPrice","model":"M","vendor":"NVIDIA","memoryGB":16,"pricePerHour":-1e999,"providerId":"p","available":true}]`);
    writeJsonRaw('orders.json', '[]');

    const filtered = await request(app).get('/api/v1/gpus?maxPrice=200');
    expect(filtered.statusCode).toBe(200);
    expect(filtered.body.gpus.map(g => g.id)).toEqual([goodId]);

    const sorted = await request(app).get('/api/v1/gpus?sort=price');
    expect(sorted.statusCode).toBe(200);
    expect(sorted.body.gpus[0].id).toBe(goodId);
  });
});

describe('estimate/schedule の非有限値', () => {
  it('estimate は pricePerHour=1e999 の GPU を valid price として受理しない', async () => {
    const gpuId = crypto.randomUUID();
    writeJsonRaw('gpus.json', `[{"id":"${gpuId}","name":"EstimateInfGPU","model":"M","vendor":"NVIDIA","memoryGB":16,"pricePerHour":1e999,"providerId":"p","available":true}]`);
    writeJsonRaw('orders.json', '[]');
    const res = await request(app).get(`/api/v1/gpus/${gpuId}/estimate?durationMinutes=60`);
    expect(res.statusCode).toBe(400);
  });

  it('estimate の空き判定は durationMinutes=-1e999 を zero-length 扱いしない', async () => {
    const gpuId = crypto.randomUUID();
    const past = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
    writeJsonRaw('gpus.json', `[{"id":"${gpuId}","name":"EstimateSlotGPU","model":"M","vendor":"NVIDIA","memoryGB":16,"pricePerHour":100,"providerId":"p","available":true}]`);
    writeJsonRaw('orders.json', `[{"id":"${crypto.randomUUID()}","gpuId":"${gpuId}","userId":"u","status":"active","durationMinutes":-1e999,"scheduledStartAt":"${past}","createdAt":"${past}"}]`);
    const res = await request(app).get(`/api/v1/gpus/${gpuId}/estimate?durationMinutes=60`);
    expect(res.statusCode).toBe(200);
    expect(res.body.availableAtRequestedTime).toBe(false);
  });

  it('schedule は durationMinutes=1e999 で 500 にならず占有スロットを返す', async () => {
    const gpuId = crypto.randomUUID();
    const past = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
    writeJsonRaw('gpus.json', `[{"id":"${gpuId}","name":"ScheduleGPU","model":"M","vendor":"NVIDIA","memoryGB":16,"pricePerHour":100,"providerId":"p","available":true}]`);
    writeJsonRaw('orders.json', `[{"id":"${crypto.randomUUID()}","gpuId":"${gpuId}","userId":"u","status":"active","durationMinutes":1e999,"scheduledStartAt":"${past}","createdAt":"${past}"}]`);
    const from = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const to = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const res = await request(app).get(`/api/v1/gpus/${gpuId}/schedule?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    expect(res.statusCode).toBe(200);
    expect(res.body.blockedSlots).toHaveLength(1);
    expect(Number.isFinite(Date.parse(res.body.blockedSlots[0].to))).toBe(true);
    expect(new Date(res.body.blockedSlots[0].to) > new Date(from)).toBe(true);
  });
});
