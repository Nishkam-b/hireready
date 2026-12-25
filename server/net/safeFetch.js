// Fetches a public web page on behalf of a visitor without letting the link reach
// private or internal addresses (SSRF). The address is checked at the moment of
// connecting, so a hostname can't pass the check and then resolve somewhere else.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const blocked = new net.BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(ip, bits, 'ipv4');

export function isPrivate(ip) {
  const family = net.isIP(ip);
  if (family === 4) return blocked.check(ip, 'ipv4');
  if (family !== 6) return true;
  // Only global unicast (2000::/3) is public. This also refuses ::1, fc00::/7, fe80::/10,
  // IPv4-mapped (::ffff:a.b.c.d) and NAT64 addresses. 2001:0::/32 (Teredo) and 2002::/16
  // (6to4) embed IPv4 addresses, so they are refused too.
  const first = ip.split(':');
  const a = parseInt(first[0] || '0', 16), b = parseInt(first[1] || '0', 16);
  return a < 0x2000 || a > 0x3fff || a === 0x2002 || (a === 0x2001 && (b === 0 || b === 0xdb8));
}

const notAllowed = () => new Error('That address is not allowed.');

function safeLookup(hostname, options, cb) {
  dns.lookup(hostname, { ...options, all: true }, (err, list) => {
    if (err) return cb(new Error('Could not find that website.'));
    if (!list.length || list.some((x) => isPrivate(x.address))) return cb(notAllowed());
    if (options.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}

function getOnce(url, { maxBytes, signal }) {
  return new Promise((resolve, reject) => {
    if (!['http:', 'https:'].includes(url.protocol)) return reject(new Error('Only http(s) links are supported.'));
    if (url.port && !['80', '443'].includes(url.port)) return reject(notAllowed());
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && isPrivate(host)) return reject(notAllowed()); // IP literals skip lookup()
    const req = (url.protocol === 'https:' ? https : http).get(url, {
      lookup: safeLookup,
      signal,
      agent: false,
      headers: { 'User-Agent': 'Mozilla/5.0 (HireReady job reader)', Accept: 'text/html' },
    }, (res) => {
      const chunks = [];
      let size = 0;
      const done = () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
      if (res.statusCode >= 300 && res.statusCode < 400) { res.destroy(); return done(); }
      res.on('data', (c) => {
        chunks.push(c);
        size += c.length;
        if (size >= maxBytes) { done(); res.destroy(); } // a huge page can't exhaust memory
      });
      res.on('end', done);
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

export async function safeFetch(link, { maxBytes = 1_000_000, timeoutMs = 12_000, maxRedirects = 3 } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  let url = new URL(link);
  for (let hop = 0; ; hop++) {
    const r = await getOnce(url, { maxBytes, signal });
    const loc = r.status >= 300 && r.status < 400 && r.headers.location;
    if (!loc) return r;
    if (hop >= maxRedirects) throw new Error('That link redirects too many times. Paste the job description instead.');
    url = new URL(loc, url);
  }
}
