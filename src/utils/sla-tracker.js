// SLA（稼働率保証）自動集計・表示ユーティリティ
const fs = require('fs');
const path = require('path');
const { atomicWriteJSON } = require('../db/json/atomicWrite');
const { registerDaemon, unregisterDaemon } = require('./daemon-registry');
const { resolveDataDir } = require('../db/json/data-dir');
const { isPlainObject } = require('../db/json/json-shape');
const { logger } = require('./logger');
const { resilientNotify } = require('./resilient-notify');
const { quarantineCorruptFile } = require('./quarantine-corrupt-file');

const SLA_PATH = path.join(resolveDataDir(), 'sla.json');
const CHECK_INTERVAL = 60 * 1000; // 1分
const HEALTH_TIMEOUT_MS = 5_000; // /health 応答待ちの上限
const MAX_SLA_HISTORY_ENTRIES = 1440;


// PORT は server 起動側の config.js では 1–65535 の整数だけが受理される。
// ここで生文字列を URL へ埋めると、PORT=abc のとき server は既定 3000 で
// 起動しているのに死活監視だけ不正 URL へ向かい、稼働率が恒久的に down 集計へ
// 固定される。同じ契約で検証し、不正値は警告して既定ポートへ倒す。
function resolvePort(env = process.env) {
  const raw = env.PORT;
  if (raw === undefined || raw === '') return 3000;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    logger.warn(`Invalid PORT="${raw}", expected integer in [1, 65535]; using default 3000 for SLA health checks`);
    return 3000;
  }
  return n;
}

let _timer = null;
let _running = false; // updateSLA の重複実行防止（load→save の RMW 競合回避）

function defaultSLA() {
  return { total: 0, up: 0, down: 0, history: [] };
}

function normalizeCounter(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value;
}

function normalizeSLA(parsed) {
  if (!isPlainObject(parsed)) return defaultSLA();
  const history = Array.isArray(parsed.history) ? parsed.history : [];
  return {
    total: normalizeCounter(parsed.total),
    up: normalizeCounter(parsed.up),
    down: normalizeCounter(parsed.down),
    history: history.length > MAX_SLA_HISTORY_ENTRIES ? history.slice(-MAX_SLA_HISTORY_ENTRIES) : history,
  };
}

function loadSLA() {
  if (!fs.existsSync(SLA_PATH)) return defaultSLA();
  try {
    return normalizeSLA(JSON.parse(fs.readFileSync(SLA_PATH, 'utf-8')));
  } catch (e) {
    quarantineCorruptFile(SLA_PATH, 'SLA', e);
    return defaultSLA();
  }
}
function saveSLA(sla) {
  atomicWriteJSON(SLA_PATH, sla);
}

async function checkAlive() {
  // HTTP/DB/主要プロセス等の死活監視（server.js の /health を参照）
  // fetch にタイムアウトが無いと応答しないサーバーで updateSLA が永遠に滞留し、
  // 以後の周期が全て再入ガードで空回りする。
  try {
    const port = resolvePort();
    const res = await fetch(`http://localhost:${port}/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function updateSLA() {
  // 重複実行防止: checkAlive が滞留したまま次の周期が走ると、
  // load→save の read-modify-write が競合してカウンタを相殺し合う。
  if (_running) return;
  _running = true;
  try {
    const sla = loadSLA();
    sla.total++;
    const alive = await checkAlive();
    if (alive) sla.up++;
    else sla.down++;
    sla.history.push({ time: new Date().toISOString(), alive });
    if (sla.history.length > MAX_SLA_HISTORY_ENTRIES) sla.history.shift(); // 1日分だけ保持
    saveSLA(sla);
    if (!alive) {
      logger.warn('[SLA] 死活監視NG');
      // 通知経路未設定/全失敗でも集計ループを止めない
      try {
        await resilientNotify('[Strawberry] 死活監視NG: サービスが応答しません');
      } catch (e) {
        logger.warn(`[SLA] 通知失敗: ${e.message}`);
      }
    }
  } finally {
    _running = false;
  }
}

function getSLAStats() {
  const sla = loadSLA();
  const rate = sla.total ? (sla.up / sla.total) : 1;
  return { uptimeRate: rate, up: sla.up, total: sla.total, down: sla.down };
}

function startSLATracker() {
  if (_timer) return;
  // テスト環境でのタイマー抑止は service-monitor と同じ方針。
  // Jest はテストファイルごとにモジュールを再ロードするため、ここで周期
  // タイマーを張ると実タイマーが各スイートで残存しイベントループを圧迫する。
  if (process.env.NODE_ENV === 'test') return;
  _timer = setInterval(() => {
    updateSLA().catch((e) => logger.warn(`[SLA] updateSLA failed: ${e.message}`));
  }, CHECK_INTERVAL);
  if (_timer.unref) _timer.unref(); // タイマーがプロセス終了を妨げないように
  registerDaemon('sla-tracker', stopSLATracker);
}

function stopSLATracker() {
  unregisterDaemon('sla-tracker');
  if (_timer) {
    clearInterval(_timer);
    _timer = null;
  }
}

module.exports = { startSLATracker, stopSLATracker, getSLAStats, updateSLA, normalizeSLA, _resolvePort: resolvePort };
