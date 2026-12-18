// SSRF guard tests — IP classification and resolve-time URL validation.
// The resolve-time check is what defeats DNS rebinding and alternate IP
// encodings that the pure-regex check misses.
const { isPrivateIp, assertPublicUrl } = require('../../src/utils/ssrf-guard');

describe('isPrivateIp', () => {
  it('flags IPv4 loopback / RFC1918 / link-local / CGNAT as private', () => {
    for (const ip of [
      '127.0.0.1', '127.1.2.3', '0.0.0.0',
      '10.0.0.1', '10.255.255.255',
      '172.16.0.1', '172.31.255.255',
      '192.168.0.1', '192.168.1.1',
      '169.254.169.254', // cloud metadata
      '100.64.0.1',      // CGNAT
      '198.18.0.1',      // benchmark
      '224.0.0.1', '240.0.0.1', // multicast/reserved
    ]) {
      expect(isPrivateIp(ip)).toBe(true);
    }
  });

  it('allows ordinary public IPv4 addresses', () => {
    for (const ip of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '172.32.0.1', '192.167.1.1']) {
      expect(isPrivateIp(ip)).toBe(false);
    }
  });

  it('blocks IPv4 ranges the IANA registry does not mark globally reachable', () => {
    for (const ip of [
      '0.0.0.0', '0.1.2.3',
      '100.64.0.0', '100.127.255.255',
      '192.0.0.1', '192.0.0.7', '192.0.0.8', '192.0.0.11',
      '192.0.0.170', '192.0.0.171',
      '192.0.2.1', // TEST-NET-1
      '192.88.99.1', '192.88.99.2',
      '198.51.100.1', // TEST-NET-2
      '203.0.113.1', // TEST-NET-3
      '240.0.0.1', '255.255.255.255',
    ]) {
      expect(isPrivateIp(ip)).toBe(true);
    }
  });

  it('allows IPv4 rows the IANA registry marks globally reachable', () => {
    for (const ip of [
      '192.0.0.9', '192.0.0.10',
      '192.31.196.1', '192.52.193.1', '192.175.48.1',
      '100.63.255.255', '100.128.0.0',
      '198.17.255.255', '198.20.0.0',
    ]) {
      expect(isPrivateIp(ip)).toBe(false);
    }
  });

  it('handles IPv6 loopback, link-local, ULA, and mapped IPv4', () => {
    expect(isPrivateIp('::1')).toBe(true);
    expect(isPrivateIp('::')).toBe(true);
    expect(isPrivateIp('fe80::1')).toBe(true);
    expect(isPrivateIp('fc00::1')).toBe(true);
    expect(isPrivateIp('fd12:3456::1')).toBe(true);
    expect(isPrivateIp('::ffff:127.0.0.1')).toBe(true); // mapped loopback
    expect(isPrivateIp('2606:4700:4700::1111')).toBe(false); // public (cloudflare)
  });

  it('blocks the full fe80::/10 link-local range, not just the fe80: prefix', () => {
    // fe80::/10 covers fe80〜febf. A startsWith('fe80') check under-matches
    // fe90/fea0/feb0 link-local targets.
    for (const ip of ['fe80::1', 'fe90::1', 'fea0::1', 'febf::ffff:1', 'febf:0:0:0:0:0:0:1']) {
      expect(isPrivateIp(ip)).toBe(true);
    }
  });

  it('blocks IPv4-compatible / mapped / transition IPv6 embeddings of private IPv4', () => {
    expect(isPrivateIp('::7f00:1')).toBe(true);            // IPv4-compatible 127.0.0.1
    expect(isPrivateIp('::ffff:0a00:1')).toBe(true);       // mapped, hex-tail form of 10.0.0.1
    expect(isPrivateIp('64:ff9b::7f00:1')).toBe(true);     // NAT64 embedding 127.0.0.1
    expect(isPrivateIp('64:ff9b::127.0.0.1')).toBe(true);  // NAT64, dotted-quad tail
    expect(isPrivateIp('2002:7f00:1::')).toBe(true);       // 6to4 embedding 127.0.0.1
    expect(isPrivateIp('2001:0::ffff:ffff')).toBe(true);   // Teredo 2001:0::/32
  });

  it('blocks other reserved IPv6 ranges while keeping public IPv6 reachable', () => {
    expect(isPrivateIp('fec0::1')).toBe(true);            // deprecated site-local
    expect(isPrivateIp('ff02::1')).toBe(true);            // multicast
    expect(isPrivateIp('2001:db8::1')).toBe(true);        // documentation range
    expect(isPrivateIp('2606:4700:4700::1111')).toBe(false);
    expect(isPrivateIp('2001:4860:4860::8888')).toBe(false); // Google public DNS
    expect(isPrivateIp('2001:470::1')).toBe(false);
  });

  it('blocks IPv6 ranges the IANA registry does not mark globally reachable', () => {
    for (const ip of [
      '64:ff9b:1::1',
      '100::1', '100:0:0:1::1',
      '2001::1', '2001:100::1', '2001:1::4',
      '2001:2::1', '2001:10::1',
      '2002:7f00:1::',
      '3fff::1', '5f00::1',
    ]) {
      expect(isPrivateIp(ip)).toBe(true);
    }
  });

  it('allows globally reachable IPv6 rows and judges IPv4-carrying spellings by the embedded IPv4', () => {
    for (const ip of [
      '2001:1::1', '2001:1::2', '2001:1::3',
      '2001:3::1', '2001:4:112::1', '2001:20::1', '2001:30::1',
      '2620:4f:8000::1', '5f01::1',
      '::ffff:8.8.8.8', '::ffff:0:808:808', '::5efe:808:808',
      '64:ff9b::808:808', '2002:808:808::', '::808:808',
    ]) {
      expect(isPrivateIp(ip)).toBe(false);
    }
    for (const ip of [
      '::ffff:198.51.100.1', '::ffff:0:a00:1', '::5efe:a00:1',
      '64:ff9b::a00:1', '2002:a00:1::', '::a00:1',
    ]) {
      expect(isPrivateIp(ip)).toBe(true);
    }
  });

  it('does not let an ISATAP marker widen a blocked prefix', () => {
    // The 0000:5efe marker can appear under any prefix; a registry-blocked
    // prefix stays blocked even when the embedded IPv4 looks public.
    for (const ip of [
      'fe80::5efe:808:808', 'fc00::5efe:808:808', 'fd00::5efe:808:808',
      'ff02::5efe:808:808', 'fec0::5efe:808:808', '100::5efe:808:808',
      '3fff::5efe:808:808', '5f00::5efe:808:808', '2001:db8::5efe:808:808',
      '2001:2::5efe:808:808', '64:ff9b:1::5efe:808:808',
    ]) {
      expect(isPrivateIp(ip)).toBe(true);
    }
  });

  it('blocks malformed / non-IP input defensively', () => {
    expect(isPrivateIp('')).toBe(true);
    expect(isPrivateIp('not-an-ip')).toBe(true);
    expect(isPrivateIp(null)).toBe(true);
    expect(isPrivateIp('999.999.999.999')).toBe(true);
  });
});

