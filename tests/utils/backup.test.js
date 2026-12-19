// tests/utils/backup.test.js
// cloud-storage.js の遅延 require 化と backup.js のローカル世代バックアップ/リストアを検証。
// 背景: cloud-storage.js がトップレベルで googleapis/dropbox（任意依存・未宣言）を
// require していたため、googleapis 未インストール環境では require('backup') 自体が
// MODULE_NOT_FOUND で落ち、ローカル世代バックアップすら動かなかった。
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const BACKUP_DIR = path.join(ROOT, 'backups');

const backup = require('../../src/utils/backup');
const cloudStorage = require('../../src/utils/cloud-storage');

function modeOf(filePath) {
  return fs.statSync(filePath).mode & 0o777;
}

// POSIX permission bits are not implemented on Windows; exact octal assertions
// are meaningful only on POSIX hosts.
const posixTest = process.platform === 'win32' ? test.skip : test;

describe('cloud-storage の遅延 require', () => {
  test('任意 SDK 未導入でもモジュール読込自体は成功する', () => {
    expect(typeof cloudStorage.uploadToS3).toBe('function');
    expect(typeof cloudStorage.uploadToGoogleDrive).toBe('function');
    expect(typeof cloudStorage.uploadToDropbox).toBe('function');
  });

  test('未導入 SDK の呼出は MODULE_NOT_FOUND ではなく導入手順付きエラーになる', async () => {
    // googleapis / dropbox は package.json 未宣言（任意依存）のためこの環境では解決不可。
    // aws-sdk は optionalDependencies 宣言済みのため存在する場合は要求失敗になり得る —
    // その場合でも「require エラーでなく設定系エラー」を主張したいので緩めに検証。
    // googleapis は optionalDependencies 宣言済みのため、導入済みなら SDK 要求エラーでなく
    // 読み込めないローカルファイルの ENOENT で reject される（未処理 stream error で落ちない）ことを検証。
    let hasGoogleApis = true;
    try { require.resolve('googleapis'); } catch (_) { hasGoogleApis = false; }
    await expect(cloudStorage.uploadToGoogleDrive('/tmp/nope', 'x', null))
      .rejects.toThrow(hasGoogleApis ? /ENOENT/ : /googleapis/);
    await expect(cloudStorage.uploadToDropbox('/tmp/nope', '/x', 'tok'))
      .rejects.toThrow(/dropbox/);
  });
});

