// src/api/middleware/master-session.js
// master-auth（Google OAuth→TOTP→メール の3段階認証）用セッションミドルウェアの
// 単一共有インスタンス。
//
// このモジュールは express-session の session(...) 呼び出しを一度だけ行い、
// require キャッシュにより同一インスタンス（同一 MemoryStore）を全 import 元へ
// 配布する。master-auth.js の /master-auth/* ルートと、requireMasterAuth を
// 適用する他ルートが別々に session(...) を呼ぶと、
// それぞれが独立した MemoryStore を持ってしまい、同じセッション Cookie でも
// 互いの req.session を参照できない（片方で masterAuth=true にしても
// もう片方では未認証のまま）。このモジュールを両方から require することで
// req.session が同一ストアを参照し、3段階認証の完了状態を他ルートでも
// 正しく検証できるようにする。
const session = require('express-session');
const { requireSecret } = require('../../utils/config');
const { logger } = require('../../utils/logger');

// 3段階認証完了（masterAuth）を保持する昇格セッションの有効期限。
// cookie.maxAge を設定すると express-session は MemoryStore 側にも TTL を載せるため、
// ブラウザが Cookie を保持し続けてもサーバ側で確実に失効する。
// 資金アドレスを守るステップアップ認証のため絶対期限とし（rolling 延長しない）、
// 既定 30 分（GitHub sudo モード等の昇格認証の慣例）。
// 過大値は MemoryStore 側の expires が Invalid Date 化すると昇格状態が
// 無期限化し得るため、負値・非数値と同じく警告して既定値へ倒す
// （黙って延長も無期限化もしない）。表現可能な限界は JS Date の範囲に従う。
const DEFAULT_MASTER_SESSION_TTL_MS = 30 * 60 * 1000;
function resolveMasterSessionTtlMs(nowMs = Date.now()) {
  const raw = process.env.MASTER_SESSION_TTL_MS;
  if (raw === undefined || raw === '') return DEFAULT_MASTER_SESSION_TTL_MS;
  const n = Number(raw);
  const expiresAt = Number.isInteger(n) && n > 0 ? new Date(nowMs + n) : null;
  if (!expiresAt || !Number.isFinite(expiresAt.valueOf())) {
    logger.warn(`Invalid MASTER_SESSION_TTL_MS="${raw}", expected positive integer with a representable expiration date; using default ${DEFAULT_MASTER_SESSION_TTL_MS}`);
    return DEFAULT_MASTER_SESSION_TTL_MS;
  }
  return n;
}
const MASTER_SESSION_TTL_MS = resolveMasterSessionTtlMs();
const masterSessionOptions = {
  secret: requireSecret('SESSION_SECRET'),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    // path 未指定 = デフォルト '/' 全パスに Cookie を送信するため、
    // /master-auth/* で確立したセッションを他パスのルートからも参照できる。
    maxAge: MASTER_SESSION_TTL_MS
  }
};
const masterSession = session(masterSessionOptions);

// OAuth Web フロー（/auth/google|github）の state 保存専用セッション。
// プロバイダ（accounts.google.com / github.com）からの callback はクロスサイトの
// トップレベル遷移のため、SameSite=Strict の Cookie は送られず state 検証が必ず失敗する。
// state 保存用途に限定した Lax・短命・別名 Cookie のインスタンスを分けて提供する。
const oauthStateSession = session({
  name: 'strawberry.oauth',
  secret: requireSecret('SESSION_SECRET'),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 10 * 60 * 1000
  }
});

module.exports = { masterSession, masterSessionOptions, oauthStateSession, _resolveMasterSessionTtlMs: resolveMasterSessionTtlMs };
