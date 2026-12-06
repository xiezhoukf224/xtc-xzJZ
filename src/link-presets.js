
const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG_DIR = path.join(os.homedir(), '.watch-parent-cli');
const USER_FILE = path.join(CONFIG_DIR, 'links.txt');
const META_FILE = path.join(CONFIG_DIR, 'links.meta.json');
const BUILTIN_FILE = path.join(__dirname, 'link-presets.txt');

const LIMITS = { items: 100000, url: 2048, name: 200, bytes: 16 * 1024 * 1024 };

const SEARCH_LIMIT = 60;
const SEARCH_MAX = 500;

const REFRESH_MS = 6 * 3600 * 1000;
const FETCH_TIMEOUT_MS = 20000;

const DEFAULT_REMOTE = 'https://jz.laolibuhuifei.com/api/links.txt';

const MANUAL_HOLD_MS = 24 * 3600 * 1000;

// 名称末尾的分隔符和装饰符号，去掉后更干净：「支付宝忘记密码」而不是「支付宝忘记密码 -」
const NAME_TAIL = /[\t|,，、:：;；\-–—\s]+$/;

function hostOf(url) {
  try { return new URL(url).host || url; } catch (e) { return url; }
}

function urlKey(url) {
  return String(url).trim().toLowerCase().replace(/\/+$/, '');
}

function parse(text) {
  const out = [];
  const seen = new Set();
  const lines = String(text == null ? '' : text).replace(/^\uFEFF/, '').split(/\r?\n/);

  for (const raw of lines) {
    if (out.length >= LIMITS.items) break;
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;

    const hit = /https?:\/\//i.exec(line);
    if (!hit) continue;

    let url = line.slice(hit.index).trim();
    let name = line.slice(0, hit.index).trim().replace(NAME_TAIL, '');

    const sp = url.search(/\s/);
    if (sp > 0) url = url.slice(0, sp);
    if (url.length > LIMITS.url) continue;
    if (!/^https?:\/\/[^\s]+$/i.test(url)) continue;

    if (!name) name = hostOf(url);
    if (name.length > LIMITS.name) name = name.slice(0, LIMITS.name - 1) + '…';

    const key = urlKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, url });
  }
  return out;
}

function format(list) {
  const rows = (list || []).map((x) => String(x.name || hostOf(x.url)) + '\t' + String(x.url || ''));
  return rows.length ? rows.join('\n') + '\n' : '';
}

function lowerOf(list) {
  const low = new Array(list.length);
  for (let i = 0; i < list.length; i++) {
    low[i] = (list[i].name + ' ' + list[i].url).toLowerCase();
  }
  return low;
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { return null; }
}

function statOrNull(file) {
  try { return fs.statSync(file); } catch (e) { return null; }
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

function readMeta() {
  const raw = readText(META_FILE);
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : {};
  } catch (e) { return {}; }
}

function writeMeta(obj) {
  try { writeAtomic(META_FILE, JSON.stringify(obj, null, 2) + '\n'); } catch (e) {  }
}

let builtinCache = null;
function builtinIndex() {
  if (builtinCache) return builtinCache;
  const list = parse(readText(BUILTIN_FILE) || '');
  builtinCache = { list, low: lowerOf(list) };
  return builtinCache;
}

function builtinList() { return builtinIndex().list; }

let cache = null;