describe('backup.js: ローカル世代バックアップ', () => {
  let tmpFile;
  const createdBackups = [];

  beforeAll(() => {
    tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-backup-')), 'orders.json');
  });

  afterAll(() => {
    // テストが backups/ に残した世代ファイルを掃除する（リポジトリを汚さない）
    for (const f of createdBackups) {
      try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch (_) {}
    }
    fs.rmSync(path.dirname(tmpFile), { recursive: true, force: true });
  });

  test('世代付きバックアップが作成され、最新世代からリストアできる', () => {
    fs.writeFileSync(tmpFile, JSON.stringify([{ id: 'v1' }]));
    backup.backupLocalWithGeneration(tmpFile);

    const base = path.basename(tmpFile);
    const baks = fs.readdirSync(BACKUP_DIR).filter(f => f.startsWith(base + '.bak-'));
    expect(baks.length).toBe(1);
    createdBackups.push(...baks);

    fs.writeFileSync(tmpFile, 'not json{'); // 破損を模倣
    expect(backup.restoreFromLatestBackup(tmpFile)).toBe(true);
    expect(JSON.parse(fs.readFileSync(tmpFile))).toEqual([{ id: 'v1' }]);
  });

  posixTest('umask 0022 でも世代バックアップ複製を 0600 で作る', () => {
    const target = path.join(path.dirname(tmpFile), 'mode-backup.json');
    const base = path.basename(target);
    const payload = JSON.stringify({ secret: 'x'.repeat(128 * 1024) });
    fs.writeFileSync(target, payload);
    fs.chmodSync(target, 0o644);

    const previousUmask = process.umask(0o022);
    try {
      backup.backupLocalWithGeneration(target);
    } finally {
      process.umask(previousUmask);
    }

    const baks = fs.readdirSync(BACKUP_DIR).filter(f => f.startsWith(base + '.bak-'));
    expect(baks.length).toBe(1);
    createdBackups.push(...baks);
    const backupPath = path.join(BACKUP_DIR, baks[0]);
    expect(modeOf(backupPath)).toBe(0o600);
    expect(modeOf(target)).toBe(0o600);
    expect(fs.readFileSync(backupPath, 'utf8')).toBe(payload);
  });

  posixTest('緩い既存ファイルへリストアしても複製後は 0600 へ締め直す', () => {
    const target = path.join(path.dirname(tmpFile), 'mode-restore.json');
    const base = path.basename(target);
    const name = `${base}.bak-20990101000001`;
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.writeFileSync(path.join(BACKUP_DIR, name), '[]');
    fs.chmodSync(path.join(BACKUP_DIR, name), 0o644);
    createdBackups.push(name);

    fs.writeFileSync(target, 'corrupted{');
    fs.chmodSync(target, 0o644);
    expect(backup.restoreFromLatestBackup(target)).toBe(true);

    expect(JSON.parse(fs.readFileSync(target))).toEqual([]);
    expect(modeOf(target)).toBe(0o600);
  });

  test('同一ミリ秒の連続バックアップでも世代が黙って上書きされない', () => {
    const target = path.join(path.dirname(tmpFile), `collision-probe-${process.pid}-${Date.now()}.json`);
    const base = path.basename(target);
    jest.useFakeTimers({ now: new Date('2026-01-02T03:04:05.006Z') });
    try {
      fs.writeFileSync(target, JSON.stringify([{ version: 1 }]));
      backup.backupLocalWithGeneration(target);
      fs.writeFileSync(target, JSON.stringify([{ version: 2 }]));
      backup.backupLocalWithGeneration(target);
    } finally {
      jest.useRealTimers();
    }

    const baks = fs.readdirSync(BACKUP_DIR).filter(f => f.startsWith(base + '.bak-'));
    createdBackups.push(...baks);
    expect(baks).toHaveLength(2);
    const payloads = baks.map((name) => JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, name), 'utf8')));
    expect(payloads).toContainEqual([{ version: 1 }]);
    expect(payloads).toContainEqual([{ version: 2 }]);
  });

  test('存在しないファイルのバックアップは no-op', () => {
    const missing = path.join(path.dirname(tmpFile), 'not-here.json');
    expect(() => backup.backupLocalWithGeneration(missing)).not.toThrow();
  });

  test('バックアップが存在しない場合は false を返す', () => {
    const nope = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-nobak-')), 'nonexistent.json');
    expect(backup.restoreFromLatestBackup(nope)).toBe(false);
    fs.rmSync(path.dirname(nope), { recursive: true, force: true });
  });

  test('最新世代が破損している場合は有効な旧世代から復元する', () => {
    // 他テストが残した実バックアップと混ざらないよう専用ファイル名を使う
    const target = path.join(path.dirname(tmpFile), 'vdc-test.json');
    const base = path.basename(target);
    const names = [
      `${base}.bak-20200101000001`,
      `${base}.bak-20200101000002`,
    ];
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.writeFileSync(path.join(BACKUP_DIR, names[0]), JSON.stringify([{ id: 'old-good' }]));
    fs.writeFileSync(path.join(BACKUP_DIR, names[1]), '{truncated'); // 最新 = 破損
    createdBackups.push(...names);

    fs.writeFileSync(target, 'corrupted{');
    expect(backup.restoreFromLatestBackup(target)).toBe(true);
    expect(JSON.parse(fs.readFileSync(target))).toEqual([{ id: 'old-good' }]);
  });

  test('array 契約ファイルで object root の世代をスキップし旧世代から復元する', () => {
    const target = path.join(path.dirname(tmpFile), 'gpus.json');
    const base = path.basename(target);
    const names = [
      `${base}.bak-20990101000001`,
      `${base}.bak-20990101000002`,
    ];
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.writeFileSync(path.join(BACKUP_DIR, names[0]), JSON.stringify([{ id: 'old-good' }]));
    fs.writeFileSync(path.join(BACKUP_DIR, names[1]), '{"not":"an array"}');
    createdBackups.push(...names);

    fs.writeFileSync(target, 'corrupted{');
    expect(backup.restoreFromLatestBackup(target)).toBe(true);
    expect(JSON.parse(fs.readFileSync(target))).toEqual([{ id: 'old-good' }]);
  });

  test('array 契約ファイルで非 object 要素を含む世代をスキップする', () => {
    const target = path.join(path.dirname(tmpFile), 'users.json');
    const base = path.basename(target);
    const names = [
      `${base}.bak-20990101000001`,
      `${base}.bak-20990101000002`,
    ];
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.writeFileSync(path.join(BACKUP_DIR, names[0]), JSON.stringify([{ id: 'old-good' }]));
    fs.writeFileSync(path.join(BACKUP_DIR, names[1]), JSON.stringify([{ id: 'newer' }, null]));
    createdBackups.push(...names);

    fs.writeFileSync(target, 'corrupted{');
    expect(backup.restoreFromLatestBackup(target)).toBe(true);
    expect(JSON.parse(fs.readFileSync(target))).toEqual([{ id: 'old-good' }]);
  });

  test('object 契約ファイルで array root の世代をスキップし旧世代から復元する', () => {
    const target = path.join(path.dirname(tmpFile), 'notification-settings.json');
    const base = path.basename(target);
    const names = [
      `${base}.bak-20990101000001`,
      `${base}.bak-20990101000002`,
    ];
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.writeFileSync(path.join(BACKUP_DIR, names[0]), JSON.stringify({ user1: { email: 'u@example.com' } }));
    fs.writeFileSync(path.join(BACKUP_DIR, names[1]), '[]');
    createdBackups.push(...names);

    fs.writeFileSync(target, 'corrupted{');
    expect(backup.restoreFromLatestBackup(target)).toBe(true);
    expect(JSON.parse(fs.readFileSync(target))).toEqual({ user1: { email: 'u@example.com' } });
  });

  test('shape の合わない世代だけでは false を返し対象ファイルを変更しない', () => {
    const target = path.join(path.dirname(tmpFile), 'sla.json');
    const base = path.basename(target);
    const names = [`${base}.bak-20990101000003`, `${base}.bak-20990101000004`];
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.writeFileSync(path.join(BACKUP_DIR, names[0]), '[]');
    fs.writeFileSync(path.join(BACKUP_DIR, names[1]), '"not an object"');
    createdBackups.push(...names);

    fs.writeFileSync(target, 'still-corrupt{');
    expect(backup.restoreFromLatestBackup(target)).toBe(false);
    expect(fs.readFileSync(target, 'utf8')).toBe('still-corrupt{');
  });

  test('全世代が破損している場合は false を返し対象ファイルを変更しない', () => {
    const target = path.join(path.dirname(tmpFile), 'vdc-test2.json');
    const base = path.basename(target);
    const names = [`${base}.bak-20200101000003`, `${base}.bak-20200101000004`];
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    for (const n of names) fs.writeFileSync(path.join(BACKUP_DIR, n), '{broken');
    createdBackups.push(...names);

    fs.writeFileSync(target, 'still-corrupt{');
    expect(backup.restoreFromLatestBackup(target)).toBe(false);
    // 破損データで上書きしていないことを確認（現在のファイル内容が維持されている）
    expect(fs.readFileSync(target, 'utf8')).toBe('still-corrupt{');
  });
});
