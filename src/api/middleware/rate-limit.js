// src/api/middleware/rate-limit.js - APIレートリミット
const rateLimit = require('express-rate-limit');
// XFF 偽装耐性 + IPv6 /64 畳み込みの keyGenerator は ip-key.js に集約（security.js と共有）。
const { normalizeIpKey, rateLimitKeyGenerator } = require('./ip-key');

const message = {
  error: {
    type: 'RATE_LIMIT',
    message: 'リクエストが多すぎます。しばらく待って再試行してください。',
    statusCode: 429
  }
};

// テスト時は緩和（統合テストが多数の register/login を行うため）。
// max は関数を渡すとリクエスト毎に評価され、env での動的変更が可能。
const isTest = () => process.env.NODE_ENV === 'test';

// env の上限パース: Number(...) || 既定値 の形だと負値（"-5" は truthy）が
// 素通りして express-rate-limit の max が負値になり全リクエストが 429 化する。
// NaN・0・負値・非整数は警告して既定値へフォールバックする。
const { logger } = require('../../utils/logger');
function envLimit(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    logger.warn(`Invalid ${name}="${raw}", expected positive integer; using default ${fallback}`);
    return fallback;
  }
  return n;
}

// RFC 9110 §10.2.3: 429 応答には Retry-After を付ける（standardHeaders は
// RateLimit-* のみで Retry-After は付かない）。resetTime が取れなければウィンドウ秒数。
const makeHandler = (windowMs) => (req, res) => {
  const reset = req.rateLimit && req.rateLimit.resetTime;
  const retryAfterSec = reset instanceof Date
    ? Math.max(1, Math.ceil((reset.getTime() - Date.now()) / 1000))
    : Math.ceil(windowMs / 1000);
  res.set('Retry-After', String(retryAfterSec));
  res.status(429).json(message);
};

// 全エンドポイント共通: 1分間60リクエスト
const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: () => (isTest() ? 10000 : envLimit('RATE_LIMIT_MAX', 60)),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKeyGenerator,
  message,
  handler: makeHandler(60 * 1000)
});

// 認証エンドポイント専用: 15分間10リクエスト（ブルートフォース対策）
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: () => (isTest() ? 10000 : envLimit('AUTH_RATE_LIMIT_MAX', 10)),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKeyGenerator,
  message,
  handler: makeHandler(15 * 60 * 1000)
});

module.exports = limiter;
module.exports.authLimiter = authLimiter;
// テスト用フック（IPv6 /64 正規化と keyGenerator を直接検証する。ip-key.js から再エクスポート）
module.exports._envLimit = envLimit;
module.exports._normalizeIpKey = normalizeIpKey;
module.exports._rateLimitKeyGenerator = rateLimitKeyGenerator;