describe('assertPublicUrl', () => {
  const publicResolver = async () => [{ address: '93.184.216.34', family: 4 }];
  const rebindResolver = async () => [{ address: '127.0.0.1', family: 4 }];

  it('passes when the hostname resolves to a public address', async () => {
    await expect(assertPublicUrl('https://example.com/hook', publicResolver)).resolves.toBe(true);
  });

  it('blocks DNS rebinding: a public-looking hostname resolving to loopback', async () => {
    await expect(assertPublicUrl('https://evil.example.com/hook', rebindResolver))
      .rejects.toThrow(/private address 127\.0\.0\.1/);
  });

  it('blocks when ANY resolved address is private (mixed result)', async () => {
    const mixed = async () => [{ address: '93.184.216.34' }, { address: '10.0.0.5' }];
    await expect(assertPublicUrl('https://example.com', mixed))
      .rejects.toThrow(/private address 10\.0\.0\.5/);
  });

  it('blocks literal private IP hosts without any DNS lookup', async () => {
    let called = false;
    const spy = async () => { called = true; return [{ address: '93.184.216.34' }]; };
    await expect(assertPublicUrl('http://127.0.0.1:8080/x', spy)).rejects.toThrow(/private\/reserved/);
    expect(called).toBe(false); // literal IP short-circuits, no resolver call
  });

  it('blocks TEST-NET-1/2/3 literal and resolved hosts', async () => {
    let called = false;
    const spy = async () => { called = true; return [{ address: '93.184.216.34' }]; };
    for (const url of ['http://192.0.2.1/', 'http://198.51.100.1/', 'http://203.0.113.1/']) {
      await expect(assertPublicUrl(url, spy)).rejects.toThrow(/private\/reserved/);
    }
    expect(called).toBe(false);

    for (const address of ['192.0.2.1', '198.51.100.1', '203.0.113.1']) {
      const resolver = async () => [{ address, family: 4 }];
      await expect(assertPublicUrl('https://public-looking.example/hook', resolver))
        .rejects.toThrow(new RegExp(`private address ${address.replaceAll('.', '\\.')}`));
    }
  });

  it('rejects non-http(s) schemes and malformed URLs', async () => {
    await expect(assertPublicUrl('file:///etc/passwd', publicResolver)).rejects.toThrow(/unsupported scheme/);
    await expect(assertPublicUrl('not a url', publicResolver)).rejects.toThrow(/malformed URL/);
  });

  it('rejects when DNS resolution itself fails', async () => {
    const failing = async () => { throw new Error('ENOTFOUND'); };
    await expect(assertPublicUrl('https://nope.invalid', failing)).rejects.toThrow(/DNS resolution failed/);
  });

  it('honors the SSRF_ALLOW_PRIVATE_WEBHOOKS opt-in for loopback targets', async () => {
    const saved = process.env.SSRF_ALLOW_PRIVATE_WEBHOOKS;
    process.env.SSRF_ALLOW_PRIVATE_WEBHOOKS = '1';
    try {
      // With the opt-in, a literal loopback host is allowed without resolving.
      await expect(assertPublicUrl('http://127.0.0.1:8080/hook')).resolves.toBe(true);
    } finally {
      if (saved === undefined) delete process.env.SSRF_ALLOW_PRIVATE_WEBHOOKS;
      else process.env.SSRF_ALLOW_PRIVATE_WEBHOOKS = saved;
    }
  });

  it('still validates scheme even when the opt-in is enabled', async () => {
    const saved = process.env.SSRF_ALLOW_PRIVATE_WEBHOOKS;
    process.env.SSRF_ALLOW_PRIVATE_WEBHOOKS = '1';
    try {
      await expect(assertPublicUrl('file:///etc/passwd')).rejects.toThrow(/unsupported scheme/);
    } finally {
      if (saved === undefined) delete process.env.SSRF_ALLOW_PRIVATE_WEBHOOKS;
      else process.env.SSRF_ALLOW_PRIVATE_WEBHOOKS = saved;
    }
  });
});
