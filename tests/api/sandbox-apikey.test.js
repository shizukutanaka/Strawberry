// tests/api/sandbox-apikey.test.js
// sandbox-apikey.js の直接ユニットテスト。
// 開発/テスト専用の API キー発行・検証 — generateApiKey の形式と isValidApiKey の
// 動作を固定する。
const os = require('os');
const path = require('path');
const fs = require('fs');
const { atomicWriteJSON } = require('../../src/db/json/atomicWrite');
const { resolveDataDir } = require('../../src/db/json/data-dir');

const KEY_PATH = path.join(resolveDataDir(), 'sandbox-apikeys.json');
const { generateApiKey, addApiKey, isValidApiKey } = require('../../src/api/sandbox-apikey');
const { logger } = require('../../src/utils/logger');

describe('sandbox-apikey', () => {
  let saved;
  beforeAll(() => {
    saved = fs.existsSync(KEY_PATH) ? fs.readFileSync(KEY_PATH) : null;
  });
  afterAll(() => {
    if (saved === null) {
      try { fs.unlinkSync(KEY_PATH); } catch {}
    } else {
      fs.writeFileSync(KEY_PATH, saved);
    }
    for (const name of fs.readdirSync(path.dirname(KEY_PATH))) {
      if (name.startsWith('sandbox-apikeys.json.corrupt-')) {
        try { fs.unlinkSync(path.join(path.dirname(KEY_PATH), name)); } catch (_) {}
      }
    }
  });
  beforeEach(() => {
    // 空のキーリストへリセット
    atomicWriteJSON(KEY_PATH, []);
  });

  it('generateApiKey は 48hex 文字列を返す（24 バイト）', () => {
    const k = generateApiKey();
    expect(k).toMatch(/^[0-9a-f]{48}$/);
  });

  it('連続呼出しで異なるキー（crypto.randomBytes）', () => {
    expect(generateApiKey()).not.toBe(generateApiKey());
  });

  it('isValidApiKey: 存在しないキーは false', () => {
    expect(isValidApiKey('deadbeef'.repeat(6))).toBe(false);
  });

  it('isValidApiKey: 永続化されたキーは true', () => {
    const k = generateApiKey();
    atomicWriteJSON(KEY_PATH, [{ userId: 'u1', key: k, created: new Date().toISOString() }]);
    expect(isValidApiKey(k)).toBe(true);
    const tampered = k.slice(0, -1) + (k.endsWith('0') ? '1' : '0');
    expect(isValidApiKey(tampered)).toBe(false);
  });

  it('破損/不在のキーファイルはクラッシュせず false', () => {
    fs.writeFileSync(KEY_PATH, '{broken');
    expect(isValidApiKey('x')).toBe(false);
    fs.rmSync(KEY_PATH, { force: true });
    expect(isValidApiKey('x')).toBe(false);
  });

  it.each([
    ['object', '{}'],
    ['string', '"oops"'],
    ['number', '12345'],
    ['null', 'null'],
  ])('非配列ルート (%s) でも検証・発行が落ちない', (_label, contents) => {
    fs.writeFileSync(KEY_PATH, contents);
    expect(isValidApiKey('x')).toBe(false);
    const issued = addApiKey('u-shape');
    expect(isValidApiKey(issued)).toBe(true);
  });

  it('unparseable なキーファイルは理由付きで退避し、発行時に証跡を上書きしない', () => {
    const dir = path.dirname(KEY_PATH);
    const corruptPayload = `{broken-sandbox-${process.pid}-${Date.now()}`;
    fs.writeFileSync(KEY_PATH, corruptPayload);
    const before = new Set(
      fs.readdirSync(dir).filter((name) => name.startsWith('sandbox-apikeys.json.corrupt-'))
    );
    const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
    let created = [];
    try {
      const issued = addApiKey('u-corrupt');
      expect(isValidApiKey(issued)).toBe(true);
      created = fs.readdirSync(dir)
        .filter((name) => name.startsWith('sandbox-apikeys.json.corrupt-') && !before.has(name));
      expect(created).toHaveLength(1);
      expect(fs.readFileSync(path.join(dir, created[0]), 'utf-8')).toBe(corruptPayload);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('corrupt sandbox-apikeys.json quarantined'),
        expect.objectContaining({ error: expect.any(String) })
      );
    } finally {
      errorSpy.mockRestore();
      for (const name of created) {
        try { fs.unlinkSync(path.join(dir, name)); } catch (_) {}
      }
    }
  });

  it('退避後も既に読み込み済みのキーを一貫して検証できる', () => {
    const valid = generateApiKey();
    atomicWriteJSON(KEY_PATH, [{ userId: 'u-cached', key: valid, created: new Date().toISOString() }]);
    expect(isValidApiKey(valid)).toBe(true);

    fs.writeFileSync(KEY_PATH, '{broken-after-cache');
    expect(isValidApiKey(valid)).toBe(true);
    expect(isValidApiKey(valid)).toBe(true);
  });

  it('null/非オブジェクト要素を無視し、有効なキーで検証・発行を続行できる', () => {
    const valid = generateApiKey();
    atomicWriteJSON(KEY_PATH, [
      null,
      { userId: 'u1', key: valid, created: new Date().toISOString() },
      ['unexpected'],
      'unexpected',
      42,
    ]);
    expect(isValidApiKey(valid)).toBe(true);
    const issued = addApiKey('u2');
    expect(isValidApiKey(issued)).toBe(true);
  });
});
