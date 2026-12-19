// backup.js - JSON永続化データの自動バックアップ・リストアスクリプト
// cloud-storage.js, notifier.jsを活用し、主要DBファイルを定期的にクラウドへバックアップ

const path = require('path');
const fs = require('fs');
const { uploadToS3, uploadToGoogleDrive, uploadToDropbox } = require('./cloud-storage');
const { sendNotification, NotifyType } = require('./notifier');
const { logger } = require('./logger');
const { appendAuditLog } = require('./audit-log');
const { resolveDataDir } = require('../db/json/data-dir');
const { isPlainObject, validateArrayOfObjects } = require('../db/json/json-shape');
const { mkdirPersistedDirSync, copyPersistedFileSync } = require('../db/json/file-permissions');

// バックアップ対象ファイルリスト（実データは data/ に格納）
const DATA_DIR = resolveDataDir();
// ローカルバックアップは data/ と同じディレクトリに置かず専用フォルダに隔離する。
// data/ に .bak-* ファイルが混在すると、他エンドポイントの path-traversal やディレクトリ
// リスティングで平文の取引データ・資格情報が読み取られるリスクがある。
const BACKUP_DIR = path.resolve(__dirname, '../../backups');
// バックアップ対象 = data/ 配下の永続化 JSON 全件。新しいリポジトリファイルが
// 追加された際に個別列挙から漏れると、そのデータだけ復元不能になるため、
// 列挙漏れ防止として data/*.json を実行時に走査して拾う（TARGET_FILES は
// テスト用に凍結した固定名一覧。実行時は _targetFiles() が動的に列挙する）。
const TARGET_FILES = [
  'orders.json',
  'gpus.json',
  'users.json',             // パスワードハッシュ・API キーを含む — 流出しないよう BACKUP_DIR に隔離
  'reputations.json',
  'revoked-tokens.json',    // 失効トークン — 消失すると logout 済み JWT が復活する
  'notification-settings.json',
  'watches.json',
  'uptime.json',
  'sla.json',
  'verifications.json',
  'bids.json',
  'sandbox-apikeys.json',
];

const ARRAY_OF_OBJECTS_FILES = new Set([
  'orders.json',
  'gpus.json',
  'users.json',
  'reputations.json',
  'watches.json',
  'uptime.json',
  'verifications.json',
  'sandbox-apikeys.json',
]);

const OBJECT_FILES = new Set([
  'revoked-tokens.json',
  'notification-settings.json',
  'sla.json',
]);

function validateBackupShape(fileName, parsed) {
  if (ARRAY_OF_OBJECTS_FILES.has(fileName)) {
    validateArrayOfObjects(parsed);
    return;
  }
  if (OBJECT_FILES.has(fileName) && !isPlainObject(parsed)) {
    throw new Error('parsed JSON is not a plain object');
  }
}

// 実行時は data/ 直下の *.json をすべて対象化（新規ファイルの列挙漏れ対策）。
// data/ 内の .bak・一時ファイルは対象外（.json 拡張のみ）。
function _targetFiles() {
  try {
    const found = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.json'));
    return found.length > 0 ? found : TARGET_FILES;
  } catch (_) {
    return TARGET_FILES;
  }
}

// 世代付きローカル自動バックアップ（専用 BACKUP_DIR に書き込む）
let backupSequence = 0;
function backupLocalWithGeneration(filePath) {
  if (!fs.existsSync(filePath)) return;
  try { mkdirPersistedDirSync(BACKUP_DIR); } catch (_) {}
  const base = path.basename(filePath);
  const now = new Date();
  const stamp = `${now.toISOString().replace(/[-:T.Z]/g, '')}-${process.pid}-${String(backupSequence++).padStart(6, '0')}`;
  const backupName = `${base}.bak-${stamp}`;
  const backupPath = path.join(BACKUP_DIR, backupName);
  copyPersistedFileSync(filePath, backupPath);
  // 古いバックアップを一定数だけ残す（例: 10世代）
  const backups = fs.readdirSync(BACKUP_DIR).filter(f => f.startsWith(base + '.bak-')).sort().reverse();
  for (let i = 10; i < backups.length; i++) {
    try { fs.unlinkSync(path.join(BACKUP_DIR, backups[i])); } catch (e) {}
  }
}

