'use strict';
// Downloads one picture from a public web page for the assistant ("view_web_image"):
// a venue's gallery photo it found with web search. Guarded against reaching the
// user's own network: http(s) only, no private / loopback / link-local addresses
// (checked on the resolved IP at connect time, so DNS tricks don't help), at most
// 3 redirects, pictures only, at most 10 MB.

const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 15000;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

/** True for addresses that are not on the public internet. */
function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    if (mapped) return isPrivateAddress(mapped[1]);
    return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || /^fe[89ab]/.test(v) || v.startsWith('ff');
  }
  return true;
}

/** Throws unless the URL is a plain public http(s) address. Returns the URL object. */
function checkUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch (_) { throw Object.assign(new Error('Invalid URL'), { status: 400 }); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw Object.assign(new Error('Only http(s) links'), { status: 400 });
  if (u.username || u.password) throw Object.assign(new Error('Links with a login are not allowed'), { status: 400 });
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || (!host.includes('.') && !net.isIP(host))) {
    throw Object.assign(new Error('Private address'), { status: 403 });
  }
  if (net.isIP(host) && isPrivateAddress(host)) throw Object.assign(new Error('Private address'), { status: 403 });
  return u;
}

/** dns.lookup that refuses private addresses (used at connect time). `resolve` is replaceable for tests. */
function safeLookup(hostname, options, callback, resolve = dns.lookup) {
  resolve(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: net.isIP(addresses) }];
    const bad = list.find((a) => isPrivateAddress(a.address));
    if (bad || !list.length) return callback(Object.assign(new Error('Private address'), { status: 403, code: 'EPRIVATE' }));
    if (options && options.all) return callback(null, list);
    return callback(null, list[0].address, list[0].family);
  });
}

/** Fetch one picture. Resolves { type, data: Buffer, url } (url after redirects). */
function fetchImage(raw, { redirects = MAX_REDIRECTS, lookup = safeLookup } = {}) {
  const u = checkUrl(raw);
  const lib = u.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.get(u, {
      lookup, timeout: TIMEOUT_MS,
      headers: { 'user-agent': 'FreeVisualizer (venue photo preview)', accept: 'image/avif,image/webp,image/jpeg,image/png,image/*;q=0.8' },
    }, (res) => {
      const code = res.statusCode || 0;
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume();
        if (redirects <= 0) return reject(Object.assign(new Error('Too many redirects'), { status: 502 }));
        let next;
        try { next = new URL(res.headers.location, u).href; } catch (_) { return reject(Object.assign(new Error('Bad redirect'), { status: 502 })); }
        return fetchImage(next, { redirects: redirects - 1, lookup }).then(resolve, reject);
      }
      if (code !== 200) { res.resume(); return reject(Object.assign(new Error(`The site answered ${code}`), { status: 502 })); }
      const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!IMAGE_TYPES.has(type)) { res.resume(); return reject(Object.assign(new Error(`Not a picture (${type || 'unknown type'})`), { status: 415 })); }
      if (Number(res.headers['content-length']) > MAX_BYTES) { res.resume(); return reject(Object.assign(new Error('Picture larger than 10 MB'), { status: 413 })); }
      const chunks = []; let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_BYTES) { req.destroy(); reject(Object.assign(new Error('Picture larger than 10 MB'), { status: 413 })); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ type, data: Buffer.concat(chunks), url: u.href }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('The site did not answer in time'), { status: 504 })));
    req.on('error', (err) => reject(Object.assign(err, { status: err.status || 502 })));
  });
}

module.exports = { fetchImage, checkUrl, isPrivateAddress, safeLookup, MAX_BYTES };
