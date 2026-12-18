// src/utils/ssrf-guard.js
// SSRF 対策の中核。Webhook 等の外向き HTTP 送信先が内部/予約ネットワークを指していないかを
// 「実際に名前解決した IP」で判定する。
//
// 既存の正規表現チェック（notification-settings.js）は URL 文字列に現れるリテラル private IP
// しか弾けず、以下をすり抜ける:
//   - DNS リバインディング / 内部ホスト名: evil.example.com が 127.0.0.1 に解決される
//   - 代替エンコード: http://2130706433/ (=127.0.0.1), http://0x7f000001/ など
// これらは「ホスト名を解決して得た IP」を分類することで初めて検出できる。
//
// 既知の残存リスク（許容）: 検証から実接続までの間に DNS が差し替わる TOCTOU。
// 完全な遮断には接続時 IP ピン留めが要るが、本ガードで実用的な攻撃面の大半を塞ぐ。
const dns = require('dns');
const net = require('net');

const IPV4_SPECIAL_ROWS = [
  ['0.0.0.0', 8, false],
  ['0.0.0.0', 32, false],
  ['10.0.0.0', 8, false],
  ['100.64.0.0', 10, false],
  ['127.0.0.0', 8, false],
  ['169.254.0.0', 16, false],
  ['172.16.0.0', 12, false],
  ['192.0.0.0', 24, false],
  ['192.0.0.0', 29, false],
  ['192.0.0.8', 32, false],
  ['192.0.0.9', 32, true],
  ['192.0.0.10', 32, true],
  ['192.0.0.170', 32, false],
  ['192.0.0.171', 32, false],
  ['192.0.2.0', 24, false],
  ['192.31.196.0', 24, true],
  ['192.52.193.0', 24, true],
  ['192.88.99.0', 24, null],
  ['192.88.99.2', 32, false],
  ['192.168.0.0', 16, false],
  ['192.175.48.0', 24, true],
  ['198.18.0.0', 15, false],
  ['198.51.100.0', 24, false],
  ['203.0.113.0', 24, false],
  ['240.0.0.0', 4, false],
  ['255.255.255.255', 32, false],
];

const IPV6_SPECIAL_ROWS = [
  ['::1', 128, false],
  ['::', 128, false],
  ['::ffff:0:0', 96, false],
  ['64:ff9b::', 96, true],
  ['64:ff9b:1::', 48, false],
  ['100::', 64, false],
  ['100:0:0:1::', 64, false],
  ['2001::', 23, false],
  ['2001::', 32, null],
  ['2001:1::1', 128, true],
  ['2001:1::2', 128, true],
  ['2001:1::3', 128, true],
  ['2001:2::', 48, false],
  ['2001:3::', 32, true],
  ['2001:4:112::', 48, true],
  ['2001:10::', 28, null],
  ['2001:20::', 28, true],
  ['2001:30::', 28, true],
  ['2001:db8::', 32, false],
  ['2002::', 16, null],
  ['2620:4f:8000::', 48, true],
  ['3fff::', 20, false],
  ['5f00::', 16, false],
  ['fc00::', 7, false],
  ['fe80::', 10, false],
];

function ipv4Number(addr) {
  return addr.split('.').reduce((value, part) => (value << 8n) | BigInt(part), 0n);
}

function ipv6Number(addr) {
  const groups = expandIpv6(addr);
  if (!groups) return null;
  return groups.reduce((value, group) => (value << 16n) | BigInt(group), 0n);
}

const IPV4_SPECIAL = IPV4_SPECIAL_ROWS.map(([text, prefix, global]) => ({
  base: ipv4Number(text), prefix, global,
}));
const IPV6_SPECIAL = IPV6_SPECIAL_ROWS.map(([text, prefix, global]) => ({
  base: ipv6Number(text), prefix, global,
}));
const LOW32 = 0xffffffffn;
const V4_MAPPED_BASE = ipv6Number('::ffff:0:0');
const V4_TRANSLATED_BASE = ipv6Number('::ffff:0:0:0');
const NAT64_BASE = ipv6Number('64:ff9b::');
const SIXTO4_BASE = ipv6Number('2002::');