function currentIndex() {
  const st = statOrNull(USER_FILE);
  if (!st) return builtinIndex();
  if (cache && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache;
  const list = parse(readText(USER_FILE) || '');
  cache = { mtimeMs: st.mtimeMs, size: st.size, list, low: lowerOf(list) };
  return cache;
}

function currentList() { return currentIndex().list; }

function invalidate() { cache = null; }

function search(q, opts) {
  const o = opts || {};
  let limit = Number(o.limit);
  if (!Number.isFinite(limit) || limit <= 0) limit = SEARCH_LIMIT;
  limit = Math.min(Math.floor(limit), SEARCH_MAX);
  let offset = Number(o.offset);
  if (!Number.isFinite(offset) || offset < 0) offset = 0;
  offset = Math.floor(offset);

  const idx = currentIndex();
  const list = idx.list;
  const kw = String(q == null ? '' : q).trim().toLowerCase();
  const items = [];

  if (!kw) {
    const end = Math.min(list.length, offset + limit);
    for (let i = offset; i < end; i++) items.push(list[i]);
    return { items, matched: list.length, total: list.length, limit, offset, hasMore: end < list.length };
  }

  const terms = kw.split(/\s+/).filter(Boolean);
  const n = terms.length;
  const low = idx.low;
  let matched = 0;

  for (let i = 0; i < list.length; i++) {
    const s = low[i];
    let ok = true;
    for (let k = 0; k < n; k++) {
      if (s.indexOf(terms[k]) < 0) { ok = false; break; }
    }
    if (!ok) continue;
    matched++;
    if (matched > offset && items.length < limit) items.push(list[i]);
  }

  return { items, matched, total: list.length, limit, offset, hasMore: offset + items.length < matched };
}

function remoteUrlOf() {
  const env = String(process.env.JZ_LINKS_URL || '').trim();
  if (env) return env;
  return DEFAULT_REMOTE;
}

function autoOn(cfg) {
  return !(cfg && cfg.links && cfg.links.auto === false);
}

function checkUrl(url) {
  if (!/^https?:\/\/[^\s]+$/i.test(url)) return '地址要以 http:// 或 https:// 开头';
  return '';
}

function state(cfg, opts) {
  const meta = readMeta();
  const idx = currentIndex();
  const list = idx.list;
  const hasUser = !!statOrNull(USER_FILE);
  const builtin = statOrNull(BUILTIN_FILE);
  const envUrl = String(process.env.JZ_LINKS_URL || '').trim();

  let source = 'builtin';
  if (hasUser) source = meta.source === 'remote' ? 'remote' : 'user';

  const manualAt = Number(meta.manualAt) || 0;
  const out = {
    count: list.length,
    source,
    updatedAt: Number(meta.at) || (hasUser ? (statOrNull(USER_FILE) || {}).mtimeMs : (builtin ? builtin.mtimeMs : 0)) || 0,
    remoteUrl: remoteUrlOf(),
    remoteFromEnv: !!envUrl,
    remoteDefault: !envUrl,
    auto: autoOn(cfg),
    manualHold: source === 'user' && !!manualAt && Date.now() - manualAt < MANUAL_HOLD_MS,
    lastSyncAt: Number(meta.at) || 0,
    lastError: String(meta.lastError || ''),
    builtinCount: builtinList().length,
    searchLimit: SEARCH_LIMIT,
  };
  if (opts && opts.full) out.links = list;
  return out;
}

let fetching = null;

/**
 * 从远端拉一份覆盖本地。失败不动现有数据，只把错误记进 meta。
 * @returns {Promise<{ok:boolean, count?:number, at?:number, notModified?:boolean, reason?:string, error?:string}>}
 */
function refresh(cfg, opts) {
  const o = opts || {};
  if (fetching && !o.force) return fetching;

  const url = String(o.url || remoteUrlOf() || '').trim();
  if (!url) return Promise.resolve({ ok: false, reason: 'no-url', error: '链接地址为空' });
  const bad = checkUrl(url);
  if (bad) return Promise.resolve({ ok: false, reason: 'bad-url', error: bad });

  fetching = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    const meta = readMeta();
    try {
      const headers = { 'User-Agent': 'JZClientForNode-links/1.1' };
      if (meta.etag && meta.url === url) headers['If-None-Match'] = meta.etag;

      const r = await fetch(url, { headers, signal: ctrl.signal });
      if (r.status === 304) {
        writeMeta(Object.assign({}, meta, { url, at: Date.now(), lastError: '' }));
        return { ok: true, notModified: true, count: currentList().length, at: Date.now() };
      }
      if (!r.ok) throw new Error('远端返回 HTTP ' + r.status);

      const text = await r.text();
      if (Buffer.byteLength(text, 'utf8') > LIMITS.bytes) {
        throw new Error('远端内容超过 ' + Math.round(LIMITS.bytes / 1024 / 1024) + 'MB');
      }
      const list = parse(text);
      if (!list.length) throw new Error('远端内容里没有解析出任何链接');

      writeAtomic(USER_FILE, format(list));
      writeMeta({
        source: 'remote',
        url,
        at: Date.now(),
        etag: String(r.headers.get('etag') || ''),
        count: list.length,
        lastError: '',
      });
      invalidate();
      return { ok: true, count: list.length, at: Date.now() };
    } catch (e) {
      const msg = String((e && e.message) || e).slice(0, 200);
      const friendly = e && e.name === 'AbortError' ? '拉取超时（20 秒）' : msg;
      writeMeta(Object.assign({}, meta, { lastError: friendly, lastErrorAt: Date.now() }));
      return { ok: false, reason: 'fetch-failed', error: friendly };
    } finally {
      clearTimeout(timer);
      fetching = null;
    }
  })();

  return fetching;
}

