// scripts/line-notify.js
// LINE通知モジュール（LINE_TOKENは環境変数LINE_TOKENで指定）
const axios = require('axios');

// 応答しない notify-api.line.me で監視プロセスが滞留しないようタイムアウトを付与。
const MAX_TIMER_INTERVAL_MS = 2147483647;
function resolveNotifyTimeoutMs(env = process.env) {
  const raw = env.LINE_NOTIFY_TIMEOUT_MS;
  if (raw === undefined || raw === '') return 10000;
  const n = Number(raw);
  // axios の timeout は内部で setTimeout へ渡される。signed 32bit 上限超過は
  // 1ms 縮退で即時失敗へ反転するため、黙って受理しない。parseInt の部分一致も拒否する。
  if (!Number.isFinite(n) || n <= 0 || n > MAX_TIMER_INTERVAL_MS) {
    console.warn(`[LINE Notify] Invalid LINE_NOTIFY_TIMEOUT_MS="${raw}", expected positive finite number in (0, ${MAX_TIMER_INTERVAL_MS}]; using default 10000`);
    return 10000;
  }
  return n;
}
const NOTIFY_TIMEOUT_MS = resolveNotifyTimeoutMs();

async function sendLineNotification(event, data) {
  if (!process.env.LINE_TOKEN) return;
  try {
    await axios.post('https://notify-api.line.me/api/notify',
      `message=[${event}] ${JSON.stringify(data)}`,
      {
        timeout: NOTIFY_TIMEOUT_MS,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Authorization': `Bearer ${process.env.LINE_TOKEN}`
        }
      }
    );
  } catch (e) {
    // axios のエラーオブジェクトは config.headers.Authorization（= LINE_TOKEN）を内包するため
    // 丸ごとログ出力しない。メッセージと HTTP ステータスのみ記録する。
    const status = e?.response?.status;
    console.warn('[LINE Notify] 通知失敗:', status ? `HTTP ${status}` : e?.message || 'unknown error');
  }
}

module.exports = { sendLineNotification, _resolveNotifyTimeoutMs: resolveNotifyTimeoutMs };