// ファイル破損・消失時の自動リストア（BACKUP_DIR から復元）。
// バックアップ自体が破損している（コピー途中の切断・ディスク枯渇での打ち切り等）
// 場合があり、検証なしで最新世代をコピーすると破損データで上書きしてしまうため、
// 新しい順に各世代を JSON パース検証し、有効な最初の世代から復元する。
function restoreFromLatestBackup(filePath) {
  const base = path.basename(filePath);
  if (!fs.existsSync(BACKUP_DIR)) return false;
  const backups = fs.readdirSync(BACKUP_DIR).filter(f => f.startsWith(base + '.bak-')).sort().reverse();
  for (const name of backups) {
    const src = path.join(BACKUP_DIR, name);
    try {
      validateBackupShape(base, JSON.parse(fs.readFileSync(src, 'utf8')));
    } catch (e) {
      logger.warn('バックアップ世代が破損のためスキップ', { file: name, error: e.message });
      continue;
    }
    try {
      copyPersistedFileSync(src, filePath);
      return true;
    } catch (e) { return false; }
  }
  return false;
}

async function backupAll() {
  for (const file of _targetFiles()) {
    const filePath = path.join(DATA_DIR, file);
    if (!fs.existsSync(filePath)) continue;
    // ローカル世代付きバックアップ
    try {
      backupLocalWithGeneration(filePath);
    } catch (e) {
      logger.error(`ローカルバックアップ失敗: ${file}`, { error: e.message });
    }
    try {
      let success = false;
      const errors = [];
      if (process.env.AWS_S3_BUCKET) {
        try {
          await uploadToS3(filePath, `backup/${file}`);
          success = true;
        } catch (e) {
          errors.push({ type: 'S3', error: e.message });
          logger.warn('S3バックアップ失敗', { error: e.message });
        }
      }
      if (process.env.DROPBOX_ACCESS_TOKEN) {
        try {
          await uploadToDropbox(filePath, `/backup/${file}`);
          success = true;
        } catch (e) {
          errors.push({ type: 'Dropbox', error: e.message });
          logger.warn('Dropboxバックアップ失敗', { error: e.message });
        }
      }
      if (process.env.GDRIVE_OAUTH_TOKEN) {
        try {
          await uploadToGoogleDrive(filePath, `backup/${file}`);
          success = true;
        } catch (e) {
          errors.push({ type: 'GDrive', error: e.message });
          logger.warn('GDriveバックアップ失敗', { error: e.message });
        }
      }
      if (success) {
        logger.info('バックアップ成功', { file });
        if (process.env.LINE_TOKEN) {
          sendNotification(NotifyType.LINE, `バックアップ成功: ${file}`, { token: process.env.LINE_TOKEN }).catch(()=>{});
        }
        appendAuditLog('backup_success', { file });
      } else {
        logger.error('全クラウドバックアップ失敗', { file, errors });
        if (process.env.LINE_TOKEN) {
          sendNotification(NotifyType.LINE, `全クラウドバックアップ失敗: ${file} ${JSON.stringify(errors)}`, { token: process.env.LINE_TOKEN }).catch(()=>{});
        }
        appendAuditLog('backup_failed', { file, errors });
      }
    } catch (err) {
      logger.error('バックアップ処理自体が異常終了', { error: err.message });
      if (process.env.LINE_TOKEN) {
        sendNotification(NotifyType.LINE, `バックアップ処理異常: ${file} ${err.message}`, { token: process.env.LINE_TOKEN }).catch(()=>{});
      }
      appendAuditLog('backup_exception', { file, error: err.message });
    }
  }
}

// CLI/cronから呼び出し可能に
if (require.main === module) {
  backupAll().then(() => {
    logger.info('全バックアップ処理完了');
    process.exit(0);
  }).catch(err => {
    logger.error('バックアップ全体でエラー', { error: err.message });
    process.exit(1);
  });
}

module.exports = {
  backupAll,
  backupLocalWithGeneration,
  restoreFromLatestBackup,
  TARGET_FILES,
  _targetFiles,
};
