const { maskSensitive } = require('./mask');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  gray: '\x1b[90m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
};

const TAG_COLOR = {
  DEBUG: C.gray,
  INFO: C.cyan,
  HTTP: C.green,
  API: C.blue,
  WARN: C.yellow,
  ERROR: C.red,
};

let level = (() => {
  if (process.env.WP_DEBUG) return LEVELS.debug;
  const v = String(process.env.WP_LOG || '').toLowerCase().trim();
  return LEVELS[v] != null ? LEVELS[v] : LEVELS.silent;
})();

const useColor = (() => {
  if (process.env.WP_LOG_COLOR === '0' || process.env.NO_COLOR) return false;
  if (process.env.WP_LOG_COLOR === '1' || process.env.FORCE_COLOR) return true;
  return !!process.stdout.isTTY;
})();

function pad2(n) { return n < 10 ? '0' + n : '' + n; }

function stamp() {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

function paint(code, s) {
  return useColor && code ? code + s + C.reset : s;
}

function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '';
  if (v < 1024) return v + 'B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + 'KB';
  return (v / 1024 / 1024).toFixed(1) + 'MB';
}

function oneLine(s, max) {
  const t = String(s == null ? '' : s).replace(/\s*\n\s*/g, ' ');
  const lim = max || 400;
  return t.length > lim ? t.slice(0, lim) + '…' : t;
}

function statusColor(code) {
  const n = Number(code) || 0;
  if (n >= 500) return C.red;
  if (n >= 400) return C.yellow;
  if (n >= 300) return C.cyan;
  return C.green;
}

let promptRedraw = null;

function setPromptRedraw(hook) {
  promptRedraw = hook || null;
}

function write(line) {
  const text = maskSensitive(line);
  if (promptRedraw && promptRedraw.before) promptRedraw.before();
  process.stdout.write(text + '\n');
  if (promptRedraw && promptRedraw.after) promptRedraw.after();
}

const RING_MAX = 800;
const ring = [];
let ringSeq = 0;
const subs = new Set();

function pushEntry(sev, tag, cat, msg) {
  const e = { seq: ++ringSeq, t: Date.now(), sev, tag, cat: cat || '', text: maskSensitive(msg) };
  ring.push(e);
  if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
  if (subs.size) {
    subs.forEach((fn) => { try { fn(e); } catch (err) {  } });
  }
  return e;
}

function emit(sev, tag, cat, msg) {
  if (sev < level) return;
  const body = oneLine(msg);
  pushEntry(sev, tag, cat, body);
  const head = paint(C.dim, '[' + stamp() + ']') + ' ' + paint(TAG_COLOR[tag], tag.padEnd(5, ' '));
  const who = cat ? paint(C.dim, ' ' + String(cat).padEnd(7, ' ')) : '';
  write(head + who + ' ' + body);
}

function request(method, path, status, ms, bytes, failed) {
  if (LEVELS.info < level) return;
  const st = String(status) + (failed ? '!' : '');
  const tailPlain = ' ' + (Number(ms) || 0) + 'ms' + (fmtBytes(bytes) ? ' ' + fmtBytes(bytes) : '');
  pushEntry(LEVELS.info, 'HTTP', '', method + ' ' + path + ' → ' + st + tailPlain);
  const head = paint(C.dim, '[' + stamp() + ']') + ' ' + paint(TAG_COLOR.HTTP, 'HTTP ');
  const tail = paint(C.dim, tailPlain);
  write(head + ' ' + method + ' ' + path + ' ' + paint(C.dim, '→') + ' ' +
    paint(failed ? C.red : statusColor(status), st) + tail);
}

function api(method, host, path, code, ms) {
  if (LEVELS.info < level) return;
  const c = String(code == null ? '-' : code);
  const tailPlain = ' ' + (Number(ms) || 0) + 'ms';
  pushEntry(LEVELS.info, 'API', '', method + ' ' + host + path + ' → ' + c + tailPlain);
  const cc = c === '000001' ? C.green : C.yellow;
  const head = paint(C.dim, '[' + stamp() + ']') + ' ' + paint(TAG_COLOR.API, 'API  ');
  const tail = paint(C.dim, tailPlain);
  write(head + ' ' + method + ' ' + host + path + ' ' + paint(C.dim, '→') + ' ' + paint(cc, c) + tail);
}

module.exports = {
  LEVELS,
  C,
  paint,
  oneLine,
  get level() { return level; },

  configure(opts = {}) {
    if (opts.level && LEVELS[opts.level] != null) level = LEVELS[opts.level];
  },
  setLevel(name) {
    const v = LEVELS[String(name || '').toLowerCase()];
    if (v != null) level = v;
    return level;
  },
  isEnabled(name) {
    return (LEVELS[name] || 0) >= level;
  },
  levelName() {
    const hit = Object.keys(LEVELS).find((k) => LEVELS[k] === level);
    return hit || 'silent';
  },

  debug: (cat, msg) => emit(LEVELS.debug, 'DEBUG', cat, msg),
  info: (cat, msg) => emit(LEVELS.info, 'INFO', cat, msg),
  warn: (cat, msg) => emit(LEVELS.warn, 'WARN', cat, msg),
  error: (cat, msg) => emit(LEVELS.error, 'ERROR', cat, msg),
  request,
  api,
  setPromptRedraw,

  recent(limit, sinceSeq) {
    const n = Math.max(1, Math.min(RING_MAX, Number(limit) || 200));
    const from = Number(sinceSeq) || 0;
    const src = from > 0 ? ring.filter((e) => e.seq > from) : ring;
    return src.slice(-n);
  },
  seq: () => ringSeq,
  ringMax: RING_MAX,
  subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    subs.add(fn);
    return () => { subs.delete(fn); };
  },
  subscriberCount: () => subs.size,
  // 清空缓冲。seq 不回退, 否则前端用 since 游标会重复/漏行
  clear() {
    ring.length = 0;
    return ringSeq;
  },
};
