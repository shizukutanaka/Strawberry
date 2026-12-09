// GPUごとの障害・エラー履歴記録＋障害発生時の多段通知
const fs = require('fs');
const path = require('path');
const { atomicWriteJSON } = require('../db/json/atomicWrite');
const { withLock } = require('../utils/async-lock');
const { sendNotification, NotifyType } = require('../utils/notifier');
const { logger } = require('../utils/logger');

const HISTORY_PATH = path.join(__dirname, '../../logs/gpu-error-history.json');
// 1ファイルに全 GPU の履歴を保持するため、gpu-health-monitor / gpu-liveness-monitor
// からの並行 recordGpuError が read-modify-write で失う更新を防ぐプロセス内 mutex。
const HISTORY_LOCK = 'gpu-error-history';
// 履歴ファイルの鍵数上限。gpuId は検出 GPU の uuid だが呼び出し側が任意文字列を
// 渡せるため、無制限だとファイルが永久増殖する。上限超過時は最も古い鍵から除く。
const MAX_GPU_KEYS = 1000;
// GPU ごとの履歴件数上限。書き込み時だけでなく読み込み時にも適用し、
// 過去の破損・手動編集で上限超過となった配列が読み出しや再保存で残り続けるのを防ぐ。
const MAX_ENTRIES_PER_GPU = 100;

function loadHistory() {
  if (!fs.existsSync(HISTORY_PATH)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf-8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const truncations = [];
    for (const gpuId of Object.keys(parsed)) {
      if (!Array.isArray(parsed[gpuId])) {
        parsed[gpuId] = [];
      } else if (parsed[gpuId].length > MAX_ENTRIES_PER_GPU) {
        const originalCount = parsed[gpuId].length;
        // 書き込み時ローテーションと同じく末尾（新しい方）を残し、古い方から落とす。
        parsed[gpuId] = parsed[gpuId].slice(-MAX_ENTRIES_PER_GPU);
        truncations.push({
          gpuId,
          originalCount,
          droppedCount: originalCount - MAX_ENTRIES_PER_GPU,
          keptCount: MAX_ENTRIES_PER_GPU
        });
      }
    }
    if (truncations.length > 0) {
      const detail = truncations.map((t) =>
        `gpuId=${JSON.stringify(t.gpuId)} originalCount=${t.originalCount} droppedCount=${t.droppedCount} keptCount=${t.keptCount}`
      ).join('; ');
      logger.warn(`[GPUエラー履歴] persisted history truncated to cap: ${detail}`, { truncations });
    }
    return parsed;
  } catch (e) {
    logger.error('Failed to load GPU error history:', e);
    // 破損ファイルを退避: このまま {} を返すと呼び出し側の saveHistory が破損ファイルを
    // 上書きし、クラッシュ直前の履歴（障害解析の証跡）が消える。.corrupt-* へ改名して
    // 保持し、新しい履歴は空から開始する。
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.renameSync(HISTORY_PATH, `${HISTORY_PATH}.corrupt-${stamp}`);
    } catch (_) { /* 退避失敗時は上書きを許容する（観測可能性を失わない） */ }
    return {};
  }
}

// eviction の「古さ」は Object.keys の列挙順ではなく、各鍵の最古エントリ時刻
// （最初に記録された時刻）で判定する。整数様キー（"3" のような文字列）は
// JS のプロパティ列挙で数値順に先行するため列挙順は挿入順と一致せず、
// 列挙順依存だと最近書き込まれた整数様キーを「最古」と誤認して消してしまう
// （保存ファイル自体も整数様キーを先頭へ並べ替えるため、挿入順は復元不能）。
// エントリ時刻が読めない鍵（空配列・破損由来で正規化された鍵）は証跡が無い
// ものとして先に除き、同点は列挙順で安定させる（従来の文字列キーの挙動と一致）。
function orderKeysOldestFirst(history, keys) {
  const birthOf = (key) => {
    let min = null;
    for (const e of history[key]) {
      const t = e && typeof e.time === 'string' ? Date.parse(e.time) : NaN;
      if (Number.isFinite(t) && (min === null || t < min)) min = t;
    }
    return min;
  };
  return keys
    .map((key, index) => ({ key, index, birth: birthOf(key) }))
    .sort((a, b) => {
      if (a.birth === null && b.birth === null) return a.index - b.index;
      if (a.birth === null) return -1;
      if (b.birth === null) return 1;
      if (a.birth !== b.birth) return a.birth - b.birth;
      return a.index - b.index;
    })
    .map((d) => d.key);
}