// ---------- 本地覆盖（界面不再暴露，留给脚本/排障用） ----------

/**
 * 保存一份本地文本。解析不出东西就抛错，不写盘 —— 免得一次手抖把库清空
 */
function saveText(text) {
  const raw = String(text == null ? '' : text);
  if (Buffer.byteLength(raw, 'utf8') > LIMITS.bytes) {
    throw new Error('内容太大了（上限 ' + Math.round(LIMITS.bytes / 1024 / 1024) + 'MB）');
  }
  const list = parse(raw);
  if (raw.trim() && !list.length) {
    throw new Error('没有解析出任何链接。格式是每行「名称<TAB>链接」，例如：支付宝忘记密码<TAB>https://...');
  }
  writeAtomic(USER_FILE, format(list));
  const meta = readMeta();
  writeMeta({ source: 'local', url: meta.url || '', at: Date.now(), manualAt: Date.now(), count: list.length, lastError: '' });
  invalidate();
  return { count: list.length };
}

/** 丢掉本地覆盖，回到程序自带的内置表 */
function reset() {
  try { fs.unlinkSync(USER_FILE); } catch (e) {  }
  try { fs.unlinkSync(META_FILE); } catch (e) {  }
  invalidate();
  return { count: builtinList().length };
}

function currentText() {
  const raw = readText(USER_FILE);
  if (raw != null) return raw;
  return readText(BUILTIN_FILE) || '';
}

let autoTimer = null;
let autoBoot = null;

function stopAutoRefresh() {
  if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
  if (autoBoot) { clearTimeout(autoBoot); autoBoot = null; }
}

function startAutoRefresh(cfg, logger) {
  stopAutoRefresh();
  if (!autoOn(cfg)) return;
  if (!remoteUrlOf()) return;

  const tick = async () => {
    const meta = readMeta();
    const held = meta.source === 'local' && Number(meta.manualAt) &&
      Date.now() - Number(meta.manualAt) < MANUAL_HOLD_MS;
    if (held) return;
    const fresh = meta.source === 'remote' && Date.now() - Number(meta.at || 0) < REFRESH_MS;
    if (fresh) return;
    const r = await refresh(cfg, {});
    if (!logger) return;
    if (r.ok) {
      logger.info('links', `链接库已同步 ${r.count} 条` + (r.notModified ? '（远端未变）' : ''));
    } else if (r.reason !== 'no-url') {
      logger.warn('links', '链接库同步失败: ' + r.error);
    }
  };

  autoBoot = setTimeout(tick, 20000);
  if (autoBoot.unref) autoBoot.unref();
  autoTimer = setInterval(tick, 3600 * 1000);
  if (autoTimer.unref) autoTimer.unref();
}

module.exports = {
  parse, format,
  state, currentList, currentText, search,
  refresh, saveText, reset,
  remoteUrlOf, autoOn, checkUrl,
  startAutoRefresh, stopAutoRefresh,
  DEFAULT_REMOTE, SEARCH_LIMIT, SEARCH_MAX,
  _paths: { USER_FILE, META_FILE, BUILTIN_FILE },
  _limits: LIMITS,
  _refreshMs: REFRESH_MS,
};
