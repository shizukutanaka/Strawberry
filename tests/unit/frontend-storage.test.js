const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '../..');

function writeHarness(dir) {
  for (const name of ['storage.js', 'auth.js']) {
    const source = fs.readFileSync(path.join(ROOT, 'public/js', name), 'utf8')
      .replace(/'\.\/(storage)\.js'/g, "'./$1.mjs'");
    fs.writeFileSync(path.join(dir, name.replace(/\.js$/, '.mjs')), source);
  }

  const harness = `
const mode = process.argv[2];
function createBacking(throwingMethods, throwingSetOnly) {
  const data = new Map();
  return {
    data,
    getItem(key) {
      if (throwingMethods) throw new Error('Access is denied');
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      if (throwingMethods || throwingSetOnly) throw new Error('Access is denied');
      data.set(key, String(value));
    },
    removeItem(key) {
      if (throwingMethods) throw new Error('Access is denied');
      data.delete(key);
    },
  };
}

let backing = null;
if (mode === 'throwing-getter') {
  const win = {};
  Object.defineProperty(win, 'localStorage', {
    configurable: true,
    get() { throw new Error('Access is denied'); },
  });
  globalThis.window = win;
} else {
  backing = createBacking(mode === 'throwing-methods', mode === 'throwing-set-only');
  globalThis.window = { localStorage: backing };
}

const storage = await import('./storage.mjs');
const auth = await import('./auth.mjs');
const entries = () => (backing ? Object.fromEntries(backing.data.entries()) : null);
const result = { mode };
result.helperSetPersisted = storage.setStorageItem('probe', 'value');
result.helperRead = storage.getStorageItem('probe');
result.availableAfterHelper = storage.isPersistentStorageAvailable();
result.sessionPersisted = auth.setSession('token-1', { id: 'u1', role: 'provider' }, 'refresh-1');
result.token = auth.getToken();
result.refreshToken = auth.getRefreshToken();
result.user = auth.getUser();
result.authenticated = auth.isAuthenticated();
result.backing = entries();
result.clearPersisted = auth.clearSession();
result.tokenAfterClear = auth.getToken();
result.backingAfterClear = entries();
result.availableAtEnd = storage.isPersistentStorageAvailable();
result.lastError = storage.getLastStorageError() ? storage.getLastStorageError().message : null;
console.log(JSON.stringify(result));
`;
  fs.writeFileSync(path.join(dir, 'harness.mjs'), harness);
}

function runScenario(mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strawberry-frontend-storage-'));
  try {
    writeHarness(dir);
    const output = execFileSync(process.execPath, [path.join(dir, 'harness.mjs'), mode], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(output.trim());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('frontend storage guard', () => {
  it('正常な localStorage では helper の読み書きと削除が従来どおり永続化される', () => {
    const r = runScenario('normal');
    expect(r.helperSetPersisted).toBe(true);
    expect(r.helperRead).toBe('value');
    expect(r.backing.probe).toBe('value');
    expect(r.availableAfterHelper).toBe(true);
    expect(r.lastError).toBeNull();
  });

  it('正常な localStorage では auth session が既存キーへ保存・削除される', () => {
    const r = runScenario('normal');
    expect(r.sessionPersisted).toBe(true);
    expect(r.backing['strawberry.token']).toBe('token-1');
    expect(r.backing['strawberry.refreshToken']).toBe('refresh-1');
    expect(JSON.parse(r.backing['strawberry.user'])).toEqual({ id: 'u1', role: 'provider' });
    expect(r.token).toBe('token-1');
    expect(r.refreshToken).toBe('refresh-1');
    expect(r.user).toEqual({ id: 'u1', role: 'provider' });
    expect(r.authenticated).toBe(true);
    expect(r.clearPersisted).toBe(true);
    expect(r.tokenAfterClear).toBeNull();
    expect(r.backingAfterClear['strawberry.token']).toBeUndefined();
    expect(r.backingAfterClear['strawberry.refreshToken']).toBeUndefined();
    expect(r.backingAfterClear['strawberry.user']).toBeUndefined();
  });

  it('localStorage へのアクセス自体が例外でも初期化中の読み書きが落ちず memory fallback を使う', () => {
    const r = runScenario('throwing-getter');
    expect(r.helperSetPersisted).toBe(false);
    expect(r.helperRead).toBe('value');
    expect(r.sessionPersisted).toBe(false);
    expect(r.token).toBe('token-1');
    expect(r.refreshToken).toBe('refresh-1');
    expect(r.user).toEqual({ id: 'u1', role: 'provider' });
    expect(r.authenticated).toBe(true);
    expect(r.availableAtEnd).toBe(false);
    expect(r.lastError).toBe('Access is denied');
    expect(r.clearPersisted).toBe(false);
    expect(r.tokenAfterClear).toBeNull();
  });

  it('localStorage のメソッドが例外でも初期化中の読み書きが落ちず memory fallback を使う', () => {
    const r = runScenario('throwing-methods');
    expect(r.helperSetPersisted).toBe(false);
    expect(r.helperRead).toBe('value');
    expect(r.sessionPersisted).toBe(false);
    expect(r.token).toBe('token-1');
    expect(r.refreshToken).toBe('refresh-1');
    expect(r.user).toEqual({ id: 'u1', role: 'provider' });
    expect(r.authenticated).toBe(true);
    expect(r.availableAtEnd).toBe(false);
    expect(r.lastError).toBe('Access is denied');
    expect(r.tokenAfterClear).toBeNull();
  });

  it('書き込みだけが例外でも保存失敗を明示しつつ現在ページ内では session を保持する', () => {
    const r = runScenario('throwing-set-only');
    expect(r.helperSetPersisted).toBe(false);
    expect(r.helperRead).toBe('value');
    expect(r.sessionPersisted).toBe(false);
    expect(r.token).toBe('token-1');
    expect(r.refreshToken).toBe('refresh-1');
    expect(r.user).toEqual({ id: 'u1', role: 'provider' });
    expect(r.backing['strawberry.token']).toBeUndefined();
    expect(r.availableAtEnd).toBe(false);
    expect(r.lastError).toBe('Access is denied');
  });

  it('app.js と auth.js は localStorage へ直接アクセスしない', () => {
    for (const file of ['public/js/app.js', 'public/js/auth.js']) {
      const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
      expect(source).not.toMatch(/\blocalStorage\s*\./);
    }
  });
});