function saveHistory(history) {
  try {
    atomicWriteJSON(HISTORY_PATH, history);
  } catch (e) {
    logger.error('Failed to save GPU error history:', e);
  }
}

async function recordGpuError(gpuId, error, context = {}) {
  // ロック内: load→mutate→save を直列化。通知送信はロック外に置く
  // （ネットワーク待ちで他 GPU の記録をブロックしない）。
  const entry = await withLock(HISTORY_LOCK, async () => {
    const history = loadHistory();
    const isNewGpu = !history[gpuId];
    {
      // 鍵数上限の正規化: 新規・既存を問わず、保存前に鍵数を上限へ戻す。
      // 新規鍵の場合は追加する1件分の枠を空ける。既に上限超過している履歴は、
      // 既存鍵への書き込みだけでも上限まで戻す（従来は新規鍵の書き込みでしか
      // 戻らず、超過状態のファイルがそのまま残り続けていた）。
      // 除去は最古の鍵（最古エントリ時刻順、orderKeysOldestFirst 参照）から。
      // 記録対象の鍵自体は除去対象から外す
      // （今まさに書く履歴を eviction で消さないため）。
      const keys = Object.keys(history);
      const inputGpuCount = keys.length;
      const limit = isNewGpu ? MAX_GPU_KEYS - 1 : MAX_GPU_KEYS;
      let remainingGpuCount = inputGpuCount;
      let evictedGpuCount = 0;
      let evictedEntryCount = 0;
      if (inputGpuCount > limit) {
        for (const candidate of orderKeysOldestFirst(history, keys)) {
          if (remainingGpuCount <= limit) break;
          if (candidate === gpuId) continue;
          evictedEntryCount += history[candidate].length;
          delete history[candidate];
          evictedGpuCount++;
          remainingGpuCount--;
        }
      }
      if (isNewGpu) history[gpuId] = [];
      if (evictedGpuCount > 0) {
        const eviction = {
          inputGpuCount,
          evictedGpuCount,
          evictedEntryCount,
          resultingGpuCount: Object.keys(history).length,
          maxGpuKeys: MAX_GPU_KEYS
        };
        logger.warn(
          `[GPUエラー履歴] GPU key eviction removed old keys: inputGpuCount=${inputGpuCount} evictedGpuCount=${evictedGpuCount} evictedEntryCount=${evictedEntryCount} resultingGpuCount=${eviction.resultingGpuCount} maxGpuKeys=${MAX_GPU_KEYS}`,
          { eviction }
        );
      }
    }
    const e = {
      time: new Date().toISOString(),
      error: typeof error === 'string' ? error : error.message,
      stack: error.stack || null,
      context
    };
    history[gpuId].push(e);
    // 最大100件に制限
    if (history[gpuId].length > MAX_ENTRIES_PER_GPU) {
      history[gpuId] = history[gpuId].slice(-MAX_ENTRIES_PER_GPU);
    }
    saveHistory(history);
    return e;
  });

  // 多段通知
  const msg = `【GPU障害検知】\nGPU: ${gpuId}\n${entry.error}\n発生時刻: ${entry.time}`;
  const channels = [
    process.env.LINE_TOKEN ? { type: NotifyType.LINE, opts: { token: process.env.LINE_TOKEN } } : null,
    process.env.DISCORD_WEBHOOK ? { type: NotifyType.DISCORD, opts: { webhookUrl: process.env.DISCORD_WEBHOOK } } : null,
    process.env.EMAIL_TO ? { type: NotifyType.EMAIL, opts: { to: process.env.EMAIL_TO, subject: '【Strawberry】GPU障害発生' } } : null
  ].filter(Boolean);
  for (const ch of channels) {
    try { await sendNotification(ch.type, msg, ch.opts); } catch(e) { logger.error('通知失敗', { channel: ch.type, error: e.message }); }
  }
  logger.gpuEvent('error', { gpuId, ...entry });
}

function getGpuErrorHistory(gpuId) {
  const history = loadHistory();
  return history[gpuId] || [];
}

module.exports = { recordGpuError, getGpuErrorHistory };
