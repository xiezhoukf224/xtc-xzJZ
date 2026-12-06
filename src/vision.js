'use strict';

const { FFMPEG, FFPROBE } = require('./ffbin');

const { spawn } = require('child_process');
const log = require('./logger');

const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT = 15000;
const FFMPEG_MAX_EDGE = 1280;   // 转码时最长边，再大对识别没帮助，只是多烧 token

// 上游普遍认的四种。HEIC/HEIF 是苹果专有格式，网关一律不认，只能转码
const OK_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

function sniffMime(buf) {
  if (!buf || buf.length < 12) return '';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.slice(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  if (buf.slice(4, 8).toString('ascii') === 'ftyp') return 'image/heic';
  return '';
}

function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h.endsWith('.local') || h.endsWith('.internal')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return h.includes(':') && (h === '::1' || h === '::' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h));
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function checkUrl(raw, opts) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return { ok: false, reason: 'empty-url' };
  if (s.length > 2000) return { ok: false, reason: 'bad-url' };
  let u;
  try { u = new URL(s); } catch (e) { return { ok: false, reason: 'bad-url' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, reason: 'bad-url' };
  if (u.username || u.password) return { ok: false, reason: 'bad-url' };
  if (!(opts && opts.allowPrivate) && isPrivateHost(u.hostname)) return { ok: false, reason: 'private-host' };
  return { ok: true, url: u, href: u.href };
}

function toJpeg(buf, maxEdge) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };

    let child;
    try {
      child = spawn(FFMPEG, [
        '-v', 'error',
        '-i', 'pipe:0',
        '-vf', `scale=w='min(iw,${maxEdge})':h='min(ih,${maxEdge})':force_original_aspect_ratio=decrease`,
        '-q:v', '5',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        'pipe:1',
      ], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      return finish(null);
    }

    const out = [];
    let errText = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) {  }
      finish(null);
    }, 20000);

    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => { if (errText.length < 600) errText += c.toString('utf8'); });
    child.on('error', () => { clearTimeout(timer); finish(null); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && out.length) return finish(Buffer.concat(out));
      if (errText) log.debug('ai', 'ffmpeg 转码失败: ' + errText.slice(0, 200));
      finish(null);
    });
    child.stdin.on('error', () => {  });
    child.stdin.end(buf);
  });
}

async function fetchBuf(url, opts) {
  const o = opts || {};
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), o.timeout || DEFAULT_TIMEOUT);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: ac.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
        Referer: 'https://www.xtc.watch/',
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
      },
    });
    if (!resp.ok) {
      try { resp.body && resp.body.cancel(); } catch (e) {  }
      return { ok: false, reason: 'http-' + resp.status };
    }
    const limit = o.maxBytes || DEFAULT_MAX_BYTES;
    const len = Number(resp.headers.get('content-length') || 0);
    if (len && len > limit * 2) {
      try { resp.body && resp.body.cancel(); } catch (e) {  }
      return { ok: false, reason: 'too-large' };
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    return { ok: true, buf, contentType: String(resp.headers.get('content-type') || '') };
  } catch (e) {
    if (e && e.name === 'AbortError') return { ok: false, reason: 'timeout' };
    return { ok: false, reason: 'fetch-failed' };
  } finally {
    clearTimeout(timer);
  }
}

async function toDataUrl(rawUrl, opts) {
  const o = opts || {};
  const t0 = Date.now();
  const c = checkUrl(rawUrl, o);
  if (!c.ok) return { ok: false, reason: c.reason };

  const maxBytes = o.maxBytes || DEFAULT_MAX_BYTES;
  const got = await fetchBuf(c.href, { maxBytes, timeout: o.timeout });
  if (!got.ok) return { ok: false, reason: got.reason };

  let buf = got.buf;
  let mime = sniffMime(buf);
  if (!mime) return { ok: false, reason: 'not-image' };

  if (OK_MIME.indexOf(mime) >= 0 && buf.length <= maxBytes) {
    return { ok: true, dataUrl: `data:${mime};base64,` + buf.toString('base64'), mime, bytes: buf.length, ms: Date.now() - t0 };
  }

  const converted = await toJpeg(buf, FFMPEG_MAX_EDGE);
  if (!converted || !converted.length) return { ok: false, reason: 'convert-failed' };
  if (converted.length > maxBytes) return { ok: false, reason: 'too-large' };
  mime = sniffMime(converted) || 'image/jpeg';
  log.debug('ai', `图片已转码 ${buf.length} → ${converted.length} 字节`);
  return { ok: true, dataUrl: `data:${mime};base64,` + converted.toString('base64'), mime, bytes: converted.length, ms: Date.now() - t0 };
}

module.exports = {
  toDataUrl, checkUrl, sniffMime, isPrivateHost,
  DEFAULT_MAX_BYTES, DEFAULT_TIMEOUT, FFMPEG_MAX_EDGE, OK_MIME,
};
