// lib/utils/cookies.js — Temporary Netscape cookie file helpers and cookie header validation.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Write a cookie header string (`a=1; b=2`) into a temporary Netscape cookies.txt
 * file with owner-only permissions (0600), run `fn(filePath)`, and unconditionally
 * delete the file afterwards so secrets never appear on child CLI arguments.
 */
function createTempNetscapeCookieFile(cookieHeader, domain) {
  const raw = typeof cookieHeader === 'string' ? cookieHeader.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim() : '';
  if (!raw) return null;
  const safeDomain = String(domain || '').replace(/[\r\n\t\s]/g, '').trim();
  if (!safeDomain) return null;
  const lines = ['# Netscape HTTP Cookie File'];
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!name || /[\t\r\n]/.test(name) || /[\t\r\n]/.test(value)) continue;
    lines.push(`${safeDomain}\tTRUE\t/\tTRUE\t0\t${name}\t${value}`);
  }
  if (lines.length === 1) return null;

  const filePath = path.join(os.tmpdir(), `tlr-cookies-${process.pid}-${crypto.randomBytes(12).toString('hex')}.txt`);
  fs.writeFileSync(filePath, lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(filePath, 0o600); } catch { /* Windows */ }
  const cleanup = () => {
    try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch {}
  };
  return { filePath, cleanup };
}

async function withTempCookieFile(cookieHeader, domain, fn) {
  const temp = createTempNetscapeCookieFile(cookieHeader, domain);
  if (!temp) return fn(null);
  try {
    return await fn(temp.filePath);
  } finally {
    temp.cleanup();
  }
}

/**
 * Return true only if `raw` looks like a formatted `name=value` cookie header
 * (multiple `;`-delimited pairs or `name=value` where `value` is not just base64 `=` padding).
 */
function isCookieHeaderString(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return false;
  if (s.includes(';')) return true;
  const m = s.match(/^([A-Za-z_][A-Za-z0-9_.-]{0,63})=(.+)$/);
  return Boolean(m && !/^=+$/.test(m[2]));
}

module.exports = {
  createTempNetscapeCookieFile,
  withTempCookieFile,
  isCookieHeaderString,
};