// multicast と deprecated site-local は special-purpose registry 外だが、
// グローバル到達可能な宛先ではないため既存どおり遮断する。
IPV4_SPECIAL.push({ base: ipv4Number('224.0.0.0'), prefix: 4, global: false });
IPV6_SPECIAL.push({ base: ipv6Number('ff00::'), prefix: 8, global: false });
IPV6_SPECIAL.push({ base: ipv6Number('fec0::'), prefix: 10, global: false });

function inPrefix(value, base, bits, prefix) {
  const shift = BigInt(bits - prefix);
  return (value >> shift) === (base >> shift);
}

function longestSpecialRule(value, bits, rules) {
  let best = null;
  for (const rule of rules) {
    if (!inPrefix(value, rule.base, bits, rule.prefix)) continue;
    if (!best || rule.prefix > best.prefix) best = rule;
  }
  return best;
}

function ipv4GloballyReachable(value) {
  const rule = longestSpecialRule(value, 32, IPV4_SPECIAL);
  return rule ? rule.global === true : true;
}

function ipv6GloballyReachable(value) {
  if (inPrefix(value, V4_MAPPED_BASE, 128, 96)) return ipv4GloballyReachable(value & LOW32);
  if (inPrefix(value, V4_TRANSLATED_BASE, 128, 96)) return ipv4GloballyReachable(value & LOW32);
  if (inPrefix(value, NAT64_BASE, 128, 96)) return ipv4GloballyReachable(value & LOW32);
  if (inPrefix(value, SIXTO4_BASE, 128, 16)) return ipv4GloballyReachable((value >> 80n) & LOW32);
  if (inPrefix(value, 0n, 128, 96)) return ipv4GloballyReachable(value & LOW32);
  const rule = longestSpecialRule(value, 128, IPV6_SPECIAL);
  if (rule && rule.global !== true) return false;
  // The ISATAP marker (0000:5efe) can appear under any prefix, so it is
  // checked only after the registry table: it can narrow a globally
  // reachable address to its embedded IPv4, never widen a blocked one.
  if (((value >> 32n) & LOW32) === 0x5efen) return ipv4GloballyReachable(value & LOW32);
  return true;
}

// 与えられた IP 文字列が IANA special-purpose registry で Globally Reachable と
// 肯定されない宛先かどうかを判定する純関数。IPv4 を実アドレスとして担ぐ IPv6 表記は
// 内側の IPv4 で判定する。不正な入力は安全側に倒して true（ブロック）を返す。
function isPrivateIp(ip) {
  if (typeof ip !== 'string' || ip.length === 0) return true;
  const addr = ip.trim();
  const kind = net.isIP(addr);
  if (kind === 4) {
    return !ipv4GloballyReachable(ipv4Number(addr));
  }
  if (kind === 6) {
    const value = ipv6Number(addr);
    if (value === null) return true;
    return !ipv6GloballyReachable(value);
  }
  return true; // 有効な IP として解釈できない → ブロック
}

// IPv6 アドレスを 8 つの 16bit グループへ展開する。'::' 圧縮とドット4系テール
// （'::ffff:127.0.0.1' 形式）の両方に対応。解釈不能なら null（呼び出し側でブロック）。
function expandIpv6(addr) {
  let a = addr.toLowerCase();
  // ドット4系テールを2グループの16進へ変換（net.isIP 検証済みの前提だが一応検査）。
  const m = a.match(/^(.*):(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const v4 = `${m[2]}.${m[3]}.${m[4]}.${m[5]}`;
    if (net.isIP(v4) !== 4) return null;
    const [b1, b2, b3, b4] = v4.split('.').map(Number);
    a = `${m[1]}:${((b1 << 8) | b2).toString(16)}:${((b3 << 8) | b4).toString(16)}`;
  }
  const halves = a.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] === '' ? [] : halves[0].split(':');
  let groups;
  if (halves.length === 1) {
    if (left.length !== 8) return null;
    groups = left;
  } else {
    const right = halves[1] === '' ? [] : halves[1].split(':');
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...new Array(missing).fill('0'), ...right];
  }
  if (groups.length !== 8 || groups.some((x) => !/^[0-9a-f]{1,4}$/.test(x))) return null;
  return groups.map((x) => parseInt(x, 16));
}

// URL のホスト名を解決し、得られた全 IP が公開アドレスであることを保証する。
// 一つでも private/予約 に該当すれば throw する。スキームは http/https のみ許可。
// @param {string} url
// @param {(hostname:string)=>Promise<Array<{address:string}>>} [resolver] テスト用注入
async function assertPublicUrl(url, resolver) {
  if (!url || typeof url !== 'string') {
    throw new Error('SSRF blocked: empty or non-string URL');
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch (_) {
    throw new Error(`SSRF blocked: malformed URL: ${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`SSRF blocked: unsupported scheme: ${parsed.protocol}`);
  }
  // URL の hostname は IPv6 の場合 [] を含むので除去する。
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');

  // 明示的オプトインで private/loopback 宛を許可する（既定は無効＝安全側）。
  // セルフホスト環境で内部 Webhook（社内 Slack 互換エンドポイント等）へ送る正当な
  // ユースケースのための逃げ道。本番でこれを有効化するのは利用者の判断と責任に委ねる。
  const allowPrivate = process.env.SSRF_ALLOW_PRIVATE_WEBHOOKS === 'true'
    || process.env.SSRF_ALLOW_PRIVATE_WEBHOOKS === '1';
  if (allowPrivate) return true;

  // ホスト名がリテラル IP ならそのまま分類（DNS を引かない）。
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new Error(`SSRF blocked: ${hostname} is a private/reserved address`);
    }
    return true;
  }

  // それ以外は名前解決して、返ってきた全アドレスを検査する。
  const lookup = resolver || ((h) => dns.promises.lookup(h, { all: true }));
  let addresses;
  try {
    addresses = await lookup(hostname);
  } catch (e) {
    throw new Error(`SSRF blocked: DNS resolution failed for ${hostname}: ${e.message}`);
  }
  const list = Array.isArray(addresses) ? addresses : [addresses];
  if (list.length === 0) {
    throw new Error(`SSRF blocked: ${hostname} resolved to no addresses`);
  }
  for (const entry of list) {
    const address = typeof entry === 'string' ? entry : entry && entry.address;
    if (isPrivateIp(address)) {
      throw new Error(`SSRF blocked: ${hostname} resolves to private address ${address}`);
    }
  }
  return true;
}

// assertPublicUrl() で検証した URL へ送る axios の共通安全設定。
// maxRedirects:0 が本ガード成立の前提条件: 検証は「最初の URL」のホスト名だけを
// 解決するため、axios 既定（maxRedirects:5）でリダイレクト追従を許すと、
// 検証を通過した公開 URL が 30x で 127.0.0.1 や 169.254.169.254（クラウド
// メタデータ）へ誘導でき、ガードを完全に迂回される。timeout/サイズ上限は
// 攻撃者管理エンドポイントの無限レスポンスによる DoS 防止。
// assertPublicUrl を通した呼び出しは必ずこの設定を併用すること。
const SAFE_AXIOS_CONFIG = Object.freeze({
  timeout: 10_000,               // 10 秒でタイムアウト
  maxContentLength: 1_048_576,   // レスポンスボディ上限 1 MiB
  maxBodyLength: 1_048_576,      // リクエストボディ上限 1 MiB
  maxRedirects: 0,               // リダイレクト追従禁止（SSRF リダイレクト迂回を遮断）
});

module.exports = { isPrivateIp, assertPublicUrl, SAFE_AXIOS_CONFIG };
