// 本地 Web UI: 纯 Node http 服务, 默认 0.0.0.0 监听(局域网可访问), 所有接口需访问令牌
const http = require('http');
const https = require('https');
const os = require('os');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { ApiClient, MODULES } = require('./api');
const device = require('./device');
const sso = require('./sso');
const { ImClient } = require('./im');
const videocall = require('./videocall');
const accounts = require('./accounts');
const { Store, REJECT_REASONS } = require('./store');
const tenants = require('./tenants');
const { PluginErrorLog } = require('./plugin-errors');
const { UserThemeLibrary } = require('./user-themes');
const { NotificationStore } = require('./notifications');
const { MailQueue } = require('./mail-queue');
const { BackupManager } = require('./backup');
process.on('exit', () => { try { tenants.stopAll(); } catch (e) {  } });

// 把请求整条转发给租户实例，并替他加上 Bearer 令牌（省掉第二次输令牌）
function proxyTenant(req, res, tenant) {
  const headers = Object.assign({}, req.headers, {
    host: '127.0.0.1:' + tenant.port,
    authorization: 'Bearer ' + tenant.token,
  });
  delete headers['content-length'];
  const upstream = http.request({
    host: '127.0.0.1',
    port: tenant.port,
    method: req.method,
    path: req.url,
    headers,
  }, (up) => {
    res.writeHead(up.statusCode || 502, up.headers);
    up.pipe(res);
  });
  upstream.on('error', (e) => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('分身实例暂时不可用：' + (e && e.message ? e.message : e));
  });
  req.pipe(upstream);
}
const headless = require('./headless');
const { bufferEarlyMessages } = require('./im-early-messages');
const { allowMessageSideEffects } = require('./im-message-freshness');
const { buildChatTargets, chatIdsOf, watchPeerOf, watchIdOf } = require('./chat-targets');
const { selectBattery, selectOnline } = require('./watch-status-selection');
const { chat: aiChat, listModels: aiListModels } = require('./ai');
const aiTrigger = require('./ai-trigger');
const vision = require('./vision');
const { parseMessage, describe, mediaUrl, buildText, buildEmoji, buildLocation, buildLink, buildPhoto, buildVideo, buildVoice, buildKaomoji, EMOJI_PRESET, LINK_APP_NAME } = require('./message');
const { loadImageSource, uploadImage, uploadVoice, uploadVideo, directVideo, probeDuration, splitAudio, splitVideo, cleanupSplit, downloadToTmp } = require('./upload');
const { fetchFavicon } = require('./favicon');
const linkLib = require('./link-presets');
const { startOneBot } = require('./onebot');
const { createOnebotScope } = require('./onebot-scope');
const { mergeWatchIds } = require('./watch-ids');
const bili = require('./bilibili');
const biliBot = require('./bili-bot');
const biliComment = require('./bili-comment');
const biliSearch = require('./bili-search');
const { searchPlaces, validateDangerArea } = require('./place-search');
const { renderDangerAreaSnapshot } = require('./guard-snapshot');
const { PluginManager, normalizeManifest, PLUGIN_MODE, MANAGED_HINT } = require('./plugin');
const log = require('./logger');
const SITE = require('./site.config');

const INSTANCE_HOME = process.env.WATCH_HOME
  ? path.resolve(process.env.WATCH_HOME)
  : path.join(os.homedir(), '.watch-parent-cli');
const pluginErrorLog = new PluginErrorLog(path.join(INSTANCE_HOME, 'plugin-errors.json'));
const themeLibrary = new UserThemeLibrary(path.join(INSTANCE_HOME, 'user-themes.json'));
const notificationStore = new NotificationStore(path.join(INSTANCE_HOME, 'notifications.json'));
const mailQueue = new MailQueue(path.join(INSTANCE_HOME, 'mail-queue.json'));
const backupManager = new BackupManager({
  dataDir: INSTANCE_HOME,
  backupDir: path.join(INSTANCE_HOME, 'backups'),
  log,
});

const HTML_FILE = path.join(__dirname, 'webui.html');
let htmlCache = null;
let htmlGzip = null;
let htmlEtag = '';
let htmlBuild = '';
let htmlVersion = '';

function pageHtml() {
  const st = fs.statSync(HTML_FILE);
  const version = st.size + ':' + st.mtimeMs;
  if (!htmlCache || htmlVersion !== version) {
    let raw = fs.readFileSync(HTML_FILE, 'utf8');
    htmlEtag = '"' + st.size.toString(16) + '-' + Math.floor(st.mtimeMs).toString(16) + '"';
    htmlBuild = st.size.toString(16) + '-' + Math.floor(st.mtimeMs).toString(16);
    raw = raw.split('__HTML_BUILD__').join(htmlBuild);
    htmlCache = raw;
    try {
      htmlGzip = zlib.gzipSync(Buffer.from(htmlCache, 'utf8'), { level: 6 });
    } catch (e) {
      htmlGzip = null;
      log.warn('webui', '首页 gzip 失败，退回明文发送：' + (e && e.message ? e.message : e));
    }
    htmlVersion = version;
  }
  return htmlCache;
}

function acceptsGzip(req) {
  const ae = String(req.headers['accept-encoding'] || '');
  const m = ae.match(/(?:^|,)\s*(?:gzip|\*)\s*(?:;\s*q=([\d.]+))?/i);
  if (!m) return false;
  return m[1] === undefined || parseFloat(m[1]) > 0;
}

function sendHtml(req, res) {
  const text = pageHtml();
  if (htmlEtag && req.headers['if-none-match'] === htmlEtag) {
    res.writeHead(304, { ETag: htmlEtag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' });
    return res.end();
  }
  const plain = Buffer.from(text, 'utf8');
  const gz = acceptsGzip(req) ? htmlGzip : null;
  const out = gz || plain;
  res._bytes = out.length;
  const head = {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': out.length,
    'Cache-Control': 'public, max-age=300',
    'Vary': 'Accept-Encoding',
  };
  if (gz) head['Content-Encoding'] = 'gzip';
  if (htmlEtag) head.ETag = htmlEtag;
  res.writeHead(200, head);
  res.end(out);
}

function send(res, status, type, body) {
  res._bytes = Buffer.byteLength(body || '');
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

function ok(res, data) {
  send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, data }));
}

function fail(res, e) {
  res._failed = true;
  send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e), ...(e?.parentSessionExpired ? { parentSessionExpired: true } : {}) }));
}

function readBody(req, limit) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    const max = limit || 8 * 1024 * 1024;
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { resolve({}); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch (e) { resolve({}); }
    });
  });
}

function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > (limit || 100 * 1024 * 1024)) {
        reject(new Error('文件超过 100MB'));
        try { req.destroy(); } catch (e) {  }
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function unwrap(r) {
  const j = r && r.json;
  if (!j) return { code: '000000', desc: '无响应', data: null };
  return { code: j.code, desc: j.desc, data: j.data };
}

function ensure(r) {
  const u = unwrap(r);
  if (u.code !== '000001') {
    const error = new Error(r?.parentSessionExpired ? '家长账号登录已失效，请重新登录' : `[${u.code}] ${u.desc || '请求失败'}`);
    if (r?.parentSessionExpired) error.parentSessionExpired = true;
    throw error;
  }
  return u.data;
}

async function safe(fn) {
  try { return ensure(await fn()); } catch (e) { return null; }
}

function isWatchCodeResponse(j) {
  const code = String((j && j.code) || '');
  if (['010014', '010015', '010016', '010017', '010018'].includes(code)) return true;
  const n = Number(code);
  if ([1138, 1139, 1140, 1141, 1142].includes(n)) return true;
  return /验证码|校验码/i.test((j && j.desc) || '');
}

function clock(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  return s.length === 5 ? `${s}:00` : s;
}

function parsePeriods(start, end) {
  const a = clock(start);
  const b = clock(end);
  if (!a || !b) return [];
  return [{ startTime: a, endTime: b }];
}

const EMOJI_DIR = path.join(__dirname, 'assets', 'emoji');
const emojiFileCache = new Map();

function emojiAsset(code) {
  const c = String(code || '').trim();
  if (!c || !/^[A-Za-z0-9_]+$/.test(c)) return '';
  let hit = emojiFileCache.get(c);
  if (hit === undefined) {
    hit = fs.existsSync(path.join(EMOJI_DIR, c + '.png'));
    emojiFileCache.set(c, hit);
  }
  return hit ? '/assets/emoji/' + c + '.png' : '';
}

function messageUrl(parsed) {
  if (parsed && parsed.kind === 'emoji') {
    const code = (parsed.inner && parsed.inner.code) || (parsed.body && parsed.body.code) || '';
    const local = emojiAsset(code);
    if (local) return local;
  }
  return mediaUrl(parsed);
}

const LINK_ICON_FILES = ['icon-link.png', 'icon-180.png', 'icon.png'];
const LINK_COVER_MAX = 4 * 1024 * 1024;
const LINK_ICON_MAX = 256 * 1024;
let linkIconCache;

function defaultLinkIcon() {
  if (linkIconCache !== undefined) return linkIconCache;
  for (const name of LINK_ICON_FILES) {
    try {
      linkIconCache = fs.readFileSync(path.join(__dirname, 'assets', name));
      return linkIconCache;
    } catch (e) {  }
  }
  log.warn('chat', '默认链接图标读取失败, 这条消息不带来源图标');
  linkIconCache = null;
  return linkIconCache;
}

function tooBig(limit) {
  return limit >= 1024 * 1024
    ? '图片超过 ' + Math.round(limit / 1024 / 1024) + 'MB'
    : '图片超过 ' + Math.round(limit / 1024) + 'KB';
}

async function loadLinkImage(src, limit) {
  const s = String(src || '').trim();
  if (!s) return null;
  const m = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i.exec(s);
  if (m) {
    const buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'binary');
    if (!buf.length) throw new Error('图片内容为空');
    if (buf.length > limit) throw new Error(tooBig(limit));
    return { buf, filename: 'image' + (String(m[1]).indexOf('png') >= 0 ? '.png' : '.jpg') };
  }
  const loaded = await loadImageSource(s);
  if (loaded.buf.length > limit) throw new Error(tooBig(limit));
  return loaded;
}

function matchChatKey(targets, m) {
  if (!targets || !targets.length || !m) return null;
  const did = String(m.dialogId == null ? '' : m.dialogId);

  if (did && did !== '0') {
    const groups = targets.filter((t) => t.type === 'group'
      && (t.aliasIds && t.aliasIds.length ? t.aliasIds : [String(t.dialogId)])
        .some((x) => String(x) === did));
    if (groups.length > 1) return null;
    if (groups.length === 1) return groups[0].key;
  }

  const s = targets.find((t) => t.type === 'single'
    && (String(t.receiverId) === String(m.imAccountId) || String(t.receiverId) === did));
  if (s) return s.key;
  return null;
}

const ADMIN_PAGE_HTML = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');

async function startWebUI({ cfg, port = 8787, host = '0.0.0.0', token, ticketSecret } = {}) {
  try { device.ensureIdentity(cfg); } catch (e) { log.warn('device', '补设备身份失败: ' + e.message); }

  const prevLevel = log.levelName();
  const envLevel = String(process.env.WP_LOG || '').toLowerCase().trim();
  log.configure({ level: log.LEVELS[envLevel] != null ? envLevel : (process.env.WP_DEBUG ? 'debug' : 'info') });

  const api = new ApiClient(cfg);
  let listenPort = 0;
  let stopHeadlessTimer = null;
  videocall.configure({
    api, cfg,
    hooks: {
      onAutoAnswer: async () => {
        const tok = String((cfg.webui && cfg.webui.token) || '');
        if (!tok) return { ok: false, reason: '没有访问令牌' };
        const exe = headless.findChrome();
        if (!exe) return { ok: false, reason: '没有可用的 Chromium（先在设置里准备）' };
        const url = 'http://127.0.0.1:' + (listenPort || port || 8787)
          + '/?token=' + encodeURIComponent(tok) + '&autorun=1';
        const r = await headless.start(url);
        if (r && r.ok) {
          log.info('headless', '无头页面接管本次通话（pid ' + r.pid + '）');
        } else {
          log.warn('headless', '没起来：' + ((r && r.reason) || '未知原因'));
        }
        return r || { ok: false, reason: 'unknown' };
      },
      onCallEnd: (why) => {
        clearTimeout(stopHeadlessTimer);
        stopHeadlessTimer = setTimeout(() => headless.stop('通话结束 60 秒无新通话'), 60000);
        log.info('headless', '通话结束（' + why + '），无头页面保留 60 秒备用');
      },
      statusExtra: () => ({ headless: headless.isRunning() }),
    },
  });
  let cache = { at: 0, list: [] };
  let watchStatusRevision = 0;

  //   platform（官方）—— JZ_AI_MODE=platform + 网关地址 + 实例自己的令牌，
  //   own（自带密钥）—— JZ_AI_MODE=own + 用户自己的上游地址和 key
  const AI_SOURCE = String(process.env.JZ_AI_MODE || '').trim();
  const AI_MANAGED = (AI_SOURCE === 'platform' || AI_SOURCE === 'own')
    && !!String(process.env.JZ_AI_BASE_URL || '').trim();

  // 真正发请求时用的配置。托管模式下环境变量覆盖用户配置，
  function aiRuntime() {
    if (!AI_MANAGED) return cfg.ai;
    return Object.assign({}, cfg.ai, {
      baseUrl: String(process.env.JZ_AI_BASE_URL || '').trim(),
      apiKey: String(process.env.JZ_AI_TOKEN || ''),
      model: String(process.env.JZ_AI_MODEL || '').trim() || cfg.ai.model,
    });
  }

  cfg.plugins = device.normalizePlugins(cfg.plugins);
  const pluginMgr = new PluginManager({
    cfg,
    host: {
      watches: async () => {
        const list = await watchList();
        return list.map((w) => ({
          watchId: String(w.watchId),
          name: w.name || '',
          model: w.model || '',
          number: w.number || '',
          battery: w.battery == null ? null : Number(w.battery),
          online: w.onlineStatus,
          lastSeenAt: w.lastSeenAt || null,
          lastLocation: w.lastLocation || null,
        }));
      },
      chatTargets: async () => {
        const list = await loadChatTargets();
        return list.map((t) => ({ key: t.key, type: t.type, name: t.name, sub: t.sub || '' }));
      },
      history: (key, limit) => (chatLog.get(key) || []).slice(-limit),
      location: async (watchId) => {
        const loc = ensure(await api.getWatchLocation(watchId)) || {};
        const lat = loc.latitude != null ? loc.latitude : loc.lat;
        const lng = loc.longitude != null ? loc.longitude : loc.lng;
        if (lat == null || lng == null) return null;
        return {
          latitude: Number(lat),
          longitude: Number(lng),
          address: String(loc.address || loc.poi || loc.addr || ''),
          time: Number(loc.createTime || loc.time || loc.locationTime || 0) || null,
        };
      },
      sendChat: (body) => sendChat(body),
      apiCall: async (method, args) => {
        const fn = api[method];
        if (typeof fn !== 'function') throw new Error('平台接口不存在: ' + method);
        return fn.apply(api, args || []);
      },
      saveConfig: () => { try { device.save(cfg); } catch (e) { log.warn('plugin', '配置保存失败: ' + e.message); } },
      reportPluginError: (entry) => reportPluginError(entry),
      notifySystem: (entry) => {
        const tid = String(process.env.JZ_TENANT_USER || '').trim();
        const owner = tid ? null : accounts.findByEmail(accounts.SUPER_EMAIL);
        const userId = tid || (owner ? String(owner.id) : '');
        if (!userId) return;
        notifyUser(userId, Object.assign({
          type: 'plugin',
          title: '插件通知',
          url: '/#/plugins',
          key: 'plugin:' + String((entry && entry.pluginId) || '') + ':' + String((entry && entry.type) || ''),
        }, entry));
      },
    },
  });

  const store = new Store({
    accounts,
    log,
    pluginMgr,
    publicBaseUrl: process.env.JZ_PUBLIC_BASE_URL || '',
  }).init();

  // 访问令牌(参考 NapCat): 局域网默认可访问, 但必须持令牌才能调接口

  const AUTH_COOKIE = 'wp_auth';
  const AUTH_TTL = 7 * 24 * 3600;
  const AUTH_FAIL_WINDOW = 10 * 60 * 1000;
  const AUTH_FAIL_MAX = 8;

  function newToken() {
    return 'jz_' + crypto.randomBytes(16).toString('hex');
  }

  function ensureToken() {
    const fromArg = String(token || '').trim();
    if (fromArg) return fromArg;
    const saved = cfg.webui && String(cfg.webui.token || '').trim();
    if (saved) return saved;
    const gen = newToken();
    cfg.webui = Object.assign({}, cfg.webui, { token: gen });
    try {
      device.save(cfg);
    } catch (e) {
      // 沙箱/权限问题下写不进去, 令牌会每次启动都变, 这里只告警不阻断
      log.warn('webui', '令牌保存失败(每次启动都会变): ' + e.message);
    }
    return gen;
  }

  const AUTH_TOKEN = ensureToken();
  // Cookie 里不存明文令牌, 存 sha256; 令牌本身高熵, 不可逆推
  const AUTH_HASH = crypto.createHash('sha256').update(AUTH_TOKEN).digest('hex');
  const authFails = new Map();

  function parseCookies(req) {
    const out = {};
    String(req.headers.cookie || '').split(';').forEach((p) => {
      const i = p.indexOf('=');
      if (i < 0) return;
      const k = p.slice(0, i).trim();
      if (k) out[k] = decodeURIComponent(p.slice(i + 1).trim());
    });
    return out;
  }

  function safeEqual(a, b) {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    if (x.length !== y.length) return false;
    return crypto.timingSafeEqual(x, y);
  }

  function isPanelAuthed(req) {
    const v = parseCookies(req)[AUTH_COOKIE];
    if (v && safeEqual(v, AUTH_HASH)) return true;
    // 也接受 Authorization: Bearer <token>，方便 curl / 脚本直接调 API
    const m = /^Bearer\s+(\S+)\s*$/i.exec(String(req.headers.authorization || ''));
    return !!m && safeEqual(m[1], AUTH_TOKEN);
  }

  function isAuthed(req) {
    if (isPanelAuthed(req)) return true;
    return !!sessionUser(req);
  }

  // ===== 注册用户会话（邮箱账号登录，可替代面板令牌） =====
  const USER_COOKIE = 'jz_sess';
  const userSessions = new Map();
  const USER_TTL = 7 * 24 * 3600 * 1000;

  function sessionUser(req) {
    const sid = parseCookies(req)[USER_COOKIE];
    if (!sid) return null;
    const rec = userSessions.get(sid);
    if (!rec || rec.exp < Date.now()) { userSessions.delete(sid); return null; }
    const user = accounts.findById(rec.userId);
    if (!user || user.banned) { userSessions.delete(sid); return null; }
    return user;
  }

  // 面板令牌是实例级根凭据；没有邮箱会话时，用本实例固定超管作为主人资料，
  // 让令牌登录也能看到昵称/头像，并在「我的」里管理完整个人资料。
  function panelOwner(req) {
    if (!isPanelAuthed(req)) return null;
    return accounts.findByEmail(accounts.SUPER_EMAIL);
  }
  function actingUser(req) {
    return sessionUser(req) || panelOwner(req);
  }

  function platformBaseUrl() {
    const port = Number((cfg.webui && cfg.webui.port) || process.env.PORT || 8787);
    return String(process.env.JZ_PLATFORM_URL || ('http://127.0.0.1:' + port)).replace(/\/+$/, '');
  }

  function notifyUser(userId, input) {
    const item = notificationStore.add(userId, input);
    if (!item) return null;
    if (!item.duplicate && !(input && input.silent)) {
      const settings = notificationStore.settings(userId);
      if (settings.webhookUrl) {
        deliverWebhook(settings.webhookUrl, item).catch((e) => log.warn('notify', 'Webhook 推送失败: ' + (e && e.message ? e.message : e)));
      }
      if (settings.onebotKey) {
        sendChat({ key: settings.onebotKey, kind: 'text', text: '【' + item.title + '】\n' + item.body })
          .catch((e) => log.warn('notify', 'OneBot 通知失败: ' + (e && e.message ? e.message : e)));
      }
    }
    return item;
  }

  async function deliverWebhook(url, item) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const r = await fetch(String(url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: item.type,
          title: item.title,
          body: item.body,
          url: item.url,
          at: item.at,
        }),
        signal: controller.signal,
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
    } finally {
      clearTimeout(timer);
    }
  }

  async function reportPluginError(input) {
    const entry = Object.assign({}, input || {});
    const tenantId = String(process.env.JZ_TENANT_USER || '').trim()
      || (process.env.WATCH_HOME ? path.basename(path.resolve(process.env.WATCH_HOME)) : '');
    if (!tenantId) {
      const owner = accounts.findByEmail(accounts.SUPER_EMAIL);
      entry.userId = owner ? String(owner.id) : '';
      entry.userEmail = owner ? String(owner.email) : '';
      const saved = pluginErrorLog.add(entry);
      if (saved && !saved.duplicate && entry.userId) {
        notifyUser(entry.userId, {
          type: 'plugin-error',
          key: 'plugin-error:' + saved.pluginId,
          title: '插件报错：' + (saved.pluginName || saved.pluginId),
          body: saved.message,
          url: '/#/plugins',
          silent: true,
        });
      }
      return;
    }
    entry.userId = tenantId;
    const secret = String(process.env.INSTANCE_TICKET_SECRET || process.env.INSTANCE_SECRET || '').trim();
    const base = String(process.env.JZ_PLATFORM_URL || '').trim().replace(/\/+$/, '');
    if (!secret || !base) return;
    const payload = Buffer.from(JSON.stringify({
      u: tenantId, e: Date.now() + 30000, n: crypto.randomBytes(8).toString('hex'), t: 'platform',
    })).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
    const r = await fetch(base + '/api/platform/plugin-errors', {
      method: 'POST',
      headers: { 'x-jz-ticket': payload + '.' + sig, 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
  }

  function startUserSession(res, userId) {
    const sid = crypto.randomBytes(24).toString('hex');
    userSessions.set(sid, { userId, exp: Date.now() + USER_TTL });
    // 邮箱账号登录后清掉旧的面板令牌，避免用户会话失效时又回退成主实例超管。
    res.setHeader('Set-Cookie', [
      `${USER_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(USER_TTL / 1000)}`,
      `${AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
    ]);
    return sid;
  }

  // 前台账号接口：注册 / 登录 / 设置自己的令牌
  async function handleUser(req, res, parts) {
    const action = parts[2];
    const allowRegister = String(process.env.JZ_ALLOW_REGISTER || '1') !== '0';
    const emailRe = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

    if (action === 'send-code' && req.method === 'POST') {
      if (!allowRegister) throw new Error('当前服务已关闭注册');
      const b = await readBody(req);
      const email = String(b.email || '').trim().toLowerCase();
      if (!emailRe.test(email)) throw new Error('邮箱格式不对');
      const code = accounts.issueCode(email);
      const configured = accounts.smtpConfigured();
      if (configured) {
        await accounts.sendCodeMail(email, code);
      } else {
        log.info('account', `[未配置SMTP] 验证码 ${email} -> ${code}`);
      }
      return ok(res, { sent: configured, dev: !configured });
    }

    if (action === 'register' && req.method === 'POST') {
      if (!allowRegister) throw new Error('当前服务已关闭注册');
      const b = await readBody(req);
      const email = String(b.email || '').trim().toLowerCase();
      const code = String(b.code || '').trim();
      const password = String(b.password || '');
      const qq = String(b.qq || '').trim();
      if (!emailRe.test(email)) throw new Error('邮箱格式不对');
      if (password.length < 6) throw new Error('密码至少 6 位');
      accounts.checkCode(email, code);
      const user = accounts.create({ email, password, qq });
      startUserSession(res, user.id);
      log.info('account', '新用户注册: ' + email);
      return ok(res, { user: accounts.publicUser(user) });
    }

    if (action === 'login' && req.method === 'POST') {
      const b = await readBody(req);
      const email = String(b.email || '').trim().toLowerCase();
      const user = accounts.findByEmail(email);
      if (!user) throw new Error('邮箱或密码不对');
      if (user.banned) throw new Error('这个账号已被封禁');
      if (!accounts.verifyPassword(user, String(b.password || ''))) throw new Error('邮箱或密码不对');
      accounts.update(Object.assign({}, user, { lastLoginAt: Date.now() }));
      startUserSession(res, user.id);
      return ok(res, { user: accounts.publicUser(user) });
    }

    if (action === 'login-token' && req.method === 'POST') {
      const b = await readBody(req);
      const email = String(b.email || '').trim().toLowerCase();
      const token = String(b.token || '').trim();
      const user = accounts.findByEmail(email);
      if (!user || !user.token) throw new Error('邮箱或令牌不对');
      if (user.banned) throw new Error('这个账号已被封禁');
      if (!safeEqual(token, user.token)) throw new Error('邮箱或令牌不对');
      accounts.update(Object.assign({}, user, { lastLoginAt: Date.now() }));
      startUserSession(res, user.id);
      return ok(res, { user: accounts.publicUser(user) });
    }

    if (action === 'logout' && req.method === 'POST') {
      const sid = parseCookies(req)[USER_COOKIE];
      if (sid) userSessions.delete(sid);
      // 退出当前账号时连面板令牌一起清掉：只清 jz_sess 的话，旧 wp_auth 还在，
      res.setHeader('Set-Cookie', [
        `${USER_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
        `${AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
      ]);
      return ok(res, { authed: false });
    }

    if (action === 'me' && req.method === 'GET') {
      const current = sessionUser(req);
      const user = current || panelOwner(req);
      if (!user) return sendJson(res, 401, { ok: false, error: '未登录' });
      return ok(res, { user: Object.assign(accounts.publicUser(user), { viaPanelToken: !current }) });
    }

    if (action === 'avatar' && req.method === 'GET' && parts[3]) {
      const target = accounts.findById(parts[3]);
      const file = target ? accounts.avatarFile(target) : '';
      if (!file || !fs.existsSync(file)) return send(res, 404, 'text/plain; charset=utf-8', 'Not Found');
      const buf = fs.readFileSync(file);
      const type = /\.png$/i.test(file) ? 'image/png' : 'image/jpeg';
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=86400' });
      return res.end(buf);
    }

    if (action === 'notifications') {
      const user = actingUser(req);
      if (!user) return sendJson(res, 401, { ok: false, error: '未登录' });
      if (req.method === 'GET' && !parts[3]) {
        return ok(res, notificationStore.list(user.id, 30));
      }
      if (req.method === 'POST' && parts[3] === 'read') {
        const b = await readBody(req);
        return ok(res, { changed: notificationStore.read(user.id, b.id, !!b.all) });
      }
      throw new Error('接口不存在');
    }

    if (action === 'notification-settings') {
      const user = actingUser(req);
      if (!user) return sendJson(res, 401, { ok: false, error: '未登录' });
      if (req.method === 'GET') return ok(res, notificationStore.settings(user.id));
      if (req.method === 'POST') {
        const b = await readBody(req);
        return ok(res, notificationStore.saveSettings(user.id, b));
      }
      throw new Error('接口不存在');
    }

    if (action === 'themes') {
      const user = actingUser(req);
      if (!user) return sendJson(res, 401, { ok: false, error: '未登录' });
      if (req.method === 'GET' && !parts[3]) {
        return ok(res, { themes: themeLibrary.list(user.id) });
      }
      if (req.method === 'PUT' && !parts[3]) {
        const b = await readBody(req);
        return ok(res, { theme: themeLibrary.save(user.id, b.theme) });
      }
      if (req.method === 'POST' && parts[3] === 'sync') {
        const b = await readBody(req);
        return ok(res, { themes: themeLibrary.sync(user.id, b.themes) });
      }
      if (req.method === 'DELETE' && parts[3]) {
        themeLibrary.remove(user.id, parts[3]);
        return ok(res, { removed: true });
      }
      throw new Error('接口不存在');
    }

    // 修改自己的商店昵称（2–20 字、唯一、禁止冒充管理员/官方）
    if (action === 'profile' && req.method === 'POST') {
      const user = actingUser(req);
      if (!user) return sendJson(res, 401, { ok: false, error: '未登录' });
      const b = await readBody(req);
      const updated = accounts.setNickname(user, b.nickname);
      store.authorChanged(updated);
      log.info('account', '昵称已修改: ' + user.email + ' -> ' + updated.nickname);
      return ok(res, { user: accounts.publicUser(updated) });
    }

    if (action === 'avatar' && req.method === 'POST') {
      const user = actingUser(req);
      if (!user) return sendJson(res, 401, { ok: false, error: '未登录' });
      const buf = await readRawBody(req, 2 * 1024 * 1024);
      const updated = accounts.setAvatar(user, buf);
      store.authorChanged(updated);
      return ok(res, { user: accounts.publicUser(updated) });
    }
    if (action === 'avatar' && req.method === 'DELETE') {
      const user = actingUser(req);
      if (!user) return sendJson(res, 401, { ok: false, error: '未登录' });
      const updated = accounts.clearAvatar(user);
      store.authorChanged(updated);
      return ok(res, { user: accounts.publicUser(updated) });
    }

    if (action === 'token' && req.method === 'POST') {
      const user = actingUser(req);
      if (!user) return sendJson(res, 401, { ok: false, error: '未登录' });
      const b = await readBody(req);
      const token = String(b.token || '').trim();
      if (token && token.length < 8) throw new Error('令牌至少 8 位');
      if (token && token.length > 64) throw new Error('令牌最长 64 位');
      const updated = accounts.update(Object.assign({}, user, { token }));
      return ok(res, { user: accounts.publicUser(updated) });
    }

    // 修改前台登录密码：验证当前密码；改完保留当前会话，其他设备上的会话全部失效
    if (action === 'password' && req.method === 'POST') {
      const user = actingUser(req);
      if (!user) return sendJson(res, 401, { ok: false, error: '未登录' });
      const b = await readBody(req);
      const current = String(b.currentPassword || '');
      const next = String(b.password || '');
      if (!accounts.verifyPassword(user, current)) {
        await new Promise((r) => setTimeout(r, 400));
        throw new Error('当前密码不正确');
      }
      if (next.length < 6) throw new Error('新密码至少 6 位');
      if (next.length > 128) throw new Error('新密码最长 128 位');
      if (next === current) throw new Error('新密码不能和当前密码相同');
      const { salt, hash } = accounts.hashPassword(next);
      const updated = accounts.update(Object.assign({}, user, { salt, hash }));
      const sid = parseCookies(req)[USER_COOKIE];
      for (const [key, rec] of userSessions) {
        if (rec.userId === user.id && key !== sid) userSessions.delete(key);
      }
      log.info('account', '账号密码已修改: ' + user.email);
      return ok(res, { user: accounts.publicUser(updated) });
    }

    throw new Error('接口不存在');
  }

  async function handleStore(req, res, parts, query) {
    const action = parts[2] || '';
    // 面板令牌是实例级登录；没有邮箱会话时也按实例主人身份处理商店操作。
    const user = actingUser(req);

    if (action === 'shot' && req.method === 'GET') {
      const shot = store.screenshotFile(parts[3], parts[4]);
      if (!shot) return send(res, 404, 'text/plain; charset=utf-8', 'Not Found');
      const buf = fs.readFileSync(shot.file);
      res.writeHead(200, { 'Content-Type': shot.contentType, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=86400' });
      return res.end(buf);
    }

    if (!isAuthed(req)) return sendJson(res, 401, { ok: false, unauthorized: true, error: '请先登录 WebUI' });

    if (action === 'categories' && req.method === 'GET') {
      return ok(res, { categories: store.categories(), rejectReasons: REJECT_REASONS });
    }

    if (action === 'catalog' && req.method === 'GET') {
      const catalog = await store.catalog();
      return ok(res, { catalog });
    }

    if (action === 'my' && req.method === 'GET') {
      if (!user) return sendJson(res, 401, { ok: false, error: '请用邮箱账号登录后查看投稿记录' });
      return ok(res, { submissions: store.mySubmissions(user) });
    }

    if (action === 'submissions' && req.method === 'POST') {
      if (!user) return sendJson(res, 401, { ok: false, error: '请用邮箱账号登录后投稿' });
      const metaRaw = String(req.headers['x-jz-meta'] || '');
      let meta = {};
      if (metaRaw) {
        try { meta = JSON.parse(Buffer.from(metaRaw, 'base64').toString('utf8')); } catch (e) { throw new Error('投稿信息格式不对'); }
      }
      const kind = String(query.get('type') || meta.type || '');
      if (kind !== 'plugin' && kind !== 'theme' && kind !== 'font') throw new Error('请选择插件、主题或字体');
      const limit = kind === 'plugin' ? 20 * 1024 * 1024 : kind === 'theme' ? 1024 * 1024 : 12 * 1024 * 1024;
      const buf = await readRawBody(req, limit);
      const fallbackName = kind === 'plugin' ? 'plugin.zip' : kind === 'theme' ? 'theme.json' : 'font.ttf';
      const item = store.submit(user, kind, buf, Object.assign({}, meta, {
        filename: String(query.get('filename') || meta.filename || fallbackName),
      }), (b, filename) => pluginMgr.inspect(b, filename));
      notifyUser(user.id, {
        type: 'submission',
        key: 'submission:' + item.id,
        title: '投稿已进入审核：' + String(item.name || item.itemId),
        body: '类型：' + (kind === 'plugin' ? '插件' : kind === 'theme' ? '主题' : '字体') + ' · 版本 v' + String(item.version || '1.0.0'),
        url: '/#/store?tab=my',
      });
      return ok(res, { submission: item });
    }

    if (action === 'submissions' && parts[3] && parts[4] === 'screenshots' && req.method === 'POST') {
      if (!user) return sendJson(res, 401, { ok: false, error: '请先登录' });
      const buf = await readRawBody(req, 2 * 1024 * 1024);
      const shots = store.addScreenshot(user, parts[3], buf, String(query.get('filename') || ''));
      return ok(res, { screenshots: shots });
    }

    if (action === 'install' && parts[3] && req.method === 'POST') {
      if (!user) return sendJson(res, 401, { ok: false, error: '请用邮箱账号登录后安装' });
      const result = await store.install(user, parts[3], installStorePlugin);
      log.info('store', '用户 ' + user.email + ' 安装 ' + parts[3] + ' (' + result.kind + ')');
      return ok(res, result);
    }

    if (action === 'file' && parts[3] && req.method === 'GET') {
      const sub = store.findItem(parts[3]);
      if (!sub || sub.status !== 'approved') return send(res, 404, 'text/plain; charset=utf-8', 'Not Found');
      const pkg = await store.fetchPackage(sub);
      const name = pkg.filename || (sub.kind === 'plugin' ? 'plugin.zip' : sub.kind === 'theme' ? 'theme.json' : 'font.ttf');
      res.writeHead(200, {
        'Content-Type': pkg.contentType || 'application/octet-stream',
        'Content-Length': pkg.buf.length,
        'Content-Disposition': 'attachment; filename="' + encodeURIComponent(name) + '"',
        'X-JZ-Sha256': sub.sha256,
        'Cache-Control': 'no-store',
      });
      return res.end(pkg.buf);
    }

    throw new Error('接口不存在');
  }

  async function installStorePlugin(user, buf, filename, sub) {
    if (!user) throw new Error('请先登录');
    const role = accounts.roleOf(user);
    if (role !== 'user') {
      const result = await pluginMgr.install(buf, filename, { by: 'platform' });
      return result;
    }
    const tenant = await tenants.ensure(user.id, { platformUrl: platformBaseUrl() });
    const secret = String(process.env.INSTANCE_SECRET || process.env.INSTANCE_TICKET_SECRET || TICKET_SECRET || '').trim();
    if (!secret) throw new Error('云端实例未配置 INSTANCE_SECRET，暂时不能自动安装');
    const payload = Buffer.from(JSON.stringify({
      u: String(user.id), e: Date.now() + 30000, n: crypto.randomBytes(8).toString('hex'), t: 'platform',
    })).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
    const ticket = payload + '.' + sig;
    const r = await fetch('http://127.0.0.1:' + tenant.port + '/api/platform/plugins/install?name=' + encodeURIComponent(filename), {
      method: 'POST',
      headers: { 'x-jz-ticket': ticket, 'Content-Type': 'application/octet-stream', 'Content-Length': String(buf.length) },
      body: buf,
    });
    const text = await r.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) {  }
    if (!r.ok || !json || !json.ok) throw new Error((json && json.error) || ('实例安装失败 HTTP ' + r.status));
    return json.data && json.data.result ? json.data.result : json.data;
  }

  function authCookie() {
    return `${AUTH_COOKIE}=${AUTH_HASH}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${AUTH_TTL}`;
  }

  // 托管平台（jz-cloud）不把本实例的访问令牌传进 URL，而是签一张一次性票据：
  //   ticket = base64url(JSON{u:uid, e:过期ms, n:nonce}) + "." + HMAC-SHA256(payload, 共享密钥)
  // 平台和实例共享同一个密钥（平台建实例时生成，通过环境变量注入）。
  // 这样平台侧永远拿不到 wp_auth 的原文，票据泄露也只能用一次、30 秒内。
  const TICKET_SECRET = String(ticketSecret || process.env.INSTANCE_TICKET_SECRET || '').trim();
  const ticketUsed = new Map();

  function verifyTicket(t, want) {
    if (!TICKET_SECRET || !t) return null;
    const s = String(t);
    const dot = s.lastIndexOf('.');
    if (dot <= 0 || dot === s.length - 1) return null;
    const payload = s.slice(0, dot);
    const sig = s.slice(dot + 1);
    const expect = crypto.createHmac('sha256', TICKET_SECRET).update(payload).digest('base64url');
    if (!safeEqual(sig, expect)) return null;

    let j;
    try {
      j = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch (e) {
      return null;
    }
    if (!j || typeof j.e !== 'number' || Date.now() > j.e) return null;
    const kind = j.t === 'platform' ? 'platform' : 'user';
    if (kind !== (want || 'user')) return null;
    if (j.n) {
      if (ticketUsed.has(j.n)) return null;
      ticketUsed.set(j.n, j.e);
      if (ticketUsed.size > 500) {
        const nowMs = Date.now();
        for (const [k, exp] of ticketUsed) if (exp < nowMs) ticketUsed.delete(k);
      }
    }
    return j;
  }

  // ===== 对外 API 令牌(独立于 WebUI 访问令牌, 给第三方脚本/机器人用) =====
  function newGeniusToken() {
    return 'gk_' + crypto.randomBytes(16).toString('hex');
  }

  // 启用状态下确保令牌存在(为空则生成并写回配置)。令牌只有按手表这一种
  function ensureGeniusToken() {
    let dirty = false;
    cfg.extApi = device.normalizeExtApi(cfg.extApi);
    Object.keys(cfg.extApi).forEach((wid) => {
      const e = cfg.extApi[wid];
      if (e && e.enabled && !e.token) { e.token = newGeniusToken(); dirty = true; }
    });
    if (dirty) {
      try { device.save(cfg); } catch (e) { log.warn('geniusapi', '令牌保存失败(每次启动会变): ' + e.message); }
    }
  }

  function clientIp(req) {
    return (req.socket && req.socket.remoteAddress) || '-';
  }

  function authBlocked(ip) {
    const r = authFails.get(ip);
    if (!r) return false;
    if (Date.now() - r.at > AUTH_FAIL_WINDOW) { authFails.delete(ip); return false; }
    return r.count >= AUTH_FAIL_MAX;
  }

  function noteAuthFail(ip) {
    const r = authFails.get(ip);
    if (!r || Date.now() - r.at > AUTH_FAIL_WINDOW) authFails.set(ip, { count: 1, at: Date.now() });
    else { r.count += 1; r.at = Date.now(); }
  }

  // 一键获取令牌只允许「本机浏览器直连本机服务」。
  function isLocalDirectRequest(req) {
    const ip = String((req.socket && req.socket.remoteAddress) || '');
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip)) return false;
    if (req.headers['cf-connecting-ip'] || req.headers['cf-ray']
      || req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || req.headers['forwarded']) return false;

    let hostname = String(req.headers.host || '').toLowerCase();
    if (hostname.startsWith('[')) {
      const end = hostname.indexOf(']');
      if (end < 0) return false;
      hostname = hostname.slice(1, end);
    } else {
      hostname = hostname.split(':')[0];
    }
    if (!['127.0.0.1', 'localhost', '::1'].includes(hostname)) return false;

    const site = String(req.headers['sec-fetch-site'] || '');
    if (site && site !== 'same-origin' && site !== 'none') return false;
    const origin = String(req.headers.origin || '');
    if (origin) {
      try {
        const parsed = new URL(origin);
        if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname)) return false;
      } catch (e) {
        return false;
      }
    }
    return true;
  }

  function sendJson(res, status, obj) {
    return send(res, status, 'application/json; charset=utf-8', JSON.stringify(obj));
  }

  const CAP_TTL = 10 * 60 * 1000;
  const capCache = new Map();

  async function getCaps(watchId, force) {
    const hit = capCache.get(watchId);
    if (!force && hit && Date.now() - hit.at < CAP_TTL) return hit;
    const map = {};
    let ok = false;
    try {
      const raw = ensure(await api.getModuleSwitches(watchId)) || [];
      const rows = (Array.isArray(raw) ? raw : []).filter((row) => !row || !row.watchId || String(row.watchId) === String(watchId));
      rows.forEach((row) => {
        const list = (row && Array.isArray(row.moduleSwitchs)) ? row.moduleSwitchs : [];
        list.forEach((it) => {
          if (!it || it.module == null) return;
          map[Number(it.module)] = {
            display: it.display == null ? null : Number(it.display),
            tips: it.tips || '',
            description: it.description || '',
            model: it.watchModel || '',
            version: it.watchVersion || '',
            operationType: it.operationType == null ? null : Number(it.operationType),
            operationUrl: it.operationUrl || '',
          };
        });
      });
      ok = true;
    } catch (e) {
      ok = false;
      const stale = capCache.get(watchId);
      if (stale) return { at: Date.now(), map: stale.map, ok: false, stale: true };
    }
    const out = { at: Date.now(), map, ok };
    if (ok) capCache.set(watchId, out);
    return out;
  }

  function capStatus(caps, ids) {
    const list = Array.isArray(ids) ? ids : [ids];
    const found = list.map((mid) => (caps && caps.map ? caps.map[mid] : null)).filter((x) => x && x.display != null);
    if (!found.length) return { state: 'unknown', supported: true, tips: '' };
    if (found.some((x) => Number(x.display) === 0)) return { state: 'on', supported: true, tips: '' };
    if (found.length < list.length) return { state: 'unknown', supported: true, tips: '' };
    const tips = found.map((x) => x.tips).filter(Boolean)[0] || '';
    const visible = found.some((x) => Number(x.display) === 2);
    return { state: visible ? 'useless' : 'off', supported: false, tips };
  }

  async function requireCap(watchId, ids, label) {
    const st = capStatus(await getCaps(watchId), ids);
    if (st.state === 'off') throw new Error('该手表型号不支持' + label + (st.tips ? '：' + st.tips : ''));
    if (st.state === 'useless') throw new Error('该手表型号的' + label + '不可用' + (st.tips ? '：' + st.tips : ''));
  }

  // ===== 手表头像: account.icon 是云文件 key, 用 /token/download 换签名地址 =====
  const avatarCache = new Map();
  async function getAvatarUrl(watchId, account) {
    const icon = (account && account.icon) || '';
    if (/^https?:\/\//i.test(icon)) return icon;
    const key = icon || (account && account.bindNumber ? account.bindNumber + '_1' : '');
    if (!key) return '';
    const hit = avatarCache.get(watchId);
    if (hit && hit.key === key && Date.now() - hit.at < 10 * 60 * 1000) return hit.url;
    try {
      const r = await api.getFileUrls([key], 2);
      const u = (r.json && r.json.code === '000001' && Array.isArray(r.json.data)) ? r.json.data[0] : '';
      if (u) avatarCache.set(watchId, { at: Date.now(), key, url: u });
      return u || '';
    } catch (e) {
      return '';
    }
  }

  let im = null;
  let imConnecting = null;
  let imRetry = null;
  let imReconnects = 0;
  let imLastError = '';
  let chatTargets = null;
  // 只能重启实例。60 秒过期一次，和 watchList 的缓存节奏对齐。
  let chatTargetsAt = 0;
  let chatTargetsForceUntil = 0;
  const CHAT_TARGETS_TTL = 60000;
  const chatLog = new Map();
  let onebots = new Map();            // watchId -> 实例(每块表一套端口/令牌/会话范围)
  let onebotKeys = new Map();
  let watchNames = null;

  // 绑定手表的实例必须限制会话范围，未匹配时拒绝访问而不是暴露全部会话。
  function onebotCtx(watchId, scopeKeys) {
    const keys = scopeKeys || [];
    const scoped = !!watchId;
    const scope = createOnebotScope(watchId, keys);
    return {
      selfId: () => {
        if (scoped) {
          const s = keys.find((k) => k.indexOf('s:') === 0);
          const n = s ? Number(s.slice(2)) : 0;
          if (n) return n;
        }
        return im ? im.imAccountId : (cfg.imAccountId || 0);
      },
      nickname: () => cfg.userName || 'JZClientForNode',
      online: () => !!(im && im.connected),
      targets: async () => {
        const all = (await loadChatTargets()) || [];
        return scope.filter(all);
      },
      send: (key, body) => {
        if (!scope.allows(key)) throw new Error('会话不在该手表的 OneBot 范围内');
        return sendChat(Object.assign({}, body, { key }));
      },
    };
  }

  async function ensureWatchNames(force) {
    let list = [];
    try { list = (await watchList(force)) || []; } catch (e) { list = []; }
    // 拉失败（没登录 / 平台抖）时保留手上这份，别把界面清空
    if (list.length || !watchNames) {
      watchNames = list.map((w) => ({ watchId: String(w.watchId), name: w.name || '' }));
    }
    return watchNames;
  }

  function autoKeysFor(watchId) {
    const list = chatTargets || [];
    const w = (watchNames || []).find((x) => x.watchId === String(watchId));
    const singles = list.filter((t) => t.type === 'single');
    let hit = null;
    if (w && w.name) hit = singles.find((t) => t.name === w.name) || null;
    if (!hit && singles.length === 1) hit = singles[0];
    if (!hit) return [];
    const out = [hit.key];
    const im = String(hit.receiverId);
    list.forEach((t) => {
      if (t.type === 'group' && (t.peers || []).some((a) => String(a.imAccountId) === im)) out.push(t.key);
    });
    return out;
  }

  async function refreshOnebotScope() {
    onebotKeys = new Map();
    const wids = Object.keys(cfg.onebotWatches || {});
    if (!wids.length) return;
    await ensureWatchNames(false);
    try { await loadChatTargets(); } catch (e) {  }
    wids.forEach((wid) => {
      const wc = cfg.onebotWatches[wid] || {};
      const manual = (wc.targets || []).filter(Boolean);
      onebotKeys.set(String(wid), manual.length ? manual.slice() : autoKeysFor(wid));
    });
  }

  function usedPorts(exceptWatchId) {
    const used = new Set();
    Object.keys(cfg.onebotWatches || {}).forEach((k) => {
      if (String(k) === String(exceptWatchId)) return;
      const c = cfg.onebotWatches[k];
      if (!c) return;
      if (c.http && c.http.port) used.add(Number(c.http.port));
      if (c.ws && c.ws.port) used.add(Number(c.ws.port));
    });
    return used;
  }

  function pickPorts(watchId) {
    const used = usedPorts(watchId);
    for (let base = 5700; base < 65000; base += 10) {
      if (!used.has(base) && !used.has(base + 1)) return { http: base, ws: base + 1 };
    }
    return { http: 5700, ws: 5701 };
  }

  // 这样已经接好的 AstrBot 不用改端口也不用换令牌。
  async function migrateLegacyOnebot() {
    const legacy = cfg.onebotLegacy;
    if (!legacy) return;
    if (Object.keys(cfg.onebotWatches || {}).length) { delete cfg.onebotLegacy; return; }
    let list = [];
    try { list = (await watchList(false)) || []; } catch (e) { list = []; }
    let wid = list.length ? String(list[0].watchId) : '';
    if (!wid) {
      const cached = Object.keys(cfg.watchStatus || {});
      if (cached.length) wid = String(cached[0]);
    }
    if (!wid) return;
    const wc = device.normalizeOnebotWatch(cfg.onebotWatches[wid] || {});
    wc.enabled = !!legacy.enabled;
    if (legacy.http) wc.http = Object.assign({}, wc.http, legacy.http);
    if (legacy.ws) wc.ws = Object.assign({}, wc.ws, legacy.ws);
    if (legacy.wsClient) wc.wsClient = Object.assign({}, wc.wsClient, legacy.wsClient);
    cfg.onebotWatches = cfg.onebotWatches || {};
    cfg.onebotWatches[wid] = wc;
    delete cfg.onebotLegacy;
    try { device.save(cfg); } catch (e) { log.warn('onebot', '迁移旧配置失败: ' + (e && e.message ? e.message : e)); }
    log.info('onebot', `旧的全局配置已搬到手表 ${wid}（端口和令牌保持不变）`);
  }

  async function restartOneBot() {
    for (const inst of onebots.values()) {
      try { await inst.close(); } catch (e) {  }
    }
    onebots = new Map();

    await migrateLegacyOnebot();
    await refreshOnebotScope();

    const wids = Object.keys(cfg.onebotWatches || {});
    for (const wid of wids) {
      const wc = cfg.onebotWatches[wid];
      if (!wc || !wc.enabled) continue;
      const keys = onebotKeys.get(String(wid)) || [];
      if (!keys.length) {
        log.warn('onebot', `手表 ${wid} 没匹配到会话，已禁止访问会话；请在「我的 → OneBot v11 接入」里手动指定`);
      }
      const conf = {
        enabled: true,
        heartbeat: cfg.onebot && cfg.onebot.heartbeat != null ? cfg.onebot.heartbeat : 30,
        qqCompat: !(cfg.onebot && cfg.onebot.qqCompat === false),
        http: Object.assign({}, wc.http),
        ws: Object.assign({}, wc.ws),
        wsClient: Object.assign({}, wc.wsClient),
      };
      try {
        const inst = await startOneBot({
          cfg,
          ctx: onebotCtx(String(wid), keys),
          conf,
          // 令牌自动生成后只写回这一块表的配置, 绝不碰别的表
          onSave: (saved) => {
            const cur = device.normalizeOnebotWatch(cfg.onebotWatches[wid] || {});
            cur.http = Object.assign({}, cur.http, { token: saved.http.token });
            cur.ws = Object.assign({}, cur.ws, { token: saved.ws.token });
            cfg.onebotWatches[String(wid)] = cur;
            device.save(cfg);
          },
        });
        onebots.set(String(wid), inst);
        log.info('onebot', `手表 ${wid} 的实例已启动 http:${inst.http.port} ws:${inst.ws.port}`);
      } catch (e) {
        log.error('onebot', `手表 ${wid} 启动失败: ` + (e && e.message ? e.message : e));
      }
    }
    return onebots;
  }

  function clampInt(v, min, max, def) {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    const i = Math.round(n);
    if (i < min) return min;
    if (i > max) return max;
    return i;
  }

  // 顶层只放「公共行为 + 总体运行情况」, 端口/令牌/会话范围全在 watches 里按手表分开
  function onebotState() {
    const c = cfg.onebot || {};
    let clients = 0;
    for (const inst of onebots.values()) clients += inst.clients();
    return {
      heartbeat: c.heartbeat != null ? c.heartbeat : 30,
      qqCompat: c.qqCompat !== false,
      running: onebots.size > 0,
      clients,
      selfId: im ? im.imAccountId : (cfg.imAccountId || 0),
    };
  }

  async function onebotWatchesState() {
    await ensureWatchNames(false);
    const configured = cfg.onebotWatches || {};
    // 同上：配置里配过的表必须列出来，不能因为名字列表旧了就消失
    const wids = mergeWatchIds(watchNames, configured);
    if (!wids.length) return [];
    const nameOf = (wid) => ((watchNames || []).find((x) => x.watchId === String(wid)) || {}).name || '';
    const sub = (live, saved, defPort) => {
      const s = saved || {};
      if (live) {
        return { enabled: !!live.enabled, running: !!live.running, host: live.host, port: live.port, token: live.token || '' };
      }
      return { enabled: s.enabled !== false, running: false, host: s.host, port: s.port || defPort, token: s.token || '' };
    };
    return wids.map((wid) => {
      const has = !!configured[wid];
      const wc = device.normalizeOnebotWatch(configured[wid] || {});
      const inst = onebots.get(String(wid)) || null;
      const manual = (wc.targets || []).filter(Boolean);
      const keys = onebotKeys.get(String(wid)) || (manual.length ? manual : autoKeysFor(wid));
      const rcSaved = wc.wsClient || {};
      const rcLive = inst ? inst.wsClient : null;
      return {
        watchId: wid,
        name: nameOf(wid),
        configured: has,
        enabled: !!wc.enabled,
        running: !!inst,
        clients: inst ? inst.clients() : 0,
        keys,
        auto: !manual.length,
        http: sub(inst && inst.http, wc.http, 0),
        ws: sub(inst && inst.ws, wc.ws, 0),
        wsClient: Object.assign({ enabled: false, url: '', token: '', reconnect: 5, connected: false, state: 'idle' },
          rcSaved,
          rcLive ? { enabled: rcLive.enabled, url: rcLive.url, token: rcLive.token, connected: rcLive.connected, state: rcLive.state } : null),
      };
    });
  }

  async function onebotStateAll() {
    let targets = [];
    try { targets = (await loadChatTargets()) || []; } catch (e) { targets = []; }
    return Object.assign({}, onebotState(), {
      watches: await onebotWatchesState(),
      targets: targets.map((t) => ({ key: t.key, name: t.name, type: t.type })),
    });
  }

  const BILI_SEARCH_TTL = biliBot.SEARCH_TTL;
  const BILI_MAX_RESULTS = biliBot.MAX_RESULTS;
  const BILI_BARE_TTL = 10 * 60 * 1000;
  const biliSearchCache = new Map();
  const biliChains = new Map();
  const biliQuota = new Map();
  const biliMissAt = new Map();
  const biliLastPlay = new Map();

  function biliScopeKeys(wid) {
    const c = (cfg.biliBots || {})[wid] || {};
    const manual = (c.targets || []).filter(Boolean);
    return manual.length ? manual.slice() : autoKeysFor(wid);
  }

  // 否则用户正常聊天里说「搜索 xxx」会被这个功能抢走, 而它根本没启用
  function biliAnyEnabled() {
    const bots = cfg.biliBots || {};
    return Object.keys(bots).some((w) => bots[w] && bots[w].enabled);
  }

  // 退化成「全都归它」。否则用户明明勾了开关却永远收不到反应, 比配错更难排查。
  function biliWatchOf(key) {
    const bots = cfg.biliBots || {};
    const on = Object.keys(bots).filter((w) => bots[w] && bots[w].enabled);
    for (const wid of on) {
      if (biliScopeKeys(wid).indexOf(key) >= 0) return String(wid);
    }
    if (on.length === 1 && !biliScopeKeys(on[0]).length) return String(on[0]);
    return '';
  }

  function biliScopeText(wid) {
    const keys = biliScopeKeys(wid);
    if (!keys.length) return '';
    return keys.map((k) => {
      const t = (chatTargets || []).find((x) => x.key === k);
      if (!t) return k;
      return t.type === 'group' ? '家庭群' : ('单聊 · ' + (t.name || k));
    }).join('、');
  }

  // 命令解析出来了, 但这条会话不归任何启用的表 —— 必须回一句, 不能静默。
  function biliMissReply(key) {
    const last = biliMissAt.get(key) || 0;
    if (Date.now() - last < 60000) return;
    biliMissAt.set(key, Date.now());
    if (biliMissAt.size > 500) {
      const first = biliMissAt.keys().next();
      if (!first.done) biliMissAt.delete(first.value);
    }
    let msg = biliBot.OUT_OF_SCOPE;
    const on = Object.keys(cfg.biliBots || {}).filter((w) => cfg.biliBots[w] && cfg.biliBots[w].enabled);
    if (on.length === 1) {
      const s = biliScopeText(on[0]);
      if (s) {
        msg = '这条会话没开点播。现在只在「' + s + '」里生效，'
          + '去「我的 → B 站点播」把本会话也勾上再发一次。';
      }
    }
    biliReply(key, msg).catch(() => {});
  }

  async function biliReply(key, text) {
    try { await sendChat({ key, kind: 'text', text }); }
    catch (e) { log.warn('bili', '回复失败: ' + (e && e.message ? e.message : e)); }
  }

  function biliCommentCfg() {
    return device.normalizeBiliComment(cfg.biliComment);
  }

  async function buildCommentImage(bvid) {
    const cc = biliCommentCfg();
    const data = await biliComment.fetchComments(bvid, {
      maxComments: cc.maxComments,
      sessdata: cc.sessdata,
      subLimit: 3,
    });
    const r = biliComment.renderComments(data, { maxHeight: cc.maxHeight });
    return { png: r.png, data, width: r.width, height: r.height, shown: r.shown };
  }

  async function sendBiliPng(key, png, tag) {
    const file = path.join(os.tmpdir(),
      'bili_' + (tag || 'img') + '_' + Date.now() + '_' + process.pid + '.png');
    fs.writeFileSync(file, png);
    try {
      await sendChat({ key, kind: 'image', src: file });
    } finally {
      try { fs.unlinkSync(file); } catch (e) {  }
    }
  }

  function sendCommentPng(key, cmt) {
    return sendBiliPng(key, cmt.png, 'cmt');
  }

  async function sendCommentImage(key, bvid) {
    const cmt = await buildCommentImage(bvid);
    await sendCommentPng(key, cmt);
    return cmt;
  }

  async function buildSearchImage(keyword, list) {
    const r = await biliSearch.renderSearch(list, { keyword });
    return { png: r.png, width: r.width, height: r.height, count: r.count };
  }

  async function biliHandle(wid, key, cmd) {
    const c = device.normalizeBiliWatch((cfg.biliBots || {})[wid] || {});
    if (cmd.kind === 'help') { await biliReply(key, biliBot.HELP); return; }

    if (cmd.kind === 'search') {
      if (!cmd.arg) { await biliReply(key, '用法：/搜索 视频名称\n例如：/搜索 小猪佩奇'); return; }
      await biliReply(key, '[点播] 正在搜索「' + biliBot.clip(cmd.arg, 20) + '」…');
      let list;
      try {
        list = await bili.search(cmd.arg, { limit: BILI_MAX_RESULTS });
      } catch (e) {
        log.warn('bili', `手表 ${wid} 搜索「${cmd.arg}」失败: ` + e.message);
        await biliReply(key, '[点播] 搜索失败：' + e.message);
        return;
      }
      biliSearchCache.set(wid + '|' + key, { at: Date.now(), keyword: cmd.arg, list });
      if (biliSearchCache.size > 200) {
        const first = biliSearchCache.keys().next();
        if (!first.done) biliSearchCache.delete(first.value);
      }
      log.info('bili', `手表 ${wid} 搜索「${cmd.arg}」得到 ${list.length} 条`);
      if (c.searchImage) {
        try {
          const img = await buildSearchImage(cmd.arg, list);
          await sendBiliPng(key, img.png, 'search');
          log.info('bili', `手表 ${wid} 已发出搜索结果图 ${img.width}x${img.height}（${img.count} 条）`);
          return;
        } catch (e) {
          log.warn('bili', `手表 ${wid} 搜索结果图失败，回退文字列表: `
            + (e && e.message ? e.message : e));
        }
      }
      await biliReply(key, biliBot.formatList(cmd.arg, list));
      return;
    }

    if (cmd.kind === 'comments') {
      const arg = String(cmd.arg || '').trim();
      let bvid = '';
      if (arg) {
        if (/^BV[0-9A-Za-z]{8,12}$/i.test(arg)) {
          bvid = arg;
        } else {
          const idx = Number(arg.replace(/[^0-9]/g, ''));
          const hit2 = biliSearchCache.get(wid + '|' + key);
          const it2 = (idx && hit2 && Date.now() - hit2.at <= BILI_SEARCH_TTL)
            ? hit2.list.find((x) => x.index === idx) : null;
          if (it2) bvid = it2.bvid;
        }
      } else {
        const last = biliLastPlay.get(wid + '|' + key);
        if (last && Date.now() - last.at < 2 * 3600e3) bvid = last.bvid;
      }
      if (!bvid) {
        await biliReply(key, '还没有可用的视频。先 /搜索 关键词 → /播放 序号，之后直接发 /评论 就行');
        return;
      }
      await biliReply(key, '[评论] 正在抓评论区并画长图，稍等…');
      try {
        const cmt = await sendCommentImage(key, bvid);
        log.info('bili', `手表 ${wid} 已发出评论长图 ${cmt.width}x${cmt.height}（画了 ${cmt.shown} 条）`);
      } catch (e) {
        log.warn('bili', `手表 ${wid} 评论长图失败: ` + (e && e.message ? e.message : e));
        await biliReply(key, '[评论] 生成失败：' + e.message);
      }
      return;
    }

    const n = Number(String(cmd.arg).replace(/[^0-9]/g, ''));
    if (!n) { await biliReply(key, '用法：/播放 序号（要先 /搜索 关键词）'); return; }
    const hit = biliSearchCache.get(wid + '|' + key);
    if (!hit || Date.now() - hit.at > BILI_SEARCH_TTL) {
      await biliReply(key, '搜索结果已经过期了，先 /搜索 关键词 再挑序号');
      return;
    }
    const item = hit.list.find((x) => x.index === n);
    if (!item) { await biliReply(key, '没有第 ' + n + ' 条，刚才只搜到 ' + hit.list.length + ' 条'); return; }
    if (!biliBot.takeQuota(biliQuota, wid, c.maxPerDay)) {
      await biliReply(key, '今天的点播次数用完了（每天 ' + c.maxPerDay + ' 条），明天再来吧');
      return;
    }
    const segs = item.duration > VIDEO_MAX_SEC ? Math.ceil(item.duration / (VIDEO_MAX_SEC - 2)) : 0;
    await biliReply(key, '[点播] 第 ' + n + ' 条：' + biliBot.clip(item.title, 30) + '\n'
      + (segs > 1
        ? '这个视频 ' + bili.fmtDuration(item.duration) + '，超过 ' + VIDEO_MAX_SEC + ' 秒，'
          + '会切成约 ' + segs + ' 段发过来，稍等…'
        : '正在下载，稍等一下…')
      + (c.commentImage ? '\n先把评论区画成长图发过来。' : ''));

    let cmtPromise = null;
    if (c.commentImage) {
      cmtPromise = buildCommentImage(item.bvid).catch((e) => {
        log.warn('bili', `手表 ${wid} 抓第 ${n} 条评论失败(视频照发): `
          + (e && e.message ? e.message : e));
        return null;
      });
    }

    let v;
    try {
      v = await bili.downloadVideo(item, { maxDuration: c.maxDuration, maxBytes: c.maxBytes });
    } catch (e) {
      biliBot.refundQuota(biliQuota, wid);
      log.warn('bili', `手表 ${wid} 下载第 ${n} 条失败: ` + e.message);
      await biliReply(key, '[点播] 下载失败：' + e.message);
      return;
    }

    if (cmtPromise) {
      const cmt = await cmtPromise;
      if (cmt) {
        try {
          await sendCommentPng(key, cmt);
          log.info('bili', `手表 ${wid} 已发出评论长图 ${cmt.width}x${cmt.height}（画了 ${cmt.shown} 条）`);
        } catch (e) {
          log.warn('bili', '评论长图发送失败(视频照发): ' + (e && e.message ? e.message : e));
        }
      }
    }

    try {
      await sendChat({ key, kind: 'video', src: v.file, duration: v.duration });
      log.info('bili', `手表 ${wid} 点播第 ${n} 条已发出 ${Math.round(v.size / 1024)}KB ${v.quality}`);
      biliLastPlay.set(wid + '|' + key, { bvid: item.bvid, title: item.title, at: Date.now() });
      if (biliLastPlay.size > 200) {
        const first = biliLastPlay.keys().next();
        if (!first.done) biliLastPlay.delete(first.value);
      }
    } catch (e) {
      biliBot.refundQuota(biliQuota, wid);
      await biliReply(key, '[点播] 发送失败：' + e.message);
    } finally {
      bili.cleanup(v);
    }
  }

  function runBiliCommand(wid, key, cmd) {
    const id = wid + '|' + key;
    const prev = biliChains.get(id) || Promise.resolve();
    const p = prev.then(() => biliHandle(wid, key, cmd)).catch((e) => {
      log.warn('bili', '点播命令失败: ' + (e && e.message ? e.message : e));
    });
    biliChains.set(id, p);
    p.then(() => { if (biliChains.get(id) === p) biliChains.delete(id); });
  }

  async function refreshBiliScope() {
    if (!Object.keys(cfg.biliBots || {}).length) return;
    await ensureWatchNames(false);
    try { await loadChatTargets(); } catch (e) {  }
  }

  async function biliState() {
    await refreshBiliScope();
    await ensureWatchNames(false);
    let targets = [];
    try { targets = (await loadChatTargets()) || []; } catch (e) { targets = []; }
    const conf = cfg.biliBots || {};
    // 并集：配置里有的表即使这次没从平台拉到名字，也要列出来（否则它会「消失」）
    const wids = mergeWatchIds(watchNames, conf);
    const nameOf = (wid) => ((watchNames || []).find((x) => x.watchId === String(wid)) || {}).name || '';
    return {
      watches: wids.map((wid) => {
        const c = device.normalizeBiliWatch(conf[wid] || {});
        const manual = (c.targets || []).filter(Boolean);
        return {
          watchId: wid,
          name: nameOf(wid),
          configured: !!conf[wid],
          enabled: !!c.enabled,
          keys: manual.length ? manual : autoKeysFor(wid),
          auto: !manual.length,
          maxDuration: c.maxDuration,
          maxBytes: c.maxBytes,
          maxPerDay: c.maxPerDay,
          commentImage: c.commentImage,
          searchImage: c.searchImage,
          callBot: !!c.callBot,
        };
      }),
      targets: targets.map((t) => ({ key: t.key, name: t.name, type: t.type })),
      // 评论长图的全局设置。sessdata 是敏感 Cookie, 界面上用密码框显示, 但既然本机
      // 服务已经要访问令牌了, 这里照实返回, 否则用户改不了自己填过的值
      comment: biliCommentCfg(),
    };
  }

  function cpuTimes() {
    let idle = 0;
    let total = 0;
    for (const c of os.cpus()) {
      const t = c.times || {};
      idle += t.idle || 0;
      total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
    }
    return { idle, total };
  }
  let cpuPrev = cpuTimes();
  let sysWatchTryAt = 0;

  function cpuPercent() {
    const cur = cpuTimes();
    const dt = cur.total - cpuPrev.total;
    const di = cur.idle - cpuPrev.idle;
    cpuPrev = cur;
    if (dt <= 0) return null;
    return Number(Math.max(0, Math.min(100, (1 - di / dt) * 100)).toFixed(1));
  }

  let procPrev = { usage: process.cpuUsage(), at: Date.now() };
  function procCpuPercent() {
    const now = Date.now();
    const u = process.cpuUsage();
    const dUs = (u.user - procPrev.usage.user) + (u.system - procPrev.usage.system);
    const dMs = now - procPrev.at;
    procPrev = { usage: u, at: now };
    if (dMs <= 0) return null;
    return Number((dUs / 1000 / dMs * 100).toFixed(1));
  }

  async function sysInfo() {
    const memTotal = os.totalmem();
    const memFree = os.freemem();
    const mu = process.memoryUsage();
    const cpus = os.cpus() || [];
    // 拉取失败要节流, 否则未登录/断网时每 3 秒都会打一次服务器
    let watches = cache.list;
    if ((!watches.length || Date.now() - cache.at >= 60000) && cfg.token && Date.now() - sysWatchTryAt > 30000) {
      sysWatchTryAt = Date.now();
      try { watches = await watchList(); } catch (e) {  }
    }
    return {
      now: Date.now(),
      system: {
        platform: os.platform(),
        arch: os.arch(),
        release: os.release(),
        hostname: os.hostname(),
        cpuModel: String((cpus[0] && cpus[0].model) || '').replace(/\s+/g, ' ').trim(),
        cpuCores: cpus.length,
        cpuPercent: cpuPercent(),
        loadavg: os.loadavg().map((x) => Number(x.toFixed(2))),
        memTotal,
        memUsed: memTotal - memFree,
        memPercent: memTotal ? Number((((memTotal - memFree) / memTotal) * 100).toFixed(1)) : null,
        uptime: os.uptime(),
      },
      process: {
        pid: process.pid,
        node: process.version,
        arch: process.arch,
        cpuPercent: procCpuPercent(),
        rss: mu.rss,
        heapUsed: mu.heapUsed,
        heapTotal: mu.heapTotal,
        external: mu.external,
        uptime: process.uptime(),
      },
      account: {
        userName: cfg.userName || '',
        loggedIn: !!cfg.token,
        sessionExpired: api.sessionExpired === true,
        mobileId: cfg.mobileId || '',
        imConnected: !!(im && im.connected),
        onebotRunning: onebots.size > 0,
        watchCount: watches.length,
        watches: watches.map((w) => ({
          watchId: w.watchId,
          name: w.name || w.watchId,
          model: w.model || '',
          battery: w.battery != null ? w.battery : null,
          online: w.onlineStatus,
        })),
      },
    };
  }

  const YIYAN_FALLBACK = [
    { text: '生活明朗，万物可爱。', from: '', author: '' },
    { text: '慢慢来，比较快。', from: '', author: '' },
    { text: '心之所向，素履以往。', from: '《尘曲》', author: '七堇年' },
    { text: '愿你出走半生，归来仍是少年。', from: '', author: '' },
    { text: '所有的努力都不会白费，只是回报的时间不确定。', from: '', author: '' },
    { text: '保持热爱，奔赴山海。', from: '', author: '' },
    { text: '把日子过成诗，把生活过成画。', from: '', author: '' },
    { text: '星光不问赶路人，时光不负有心人。', from: '', author: '' },
    { text: '与其感慨路难行，不如马上出发。', from: '', author: '' },
    { text: '今天的太阳很大，适合晒一晒心情。', from: '', author: '' },
    { text: '山有峰顶，海有彼岸，漫漫长途终有回转。', from: '', author: '' },
    { text: '世界很大，开心第一。', from: '', author: '' },
    { text: '不必仰望别人，自己亦是风景。', from: '', author: '' },
    { text: '岁月不居，时节如流。', from: '《论盛孝章书》', author: '孔融' },
    { text: '愿你所行皆坦途，所遇皆温柔。', from: '', author: '' },
    { text: '晴天的意义，在于让人想出门走走。', from: '', author: '' },
    { text: '认真生活的人，运气都不会太差。', from: '', author: '' },
    { text: '人生如逆旅，我亦是行人。', from: '《临江仙》', author: '苏轼' },
    { text: '日拱一卒，功不唐捐。', from: '', author: '' },
    { text: '愿有岁月可回首，且以深情共白头。', from: '', author: '' },
    { text: '不驰于空想，不骛于虚声。', from: '', author: '李大钊' },
    { text: '把喜欢的事做到极致，就是价值。', from: '', author: '' },
    { text: '心存善意，定能途遇天使。', from: '《龙猫》', author: '宫崎骏' },
    { text: '半山腰太挤了，去山顶看看吧。', from: '', author: '' },
    { text: '一蓑烟雨任平生。', from: '《定风波》', author: '苏轼' },
    { text: '热爱可抵岁月漫长。', from: '', author: '' },
    { text: '好好吃饭，好好睡觉，好好生活。', from: '', author: '' },
    { text: '愿你成为自己的太阳，无需凭借谁的光。', from: '', author: '' },
    { text: '温柔半两，从容一生。', from: '', author: '' },
    { text: '所有的不期而遇，都是蓄谋已久的欢喜。', from: '', author: '' },
  ];

  let yiyanCache = null;
  let yiyanFailAt = 0;

  function httpJson(url, opt) {
    const o = opt || {};
    return new Promise((resolve, reject) => {
      let u;
      try { u = new URL(url); } catch (e) { reject(new Error('地址不合法')); return; }
      const lib = u.protocol === 'http:' ? http : https;
      const body = o.body || null;
      const headers = {
        'User-Agent': 'JZClientForNode/1.0 (+https://github.com/laolibuhuifei/JZClient-for-node)',
        Accept: 'application/json,text/plain,*/*',
      };
      if (body) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        headers['Content-Length'] = Buffer.byteLength(body);
      }
      const req = lib.request({
        hostname: u.hostname,
        port: u.port || undefined,
        path: u.pathname + u.search,
        method: o.method || 'GET',
        headers,
      }, (res) => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (d) => {
          buf += d;
          if (buf.length > 256 * 1024) req.destroy(new Error('响应过大'));
        });
        res.on('end', () => {
          try { resolve(JSON.parse(buf)); } catch (e) { reject(new Error('返回的不是 JSON: ' + buf.slice(0, 40))); }
        });
      });
      req.on('error', reject);
      req.setTimeout(o.timeout || 6000, () => req.destroy(new Error('请求超时')));
      if (body) req.write(body);
      req.end();
    });
  }

  // 只有托管实例才有这套：平台注入 JZ_CONSOLE_URL（平台地址）、INSTANCE_SECRET
  // （实例密钥）、JZ_SUBDOMAIN（实例标识）。本地直接跑的时候这三个都没有，
  // 认证靠实例密钥做 HMAC：sign = HMAC-SHA256(secret, `${sub}\n${ts}`)。
  // 平台按 subdomain 查到实例、解出自己那份密钥再验一遍，
  // 所以外面的人知道接口地址也调不动（没有密钥）。
  const updateState = { at: 0, data: null };

  function updateCfg() {
    const base = String(process.env.JZ_CONSOLE_URL || '').trim().replace(/\/+$/, '');
    const sub = String(process.env.JZ_SUBDOMAIN || '').trim();
    const sec = String(process.env.INSTANCE_SECRET || '');
    if (!base || !sub || !sec) return null;
    return { base, sub, sec };
  }

  function updateSign(c, ts) {
    return crypto.createHmac('sha256', c.sec).update(c.sub + '\n' + String(ts)).digest('hex');
  }

  async function checkUpdate(force) {
    const c = updateCfg();
    if (!c) return { managed: false };
    if (!force && updateState.data && Date.now() - updateState.at < 10 * 60 * 1000) {
      return Object.assign({ managed: true, cached: true }, updateState.data);
    }
    const ts = Date.now();
    const url = c.base + '/api/instance/update-info?sub=' + encodeURIComponent(c.sub)
      + '&ts=' + ts + '&sign=' + updateSign(c, ts);
    try {
      const j = await httpJson(url, { timeout: 6000 });
      const d = (j && j.data && typeof j.data === 'object') ? j.data : (j || {});
      updateState.at = Date.now();
      updateState.data = d;
      if (log.isEnabled('debug')) {
        log.debug('update', `查更新 latest=${d.latest || '-'} running=${d.running || '-'}`
          + ` hasUpdate=${d.hasUpdate} force=${d.force}`);
      }
      return Object.assign({ managed: true }, d);
    } catch (e) {
      if (log.isEnabled('debug')) log.debug('update', '查更新失败：' + e.message);
      return Object.assign({ managed: true, error: e.message }, updateState.data || {});
    }
  }

  async function applyUpdate() {
    const c = updateCfg();
    if (!c) throw new Error('本地运行，没有可更新的平台');
    const ts = Date.now();
    const url = c.base + '/api/instance/apply-update?sub=' + encodeURIComponent(c.sub)
      + '&ts=' + ts + '&sign=' + updateSign(c, ts);
    const j = await httpJson(url, { method: 'POST', timeout: 8000 });
    if (!j || j.ok === false) throw new Error((j && (j.error || j.message)) || '平台拒绝了更新请求');
    return j.data || j;
  }

  async function fetchYiyan(force) {
    const now = Date.now();
    if (!force && yiyanCache && now - yiyanCache.at < 24 * 3600 * 1000) return yiyanCache;
    if (now - yiyanFailAt > 10 * 60 * 1000) {
      try {
        const j = await httpJson('https://tenapi.cn/v2/yiyan', { method: 'POST', body: 'format=json' });
        const d = j && j.data;
        if (d && d.hitokoto) {
          yiyanCache = {
            text: String(d.hitokoto),
            from: d.source || '',
            author: d.author || '',
            cat: d.catname || '',
            at: now,
            upstream: 'tenapi',
          };
          return yiyanCache;
        }
        throw new Error('返回格式不对');
      } catch (e) {
        yiyanFailAt = now;
        log.warn('yiyan', 'tenapi 不可用, 已切备用源: ' + (e && e.message ? e.message : e));
      }
    }

    try {
      const j = await httpJson('https://v1.hitokoto.cn/?encode=json&charset=utf-8');
      if (j && j.hitokoto) {
        yiyanCache = {
          text: String(j.hitokoto),
          from: j.from || '',
          author: j.from_who || '',
          cat: j.type || '',
          at: now,
          upstream: 'hitokoto',
        };
        return yiyanCache;
      }
    } catch (e) {
      log.warn('yiyan', 'hitokoto 不可用: ' + (e && e.message ? e.message : e));
    }

    const q = YIYAN_FALLBACK[Math.floor(now / 86400000) % YIYAN_FALLBACK.length];
    yiyanCache = { text: q.text, from: q.from, author: q.author, cat: '', at: now, upstream: 'local' };
    return yiyanCache;
  }

  // 数据存在 ~/.watch-parent-cli/announcements.json，后台页面 /admin 用密码登录后增删改。
  const NOTICE_FILE = path.join(os.homedir(), '.watch-parent-cli', 'announcements.json');
  let noticesCache = null;

  function loadNotices() {
    if (noticesCache) return noticesCache;
    try {
      const raw = JSON.parse(fs.readFileSync(NOTICE_FILE, 'utf8'));
      noticesCache = Array.isArray(raw) ? raw : [];
    } catch (e) {
      noticesCache = [];
    }
    return noticesCache;
  }

  function saveNotices(list) {
    fs.mkdirSync(path.dirname(NOTICE_FILE), { recursive: true });
    noticesCache = list;
    fs.writeFileSync(NOTICE_FILE, JSON.stringify(list, null, 2), 'utf8');
  }

  function sortedNotices() {
    return loadNotices()
      .slice()
      .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (Number(b.createdAt) - Number(a.createdAt)));
  }

  async function fetchNotices() {
    return { enabled: true, configured: true, notices: sortedNotices(), fetchedAt: Date.now() };
  }

  function absNoticeUrls(md, base) {
    if (!base) return md;
    return String(md == null ? '' : md).replace(/\]\((\/(?!\/)[^)\s]*)/g, (m, p) => '](' + base + p);
  }

  async function fetchNotice(id) {
    const n = loadNotices().find((x) => String(x.id) === String(id));
    if (!n) throw new Error('公告不存在或已被删除');
    return n;
  }

  let aiRunning = false;
  const aiHistory = new Map();
  const aiChains = new Map();
  const aiSkipLog = { at: 0 };

  function pushChat(key, msg) {
    const list = chatLog.get(key) || [];
    list.push(msg);
    if (list.length > 200) list.splice(0, list.length - 200);
    chatLog.set(key, list);
  }

  function resolveChatKey(m) {
    return matchChatKey(chatTargets, m);
  }

  function agreeTypeFromSource(src) {
    const map = { 0: 'remote', 1: 'recommend', 2: 'recommendAudit', 3: 'interphone', 4: 'classGroup', 7: 'blueToothAudit', 8: 'geniusNumber' };
    return map[Number(src)] || String(src);
  }

  function aiSessionOf(m, chatKey) {
    const target = (chatTargets || []).find((x) => x.key === chatKey) || null;
    const sess = aiTrigger.matchSession(cfg.ai.sessions, {
      chatKey: chatKey || '',
      dialogId: m.dialogId,
      imAccountId: m.imAccountId,
      selfId: (im && im.imAccountId) || cfg.imAccountId || '',
      peers: target ? (target.peers || []) : [],
    });
    return { sess, target };
  }

  function aiShouldTrigger(text) {
    const a = cfg.ai;
    if (a.trigger !== 'keyword') return { hit: true, keyword: null, how: 'auto' };
    return aiTrigger.matchKeyword(text, a.keywords, a.keywordsMode);
  }

  async function startAiAuto(reason) {
    const rt = aiRuntime();
    if (!rt.baseUrl) {
      log.warn('ai', `跳过自动启动（${reason}）：没有可用的接口地址`
        + (AI_MANAGED ? '，托管模式下检查 JZ_AI_BASE_URL 有没有注入' : '，请在「接口配置」里填'));
      return false;
    }
    if (!cfg.ai.sessions || !cfg.ai.sessions.length) {
      log.warn('ai', `跳过自动启动（${reason}）：没有启用任何会话`);
      return false;
    }
    await ensureIM();
    aiRunning = true;
    log.info('ai', `已自动启动（${reason}）model=${rt.model || '(默认)'} `
      + `trigger=${cfg.ai.trigger || 'auto'} keywords=${(cfg.ai.keywords || []).length} `
      + `sessions=${cfg.ai.sessions.length} vision=${cfg.ai.vision !== false ? 'on' : 'off'} managed=${AI_MANAGED}`);
    return true;
  }

  function chatKeyOfSession(sess) {
    if (!chatTargets) return null;
    const t = chatTargets.find((x) => (sess.type === 'group'
      ? x.type === 'group' && String(x.dialogId) === String(sess.dialogId)
      : x.type === 'single' && String(x.receiverId) === String(sess.receiverId)));
    return t ? t.key : null;
  }

  function receiverOfSession(sess) {
    if (sess && sess.receiverId != null && sess.receiverId !== '') return sess.receiverId;
    const k = aiTrigger.sessionKeyOf(sess);
    return k.indexOf('s:') === 0 ? k.slice(2) : '';
  }

  const IMAGE_PLACEHOLDER = '（发来一张图片，请看看是什么）';

  function queueAiReply(sess, text, imageUrl) {
    // 托管模式下 aiRuntime() 会换成平台的网关地址和实例令牌，
    const a = aiRuntime();
    const chainKey = aiTrigger.sessionKeyOf(sess) || String(sess.key || 'default');
    const prev = aiChains.get(chainKey) || Promise.resolve();
    const p = prev.then(async () => {
      try {
        const rawId = sess.type === 'group' ? sess.dialogId : receiverOfSession(sess);
        if (rawId == null || rawId === '') {
          throw new Error('会话没有可用的接收方 id（配置里缺 receiverId / dialogId）');
        }
        const to = aiTrigger.toImId(rawId);

        // 正文也没有（纯图片消息）就只能放弃 —— 但日志里要说清是哪一步没成
        let dataUrl = '';
        if (imageUrl) {
          const got = await vision.toDataUrl(imageUrl, { maxBytes: a.visionMaxBytes });
          if (got.ok) {
            dataUrl = got.dataUrl;
            log.debug('ai', `图片已读取 ${got.mime} ${got.bytes} 字节 ${got.ms}ms`);
          } else {
            log.warn('ai', `图片读取失败(${got.reason})，本条按纯文本处理: ${String(imageUrl).slice(0, 120)}`);
          }
        }
        const bodyText = String(text || '').trim();
        if (!dataUrl && !bodyText) throw new Error('图片读不出来，这条没有可回复的内容');

        const sys = [a.systemPrompt || ''];
        if (dataUrl && a.visionPrompt) sys.push(String(a.visionPrompt));
        const sysText = sys.filter(Boolean).join('\n');

        const userContent = dataUrl
          ? [{ type: 'text', text: bodyText || IMAGE_PLACEHOLDER }, { type: 'image_url', image_url: { url: dataUrl } }]
          : bodyText;

        const h = aiHistory.get(chainKey) || [];
        const msgs = [{ role: 'system', content: sysText }]
          .concat(h)
          .concat([{ role: 'user', content: userContent }]);
        const reply = await aiChat(a, msgs);

        // 历史里只留文字：base64 一张图就几 MB，攒几轮内存和 token 一起爆，
        const histUser = dataUrl
          ? (bodyText ? bodyText + ' ' : '') + '[发来一张图片]'
          : bodyText;
        const nh = h.concat([{ role: 'user', content: histUser }, { role: 'assistant', content: reply }]);
        if (nh.length > 20) nh.splice(0, nh.length - 20);
        aiHistory.set(chainKey, nh);

        const c = await ensureIM();
        const r = sess.type === 'group'
          ? await c.sendGroupText(to, c.imAccountId, reply)
          : await c.sendText(to, reply);
        log.info('ai', `回复已发送 ${chainKey} ${r && r.ok ? 'OK' : '失败'} 长度=${String(reply).length}`
          + (dataUrl ? ' 含图' : ''));
        const key = chatKeyOfSession(sess);
        if (key) pushChat(key, { self: true, text: '[AI] ' + reply + (r && r.ok ? '' : '（发送失败）'), time: Date.now() });
      } catch (e) {
        // 以前这里只在页面上塞一句「[AI 出错]」，终端日志完全看不到原因，
        const msg = e && e.message ? e.message : String(e);
        log.warn('ai', `回复失败 ${chainKey}: ` + msg);
        const key = chatKeyOfSession(sess);
        if (key) pushChat(key, { self: true, text: '[AI 出错] ' + msg, time: Date.now() });
      }
    });
    aiChains.set(chainKey, p);
  }

  function parsePushContent(b) {
    if (b.content == null) return null;
    if (typeof b.content === 'object') return b.content;
    try { return JSON.parse(b.content); } catch (e) { return null; }
  }

  function isBusinessMessage(m) {
    const b = m.body || {};
    if (!b || typeof b !== 'object') return false;
    if (b.msgNewType != null && Number(b.msgNewType) > 0) return false;
    // ⚠️ 带会话信息(dialogId / imAccountId)的一定是聊天消息。
    if (m.dialogId || m.imAccountId) return false;
    const t = Number(b.type);
    if (t === 27) {
      const c = parsePushContent(b);
      return !!(c && c.battery != null);
    }
    if (t === 88) {
      const c = parsePushContent(b);
      return !!(c && c.friendId);
    }
    if (t === 30 || t === 35 || t === 47) return true;
    if (t === 11031 || t === 39000010) {
      const c = parsePushContent(b);
      return !!(c && (c.latitude != null || c.longitude != null));
    }
    if (m.contentType >= 1000) return true;
    if (t >= 1000 && typeof b.content === 'string') return true;
    return false;
  }

  function handleBusinessPush(m) {
    const b = m.body || {};
    const type = Number(b.type);
    const wid = b.watchId || m.watchId || '';
    if (!wid) return;
    const o = parsePushContent(b);
    const now = Date.now();

    if (type === 27 && o && o.battery != null) {
      setWatchStatus(wid, { lastSeenAt: now, battery: Number(o.battery), batteryAt: now });
      return;
    }
    if ((type === 11031 || type === 39000010) && o && (o.latitude != null || o.longitude != null)) {
      setWatchStatus(wid, {
        lastSeenAt: now,
        lastLat: o.latitude,
        lastLng: o.longitude,
        lastAddress: o.poiNew || o.descNew || '',
        lastLocAt: o.createTime || o.locationPushTime || now,
      });
      return;
    }
    if (type === 30 || type === 35 || type === 47) {
      setWatchStatus(wid, { lastSeenAt: now, needRefresh: true });
      return;
    }
    setWatchStatus(wid, { lastSeenAt: now });
  }

  function setWatchStatus(wid, patch) {
    cfg.watchStatus = cfg.watchStatus || {};
    cfg.watchStatus[wid] = Object.assign({}, cfg.watchStatus[wid] || {}, patch);
    watchStatusRevision++;
    cache.at = 0;
    device.save(cfg);
  }

  const lastDropWarn = { at: 0, n: 0 };
  const lastRefreshTry = { at: 0 };

  function onImMessage(m, suppressAuto) {
    const b = m.body || {};
    if (videocall.handleFrame(m)) return;
    const type = Number(b.type);
    const biz = isBusinessMessage(m);
    if (log.isEnabled('debug')) {
      try {
        log.debug('im', 'recv ' + JSON.stringify({
          source: m.source, msgType: m.msgType, contentType: m.contentType,
          bodyType: b.type, msgNewType: b.msgNewType, textMsgType: b.textMsgType,
          dialogId: m.dialogId, imAccountId: m.imAccountId, createTime: m.createTime,
          msgId: m.msgId, biz,
          // 判成业务推送时把原文一起打出来, 否则「消息被丢掉」这件事在日志里完全看不出来
          body: biz ? String(JSON.stringify(b)).slice(0, 400) : undefined,
        }));
      } catch (e) {  }
    }

    if (!suppressAuto && type === 88 && b.content) {
      const wid = b.watchId || '';
      if ((cfg.autoAgreeWatchIds || []).includes(wid)) {
        try {
          const p = parsePushContent(b);
          if (p && p.friendId) {
            api.agreeFriendApply(wid, p.friendId, agreeTypeFromSource(p.source), p.verification).catch(() => {});
          }
        } catch (e) {  }
      }
    }

    if (biz) {
      // 历史业务帧不得把旧电量或位置写成刚收到的新状态。
      if (!suppressAuto) handleBusinessPush(m);
      return;
    }

    const selfImId = im && im.imAccountId != null ? String(im.imAccountId) : '';
    const msgImId = m.imAccountId != null ? String(m.imAccountId) : '';
    if (selfImId && msgImId && selfImId === msgImId) return;
    const parsed = parseMessage(m.msgType, m.raw);
    const text = describe(parsed);
    if (log.isEnabled('debug') && (parsed.kind === 'emoji' || parsed.kind === 'kaomoji')) {
      try { log.debug('im', 'emoji ' + JSON.stringify(parsed.inner || parsed.body).slice(0, 300)); } catch (e) {  }
    }

    // 统一取「可读正文」：聊天面板能显示出来的文字，命令解析和 AI 都必须拿得到。
    const bodyText = aiTrigger.aiTextOf(parsed, text);

    const isImg = aiTrigger.isImageKind(parsed.kind);
    const imgUrl = isImg ? mediaUrl(parsed) : '';

    const key = (text || bodyText) ? resolveChatKey(m) : null;
    // 没开点播就完全不解析命令 —— 这个功能没配置时必须彻底静默
    const biliOn = biliAnyEnabled();
    let biliCmd = (biliOn && key && bodyText) ? biliBot.parseCommand(bodyText) : null;
    let biliWid = biliCmd ? biliWatchOf(key) : '';
    // /播放 太别扭。只在单聊生效(群里说个数字太容易误触), 10 分钟内有效。
    if (biliOn && !biliCmd && key && /^s:/.test(key) && bodyText) {
      const bare = String(bodyText).trim();
      if (/^\d{1,2}$/.test(bare)) {
        const wid = biliWatchOf(key);
        const hit = wid ? biliSearchCache.get(wid + '|' + key) : null;
        if (hit && Date.now() - hit.at < BILI_BARE_TTL) {
          biliCmd = { kind: 'play', arg: bare };
          biliWid = wid;
        }
      }
    }

    // 这段以前是「静默失败」重灾区：条件不满足就什么都不打印，用户只能干瞪眼，
    if (!suppressAuto && aiRunning && !biliCmd) {
      const aiText = bodyText;
      const aiKey = key || resolveChatKey(m);
      const wantImg = !!(isImg && imgUrl && cfg.ai.vision !== false);
      if (!aiText && !wantImg) {
        if (log.isEnabled('debug')) {
          log.debug('ai', `跳过：这条消息没有可回复的正文 kind=${parsed.kind}`
            + (isImg ? `（识图${cfg.ai.vision === false ? '已关闭' : (imgUrl ? '没有图片地址' : '有图但地址为空')}）` : ''));
        }
      } else {
        const found = aiSessionOf(m, aiKey);
        if (!found.sess) {
          const enabled = (cfg.ai.sessions || []).map((s) => aiTrigger.sessionKeyOf(s)).filter(Boolean);
          const detail = `key=${aiKey || '(未解析)'} enabled=${enabled.length ? JSON.stringify(enabled) : '(空)'}`;
          if (log.isEnabled('debug')) log.debug('ai', `跳过：会话没启用 ${detail}`);
          else if (Date.now() - aiSkipLog.at > 60000) {
            aiSkipLog.at = Date.now();
            log.info('ai', `跳过：这条会话没在「启用 AI 的会话」里 ${detail}（同类提示每分钟最多一条）`);
          }
        } else {
          const trig = aiText
            ? aiShouldTrigger(aiText)
            : (cfg.ai.trigger === 'keyword'
              ? { hit: false, keyword: null, how: '' }
              : { hit: true, keyword: null, how: 'image' });
          if (!trig.hit) {
            if (log.isEnabled('debug')) {
              log.debug('ai', `跳过：关键词未命中 mode=${cfg.ai.keywordsMode || 'auto'} `
                + `keywords=${JSON.stringify((cfg.ai.keywords || []).slice(0, 10))} `
                + `text=${JSON.stringify(aiText.slice(0, 40))}`
                + (wantImg ? '（纯图片消息，关键词模式下不触发）' : ''));
            }
          } else {
            log.info('ai', `触发 → ${found.sess.type === 'group' ? '群' : '单聊'} `
              + `${aiTrigger.sessionKeyOf(found.sess)} `
              + `(${trig.how}${trig.keyword ? ':' + trig.keyword : ''}) `
              + (wantImg ? `图片=yes ` : '')
              + `文本=${JSON.stringify(aiText.slice(0, 30))}`);
            queueAiReply(found.sess, aiText, wantImg ? imgUrl : '');
          }
        }
      }
    }

    if (!text) return;
    if (!key) {
      // 会话列表还是旧的」（原版靠 IM 推送更新，我们只能 HTTP 拉，会有延迟）。
      if (Date.now() - lastRefreshTry.at > 30e3) {
        lastRefreshTry.at = Date.now();
        loadChatTargets(true).catch(() => {});
      }
      const now = Date.now();
      if (now - lastDropWarn.at > 60000) {
        lastDropWarn.at = now;
        lastDropWarn.n++;
        const groups = (chatTargets || [])
          .filter((t) => t.type === 'group')
          .map((t) => (t.aliasIds && t.aliasIds.length ? t.aliasIds : [t.dialogId]));
        const singles = (chatTargets || [])
          .filter((t) => t.type === 'single')
          .map((t) => t.receiverId);
        log.warn('im', `收到手表消息但找不到对应会话(已丢弃 ${lastDropWarn.n} 条): `
          + JSON.stringify({
            dialogId: m.dialogId,
            imAccountId: m.imAccountId,
            msgType: m.msgType,
            targets: (chatTargets || []).length,
            knownGroups: groups,
            knownSingles: singles,
          }));
      }
      return;
    }
    lastDropWarn.n = 0;
    pushChat(key, { self: false, text, kind: parsed.kind, url: messageUrl(parsed), time: m.createTime || Date.now() });
    if (suppressAuto) {
      log.debug('im', '握手期间的历史或时间未知消息已归档，不执行自动回复或命令');
      return;
    }

    if (cfg.plugins.enabled !== false && pluginMgr.plugins.size) {
      const tg = (chatTargets || []).find((x) => x.key === key) || {};
      pluginMgr.dispatchMessage({
        key,
        type: tg.type || 'single',
        name: tg.name || '',
        text,
        kind: parsed.kind,
        sender: String(m.imAccountId || ''),
        time: m.createTime || Date.now(),
      }).catch(() => {});
    }

    if (biliCmd && biliWid) { runBiliCommand(biliWid, key, biliCmd); return; }
    // 命令认出来了, 但没有一块启用的表认领这条会话 —— 必须回一句。
    if (biliCmd && biliOn) { biliMissReply(key); return; }

    if (onebots.size) {
      const target = (chatTargets || []).find((x) => x.key === key);
      if (target) {
        const peer = (target.peers || []).find((a) => String(a.imAccountId) === String(m.imAccountId));
        const payload = {
          type: target.type,
          userId: m.imAccountId,
          groupId: target.dialogId,
          senderName: (peer && peer.name) || target.name || '',
          parsed,
          text,
          time: m.createTime || Date.now(),
        };
        onebots.forEach((inst, wid) => {
          const keys = onebotKeys.get(String(wid)) || [];
          // 范围为空或不包含该会话时均不投递，避免跨手表泄露。
          if (!createOnebotScope(wid, keys).allows(key)) return;
          try { inst.pushMessage(payload); } catch (e) {
            log.warn('onebot', `手表 ${wid} 事件推送失败: ` + (e && e.message ? e.message : e));
          }
        });
      }
    }

    if (im && m.syncKey > im.syncKey) {
      im.syncKey = m.syncKey;
      cfg.imSyncKey = m.syncKey;
      device.save(cfg);
    }
  }

  async function ensureIM() {
    if (im && im.connected && (!im.alive || im.alive())) return im;
    if (im) {
      log.warn('im', '现有连接已失效，丢弃后重连');
      try { im.close(); } catch (e) {  }
      im = null;
    }
    if (imConnecting) return imConnecting;
    imConnecting = (async () => {
      // 会话列表是归档和匹配的前提；拿不到时先不建立会确认消息的连接。
      if (!chatTargets) {
        try { await loadChatTargets(); }
        catch (e) {
          log.warn('im', '会话列表未就绪，暂不连接 IM，稍后重试: ' + (e && e.message ? e.message : e));
          throw e;
        }
      }
      if (!chatTargets || !chatTargets.length) {
        throw new Error('会话列表为空，暂不连接 IM');
      }
      const prevImId = cfg.imAccountId;
      const c = new ImClient(cfg);
      const early = bufferEarlyMessages(c, (m) => {
        const suppressAuto = !allowMessageSideEffects(m, Date.now());
        onImMessage(m, suppressAuto);
      }, {
        onError: (e) => log.warn('im', '处理接收消息失败: ' + (e && e.message ? e.message : e)),
        onOverflow: () => log.warn('im', '握手期间消息缓冲已满，消息可能丢失'),
      });
      c.on('error', (e) => {
        imLastError = (e && e.message) ? e.message : String(e);
        log.debug('im', '连接错误: ' + imLastError);
      });
      c.on('close', () => {
        if (im !== c) return;
        im = null;
        imReconnects++;
        imLastError = '连接已断开';
        log.warn('im', '连接已断开，5 秒后重连');
        if (!imRetry) {
          imRetry = setTimeout(() => {
            imRetry = null;
            ensureIM().catch((e) => log.warn('im', '重连失败: ' + (e && e.message ? e.message : e)));
          }, 5000);
          if (imRetry.unref) imRetry.unref();
        }
      });
      try {
        await c.connect();
        if (!c.connected || (c.alive && !c.alive())) throw new Error('握手完成后连接已断开');
        cfg.imAccountId = c.imAccountId;
        device.save(cfg);
      if (onebots.size && String(prevImId || '') !== String(c.imAccountId || '')) {
        log.info('onebot', `账号标识变化(${prevImId || 0} → ${c.imAccountId})，重连反向 WS`);
        restartOneBot();
      }
        im = c;
        early.activate();
        await c.sync().catch(() => {});
        return c;
      } catch (e) {
        if (im === c) im = null;
        const dropped = early.dispose();
        if (dropped) log.warn('im', `连接初始化失败，握手缓冲中有 ${dropped} 条消息未处理`);
        try { c.close(); } catch (_) {  }
        throw e;
      }
    })();
    try { return await imConnecting; } finally { imConnecting = null; }
  }

  function imStatus() {
    const last = im && im.lastRecvAt ? im.lastRecvAt : 0;
    return {
      connected: !!(im && im.connected),
      alive: !!(im && im.connected && (!im.alive || im.alive())),
      imAccountId: (im && im.imAccountId) || cfg.imAccountId || 0,
      syncKey: (im && im.syncKey) || cfg.imSyncKey || 0,
      frames: (im && im.frames) || 0,
      lastRecvAt: last,
      lastRecvAgo: last ? Math.round((Date.now() - last) / 1000) : null,
      reconnects: imReconnects,
      lastError: imLastError,
    };
  }

  let imTimer = null;
  let imLastState = '';
  function startImBackground() {
    if (imTimer) return;
    const logState = (s) => {
      if (s === imLastState) return;
      imLastState = s;
      if (/失败/.test(s)) log.warn('im', s); else log.info('im', s);
    };
    const tick = () => {
      if (!cfg.token) return;
      ensureIM()
        .then((c) => logState('后台监听在线 imAccountId=' + c.imAccountId))
        .catch((e) => logState('后台监听连接失败: ' + (e && e.message ? e.message : e)));
    };
    tick();
    imTimer = setInterval(tick, 60000);
    if (imTimer.unref) imTimer.unref();
  }

  // 绑表/解绑/切账号后立刻让会话列表过期。
  function invalidateChatTargets() {
    chatTargets = null;
    chatTargetsAt = 0;
    chatTargetsForceUntil = Date.now() + 30e3;
  }

  async function loadChatTargets(force) {
    const bypass = force || Date.now() < chatTargetsForceUntil;
    if (chatTargets && !bypass && Date.now() - chatTargetsAt < CHAT_TARGETS_TTL) return chatTargets;
    const data = ensure(await api.getDialogAccounts());
    const built = buildChatTargets(data.familyDialogs || []);
    if (built.length) {
      chatTargets = built;
      chatTargetsAt = Date.now();
      return built;
    }
    // 这次没拉到（实例刚启动 token 还没好、平台抖动、服务端返回空）：
    // 手上有旧的就先给旧的，否则用户会看到「一个会话都没有」，比看到旧列表更吓人。
    // 真解绑光了的情况不会走这里 —— invalidateChatTargets() 已经把 chatTargets 置空。
    return chatTargets || built;
  }

  const VOICE_MAX_SEC = 58;
  const VOICE_MAX_SEG = 20;

  async function sendVoiceParts(c, t, file) {
    let dl = '';
    let split = null;
    let sent = 0;
    let src = String(file || '');
    const sendOne = async (p, i, total) => {
      const v = await uploadVoice(cfg, { src: p });
      const voice = buildVoice(v);
      const r = t.type === 'single'
        ? await c.sendSingleVoice(t.receiverId, voice)
        : await c.sendGroupVoice(t.dialogId, c.imAccountId, voice);
      if (!r.ok) throw new Error(r.desc || r.code || '发送失败');
      sent++;
      const label = total > 1
        ? '[语音 ' + (i + 1) + '/' + total + '] ' + v.duration + '秒'
        : '[语音 ' + v.duration + '秒]';
      pushChat(t.key, { self: true, text: label, kind: 'voice', url: v.downloadUrl, time: Date.now() });
      return v;
    };
    try {
      if (/^https?:\/\//i.test(src)) { dl = await downloadToTmp(src, 'voice'); src = dl; }
      const dur = probeDuration(src);
      if (!dur || dur <= VOICE_MAX_SEC) { await sendOne(src, 0, 1); return 1; }
      split = splitAudio(src, VOICE_MAX_SEC);
      if (!split.files.length) throw new Error('音频切分失败(需要 ffmpeg)');
      if (split.files.length > VOICE_MAX_SEG) {
        throw new Error(`语音 ${Math.round(dur)} 秒, 切分后 ${split.files.length} 段超过上限 ${VOICE_MAX_SEG} 段`);
      }
      log.info('webui', `语音 ${Math.round(dur)} 秒超过 ${VOICE_MAX_SEC} 秒上限, 切成 ${split.files.length} 段发送`);
      for (let i = 0; i < split.files.length; i++) {
        if (i) await new Promise((r) => setTimeout(r, 350));
        await sendOne(split.files[i], i, split.files.length);
      }
      return split.files.length;
    } catch (e) {
      e.sent = sent;
      throw e;
    } finally {
      if (split) cleanupSplit(split);
      if (dl) { try { fs.unlinkSync(dl); } catch (e) {} }
    }
  }

  const VIDEO_MAX_SEC = 30;
  const VIDEO_MAX_SEG = 30;

  async function sendVideoParts(c, t, file, duration) {
    let dl = '';
    let split = null;
    let sent = 0;
    let src = String(file || '');
    const group = t.type === 'group';
    const dialogId = group ? t.dialogId : t.receiverId;
    const sendOne = async (p, i, total) => {
      const v = await uploadVideo(cfg, { src: p, group, dialogId, myImAccountId: c.imAccountId, ...(total === 1 ? { duration: Number(duration) || 0 } : {}) });
      const obj = buildVideo(v);
      const r = group
        ? await c.sendGroupPayload(t.dialogId, c.imAccountId, obj, 1)
        : await c.sendSinglePayload(t.receiverId, obj, 1);
      if (!r.ok) throw new Error(r.desc || r.code || '发送失败');
      sent++;
      const sec = Math.round(v.videoLength || 0);
      const label = total > 1
        ? '[视频 ' + (i + 1) + '/' + total + '] ' + sec + '秒'
        : '[视频' + (sec ? ' ' + sec + '秒' : '') + ']';
      pushChat(t.key, { self: true, text: label, kind: 'video', url: (v.source && v.source.downloadUrl) || '', time: Date.now() });
      return v;
    };
    try {
      if (/^https?:\/\//i.test(src)) { dl = await downloadToTmp(src, 'video'); src = dl; }
      const dur = Number(duration) || probeDuration(src);
      if (!dur || dur <= VIDEO_MAX_SEC) { await sendOne(src, 0, 1); return 1; }
      split = await splitVideo(src, VIDEO_MAX_SEC);
      if (!split.files.length) throw new Error('视频切分失败（需要 ffmpeg）');
      if (split.files.length > VIDEO_MAX_SEG) {
        throw new Error(`视频 ${Math.round(dur)} 秒，切分后 ${split.files.length} 段超过上限 ${VIDEO_MAX_SEG} 段`);
      }
      log.info('webui', `视频 ${Math.round(dur)} 秒超过 ${VIDEO_MAX_SEC} 秒上限, 切成 ${split.files.length} 段`
        + (split.reencoded ? '(重编码切分)' : '(直接切流)'));
      for (let i = 0; i < split.files.length; i++) {
        if (i) await new Promise((r) => setTimeout(r, 500));
        await sendOne(split.files[i], i, split.files.length);
      }
      return split.files.length;
    } catch (e) {
      e.sent = sent;
      throw e;
    } finally {
      if (split) cleanupSplit(split);
      if (dl) { try { fs.unlinkSync(dl); } catch (e) {} }
    }
  }

  async function sendVideoBuffer(c, t, buf, filename = 'video.mp4') {
    if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('视频文件为空');
    if (buf.length > 100 * 1024 * 1024) throw new Error('视频超过 100MB');
    const extension = /^\.(?:mp4|mov|webm|mkv|avi|m4v)$/i.test(path.extname(filename)) ? path.extname(filename) : '.mp4';
    const tmp = path.join(os.tmpdir(), 'watch_vid_' + crypto.randomBytes(6).toString('hex') + extension);
    fs.writeFileSync(tmp, buf);
    try { return await sendVideoParts(c, t, tmp); }
    finally { try { fs.unlinkSync(tmp); } catch (e) {  } }
  }

  async function sendChat(body) {
    const key = String(body.key || '');
    const targets = await loadChatTargets();
    const t = targets.find((x) => x.key === key);
    if (!t) throw new Error('会话不存在');
    const c = await ensureIM();
    const kind = body.kind || 'text';
    let obj;
    let label;
    let url = '';
    let msgType = 1;

    if (kind === 'text') {
      const text = String(body.text || '').trim();
      if (!text) throw new Error('内容不能为空');
      obj = buildText(text);
      label = text;
    } else if (kind === 'emoji') {
      const preset = EMOJI_PRESET.emojis[Number(body.index) - 1];
      if (!preset) throw new Error('表情不存在');
      obj = buildEmoji(preset);
      label = '[表情] ' + preset.desc;
      url = emojiAsset(preset.code);
    } else if (kind === 'location') {
      const lat = Number(body.latitude);
      const lng = Number(body.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new Error('经纬度不正确');
      obj = buildLocation(lat, lng, String(body.poi || ''));
      label = '[位置] ' + (body.poi || (lat + ',' + lng));
    } else if (kind === 'link') {
      const url2 = String(body.url || '').trim();
      if (!/^https?:\/\//i.test(url2)) throw new Error('链接格式不正确');
      const biz = Number(body.businessType || 0);
      const title = String(body.desc || '').trim() || url2;
      const appName = String(body.appName || '').trim() || LINK_APP_NAME;

      let source = null;
      try {
        let cover = await loadLinkImage(body.cover, LINK_COVER_MAX);
        if (!cover) cover = await fetchFavicon(url2);
        if (cover && cover.buf) {
          const img = await uploadImage(cfg, {
            buf: cover.buf,
            filename: cover.filename,
            group: t.type === 'group',
            dialogId: t.type === 'group' ? t.dialogId : t.receiverId,
            myImAccountId: c.imAccountId,
          });
          source = img.source;
        }
      } catch (e) {
        log.warn('chat', '链接封面处理失败(消息照发): ' + e.message);
      }

      let iconBuf = null;
      try {
        const picked = await loadLinkImage(body.icon, LINK_ICON_MAX);
        iconBuf = picked ? picked.buf : defaultLinkIcon();
      } catch (e) {
        log.warn('chat', '链接图标处理失败(改用默认图标): ' + e.message);
        iconBuf = defaultLinkIcon();
      }

      obj = buildLink({
        url: url2,
        desc: title,
        appName,
        businessType: biz,
        source,
        icon: iconBuf,
      });
      label = '[链接] ' + title;
      url = url2;
    } else if (kind === 'kaomoji') {
      const content = String(body.text || '').trim();
      if (!content) throw new Error('颜文字内容不能为空');
      obj = buildKaomoji(content);
      label = content;
    } else if (kind === 'image') {
      const src = String(body.src || '').trim();
      if (!src) throw new Error('图片地址不能为空');
      const loaded = await loadImageSource(src);
      const img = await uploadImage(cfg, {
        buf: loaded.buf,
        filename: loaded.filename,
        group: t.type === 'group',
        dialogId: t.type === 'group' ? t.dialogId : t.receiverId,
        myImAccountId: c.imAccountId,
      });
      obj = buildPhoto(img);
      label = '[图片]';
      url = (img.source && img.source.downloadUrl) || '';
    } else if (kind === 'voice') {
      const src = String(body.src || '').trim();
      if (!src) throw new Error('音频地址不能为空');
      try {
        const parts = await sendVoiceParts(c, t, src);
        return { url: '', parts };
      } catch (e) {
        // 已经发出去几条就不能再补发整条, 否则重复
        if (!/^https?:\/\//i.test(src) || e.sent) throw e;
        // 下载不下来只能直接引用外链。但 audioType 不能瞎填 1(Opus)：
        const isAmrLink = /\.amr(\?|#|$)/i.test(src);
        const isOpusLink = /\.(opus|ogg)(\?|#|$)/i.test(src);
        if (!isAmrLink && !isOpusLink) {
          throw new Error('音频下载失败，且外链不是 .amr/.opus，手表放不了：' + String(e.message || e).slice(0, 120));
        }
        const v = {
          key: '',
          downloadUrl: src,
          duration: Number(body.duration) || 0,
          audioType: isAmrLink ? 0 : 1,
          deadline: 0,
        };
        log.warn('chat', `音频下载失败，按外链直发（${isAmrLink ? 'AMR' : 'Opus'}）：${String(src).slice(0, 100)}`);
        obj = buildVoice(v);
        msgType = 2;
        label = '[语音 ' + v.duration + '秒]';
        url = v.downloadUrl;
      }
    } else if (kind === 'video') {
      if (body.buf !== undefined) {
        const parts = await sendVideoBuffer(c, t, body.buf, String(body.filename || 'video.mp4'));
        return { url: '', parts };
      }
      const src = String(body.src || '').trim();
      if (!src) throw new Error('视频地址不能为空');
      const dur = Number(body.duration) || 0;
      if (/^https?:\/\//i.test(src) && (!dur || dur <= VIDEO_MAX_SEC) && !body.forceUpload) {
        const v = directVideo(src, dur);
        obj = buildVideo(v);
        label = '[视频]';
        url = (v.source && v.source.downloadUrl) || '';
      } else {
        const parts = await sendVideoParts(c, t, src, dur);
        return { url: '', parts };
      }
    } else {
      throw new Error('不支持的消息类型');
    }

    const r = t.type === 'single'
      ? await c.sendSinglePayload(t.receiverId, obj, msgType)
      : await c.sendGroupPayload(t.dialogId, c.imAccountId, obj, msgType);
    if (!r.ok) throw new Error(r.desc || r.code || '发送失败');
    pushChat(key, { self: true, text: label, kind: kind === 'image' ? 'photo' : kind, url, time: Date.now() });
    return { url };
  }

  async function watchList(force) {
    if (!force && Date.now() - cache.at < 60000) return cache.list;
    const revision = watchStatusRevision;
    const data = ensure(await api.getMobileInit());
    const raw = data.mobileWatchs || [];
    const list = [];
    for (const w of raw) {
      const d = (await safe(() => api.getWatchAccount(w.watchId))) || {};
      const st = (cfg.watchStatus && cfg.watchStatus[w.watchId]) || {};
      list.push({
        watchId: w.watchId,
        relationId: w.id,
        salutation: w.salutation || '',
        name: d.name || '',
        model: d.model || '',
        number: d.number || '',
        ...selectBattery({ apiValue: d.battery, pushValue: st.battery, pushAt: st.batteryAt, pushTimeKind: 'received' }),
        onlineStatus: selectOnline(d.online, d.watchOnline),
        firmware: d.firmware || '',
        imei: d.imei || '',
        online: d.online,
        watchOnline: d.watchOnline,
        lossSwitch: d.lossSwitch != null ? Number(d.lossSwitch) : 0,
        lastSeenAt: st.lastSeenAt || null,
        lastLocation: st.lastLat != null ? { latitude: st.lastLat, longitude: st.lastLng, address: st.lastAddress || '', time: st.lastLocAt || null } : null,
      });
    }
    cache = { at: revision === watchStatusRevision ? Date.now() : 0, list };
    return list;
  }

  async function finishLogin(account, data, rsaKey) {
    cfg.token = typeof data === 'string' ? data : JSON.stringify(data);
    cfg.userName = account;
    cfg.ssoRsaKey = rsaKey;
    try { cfg.authId = JSON.parse(cfg.token).accountId; } catch (e) {  }
    // Clear an expiry marker for the previous token before probing the new one.
    api._expiredToken = null;
    device.save(cfg);

    cache.at = 0;
    capCache.clear();
    avatarCache.clear();
    chatTargets = null;
    chatLog.clear();
    watchNames = null;   // 换账号后手表名要重新取, 否则按手表分开的会话匹配会串
    if (im) { try { im.close(); } catch (e) {  } im = null; }

    const init = await safe(() => api.getMobileInit());
    const acc = (init && init.mobileAccount) || {};
    if (acc.id) cfg.mobileId = acc.id;
    if (acc.authId) cfg.authId = acc.authId;
    device.save(cfg);
    startImBackground();
    refreshOnebotScope().catch(() => {});
    refreshBiliScope().catch(() => {});
  }

  // ===== 对外 API: 加好友口令 + 好友管理 =====
  // 统一前缀 /api/ext/*, 用按手表的独立令牌(前缀 gk_, 存在 cfg.extApi[watchId]),
  // 不走 WebUI 的 Cookie 鉴权。令牌即身份, 只能操作它对应的那块表:
  //   GET    /api/ext/genius                取加好友口令
  // 某块表的开关关闭时, 它的令牌一律 401

  async function withFriendAvatars(friends) {
    const list = Array.isArray(friends) ? friends : [];
    const keys = [];
    list.forEach((f) => {
      const k = (f && (f.customIcon || f.icon)) || '';
      if (k && keys.indexOf(k) < 0) keys.push(k);
    });
    const urlMap = {};
    if (keys.length) {
      const urls = await safe(() => api.getFileUrls(keys, 1));
      if (Array.isArray(urls)) keys.forEach((k, i) => { urlMap[k] = urls[i] || ''; });
    }
    return list.map((f) => {
      const k = (f && (f.customIcon || f.icon)) || '';
      return Object.assign({}, f, { avatar: urlMap[k] || '' });
    });
  }

  // 任意一个都能定位; 按名字匹配时必须唯一, 重名就报错让人改用 id
  function pickFriend(friends, key) {
    const k = String(key == null ? '' : key).trim();
    if (!k) return null;
    const fields = ['id', 'friendId', 'imAccountId', 'number', 'bindNumber'];
    for (const f of fields) {
      const hit = friends.find((x) => x && x[f] != null && String(x[f]) === k);
      if (hit) return hit;
    }
    const byName = friends.filter((x) => x && (String(x.friendName || '') === k || String(x.friendRealName || '') === k));
    return byName.length === 1 ? byName[0] : null;
  }

  async function handleExtGenius(req, res, query, target) {
    const config = await safe(() => api.getGeniusConfig());
    const account = await safe(() => api.getGeniusAccount(target.watchId));
    const geniusNumber = (account && account.geniusNumber) || '';
    if (!geniusNumber) {
      return sendJson(res, 200, { ok: false, error: '该手表没有 geniusNumber，无法生成口令' });
    }

    let r;
    try {
      r = await api.getGeniusCommand(target.watchId, geniusNumber);
    } catch (e) {
      return sendJson(res, 200, { ok: false, error: '获取口令失败: ' + (e && e.message ? e.message : e) });
    }
    const command = r && r.json && r.json.code === '000001' ? r.json.data : null;
    if (!command || !command.command) {
      const msg = (r && r.json && r.json.message) || '未知错误';
      return sendJson(res, 200, { ok: false, error: '获取口令失败: ' + msg });
    }

    log.info('geniusapi', `下发口令 watchId=${target.watchId} ip=${clientIp(req)}`);
    return sendJson(res, 200, {
      ok: true,
      data: {
        watchId: target.watchId,
        watchName: target.name || '',
        geniusNumber,
        command: command.command,
        expire: (config && config.commandExpireDescription) || '',
        at: Date.now(),
      },
    });
  }

  async function handleExtFriends(req, res, parts, query, target) {
    const key = parts[3] ? decodeURIComponent(parts[3]) : '';
    let friends;
    try {
      friends = await withFriendAvatars(ensure(await api.getWatchFriends(target.watchId)) || []);
    } catch (e) {
      return sendJson(res, 200, { ok: false, error: '获取好友列表失败: ' + (e && e.message ? e.message : e) });
    }

    if (!key) {
      return sendJson(res, 200, {
        ok: true,
        data: { watchId: target.watchId, watchName: target.name || '', total: friends.length, friends },
      });
    }

    const f = pickFriend(friends, key);
    if (!f) return sendJson(res, 404, { ok: false, error: '找不到该好友: ' + key });
    const name = f.friendName || f.friendRealName || '';

    if (req.method === 'DELETE') {
      const confirm = String(query.get('confirm') || '').trim();
      const expect = String(f.id);
      if (confirm !== expect) {
        // 破坏性操作, 确认值必须与目标 id 完全一致, 防止脚本参数写错就把人删了
        return sendJson(res, 400, {
          ok: false,
          error: '删除好友是破坏性操作，需要带 confirm=<好友记录 id> 二次确认',
          data: { friendId: expect, name },
        });
      }
      try {
        ensure(await api.deleteWatchFriend(f.id));
      } catch (e) {
        return sendJson(res, 200, { ok: false, error: '删除失败: ' + (e && e.message ? e.message : e) });
      }
      log.info('geniusapi', `删除好友 watchId=${target.watchId} friend=${expect} ip=${clientIp(req)}`);
      return sendJson(res, 200, { ok: true, data: { deleted: true, friendId: expect, name } });
    }

    return sendJson(res, 200, {
      ok: true,
      data: { watchId: target.watchId, watchName: target.name || '', friend: f },
    });
  }

  // ===== 公告后台（独立密码，不走 WebUI 令牌） =====
  const ADMIN_COOKIE = 'jz_admin';
  const DEFAULT_ADMIN_PASSWORD = String(process.env.JZ_ADMIN_PASSWORD || 'xiezhoukf224');
  const adminSessions = new Map();
  const adminFails = new Map();

  // 后台设置存在主配置里：改过的密码（scrypt 哈希）、用于前台管理员回显的明文和自定义路径
  // plain 只在后台密码由本机修改/重置/验证后写入；老的自定义密码没有明文，前台会引导验证一次再记住。
  function adminCfg() {
    cfg.admin = Object.assign({ hash: '', salt: '', plain: '', path: '/admin' }, cfg.admin || {});
    if (!/^\/[A-Za-z0-9._~-]*$/.test(String(cfg.admin.path || ''))) cfg.admin.path = '/admin';
    return cfg.admin;
  }

  function adminPasswordOk(password) {
    const a = adminCfg();
    // 容错：手输时常见的首尾空格（不动密码本身的中间内容）
    if (!a.hash) {
      const raw = String(password);
      return raw === DEFAULT_ADMIN_PASSWORD || raw.trim() === DEFAULT_ADMIN_PASSWORD;
    }
    if (a.hash && a.salt) {
      const hash = crypto.scryptSync(String(password), a.salt, 32).toString('hex');
      try {
        return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(a.hash, 'hex'));
      } catch (e) {
        return false;
      }
    }
    return String(password) === DEFAULT_ADMIN_PASSWORD;
  }

  function setAdminPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
    const a = adminCfg();
    a.salt = salt;
    a.hash = hash;
    a.plain = String(password);
    device.save(cfg);
  }

  // 前台管理员回显用：没有自定义密码时就是默认密码；自定义但还没记住明文的返回空串
  function adminPasswordPlain() {
    const a = adminCfg();
    if (!a.hash || !a.salt) return DEFAULT_ADMIN_PASSWORD;
    return String(a.plain || '');
  }

  // 前台「管理员」= 注册用户里的管理员/超级管理员，而且必须已经登录自己的账号。
  // 面板令牌不再能直接进后台：后台是账号 + 全局后台密码两步。
  function adminSessionUser(req) {
    const u = sessionUser(req);
    if (!u || u.banned) return null;
    return accounts.roleOf(u) === 'user' ? null : u;
  }

  function adminOperator(req) {
    const u = adminSessionUser(req);
    if (!u) return null;
    return { kind: accounts.roleOf(u), user: u, email: String(u.email || '') };
  }

  function adminSession(req) {
    const token = parseCookies(req)[ADMIN_COOKIE];
    if (!token) return null;
    const rec = adminSessions.get(token);
    if (!rec) return null;
    const exp = typeof rec === 'number' ? rec : rec.exp;
    if (!exp || exp < Date.now()) { adminSessions.delete(token); return null; }
    if (rec && typeof rec === 'object' && rec.userId) {
      const u = accounts.findById(rec.userId);
      if (!u || u.banned || accounts.roleOf(u) === 'user') { adminSessions.delete(token); return null; }
      return { token, user: u, role: accounts.roleOf(u), exp };
    }
    return { token, user: null, role: 'legacy', exp };
  }

  function adminAuthed(req) { return !!adminSession(req); }

  function requireAdmin(req) {
    const rec = adminSession(req);
    if (!rec) {
      const err = new Error('请先登录后台');
      err.statusCode = 401;
      throw err;
    }
    return rec;
  }

  function requireSuper(req) {
    const rec = requireAdmin(req);
    if (rec.role !== 'super') throw new Error('只有超级管理员能进行这个操作');
    return rec;
  }

  function reviewKindLabel(kind) {
    return kind === 'plugin' ? '插件' : kind === 'theme' ? '主题' : kind === 'font' ? '字体' : '条目';
  }

  function reviewMailPayload(submission) {
    const email = String(submission && submission.authorEmail || '').trim();
    if (!email) return { skipped: '没有作者邮箱' };
    const approved = submission.status === 'approved';
    const label = reviewKindLabel(submission.kind);
    const name = String(submission.name || submission.itemId || '未命名');
    const lines = [
      `${label}「${name}」${approved ? '已通过审核。' : '未通过审核。'}`,
      '',
      `版本：v${String(submission.version || '1.0.0')}`,
    ];
    if (!approved) {
      lines.push('驳回原因：' + String(submission.rejectReason || submission.reviewNote || '未填写原因'));
    }
    if (submission.reviewedByName) lines.push('审核员：' + submission.reviewedByName);
    let base = '';
    try { base = store.publicBaseUrl(); } catch (e) { base = ''; }
    if (base) lines.push('', '查看商店：' + base + '/#/store');
    if (!approved) lines.push('', '可以修改文件后，在 WebUI 的「商店 → 我的投稿」里重新提交。');
    return {
      to: email,
      subject: `JZClient 商店审核${approved ? '通过' : '未通过'}：${name}`,
      text: lines.join('\n'),
    };
  }

  async function sendReviewMail(submission) {
    if (!accounts.smtpConfigured()) return { skipped: 'SMTP 未配置' };
    const mail = reviewMailPayload(submission);
    if (mail.skipped) return mail;
    await accounts.sendMail(mail);
    return { ok: true };
  }

  async function handleAdmin(req, res, parts) {
    if (parts[2] === 'login' && req.method === 'POST') {
      // 第一步必须是“已登录的管理员账号”，不能只凭后台密码或面板令牌进来。
      const op = adminOperator(req);
      if (!op) {
        return sendJson(res, 401, {
          ok: false,
          code: 'NEED_ADMIN_USER',
          error: '请先用管理员账号登录前台，再输入后台密码',
        });
      }
      const ip = clientIp(req);
      const rec = adminFails.get(ip);
      if (rec && rec.count >= 8 && Date.now() - rec.at < 10 * 60000) {
        return sendJson(res, 429, { ok: false, error: '密码错误次数过多，请 10 分钟后再试' });
      }
      const b = await readBody(req);
      if (!adminPasswordOk(String(b.password || ''))) {
        const next = rec && Date.now() - rec.at < 10 * 60000
          ? { count: rec.count + 1, at: Date.now() }
          : { count: 1, at: Date.now() };
        adminFails.set(ip, next);
        await new Promise((r) => setTimeout(r, 400));
        return sendJson(res, 401, { ok: false, error: '后台密码不正确' });
      }
      const token = crypto.randomBytes(24).toString('hex');
      adminSessions.set(token, {
        exp: Date.now() + 24 * 3600 * 1000,
        userId: String(op.user.id),
        role: op.kind,
      });
      res.setHeader('Set-Cookie', `${ADMIN_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`);
      log.info('admin', '后台登录成功: ' + op.email + ' (' + op.kind + ')');
      return ok(res, { authed: true, role: op.kind, email: op.email });
    }
    if (parts[2] === 'logout' && req.method === 'POST') {
      const token = parseCookies(req)[ADMIN_COOKIE];
      if (token) adminSessions.delete(token);
      res.setHeader('Set-Cookie', `${ADMIN_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
      return ok(res, { authed: false });
    }

    // ===== 前台管理员快捷入口：只返回入口和身份，不再回显/绕过后台密码 =====
    if (parts[2] === 'welcome' && req.method === 'GET') {
      const op = adminOperator(req);
      if (!op) return sendJson(res, 403, { ok: false, error: '仅管理员可用' });
      const a = adminCfg();
      return ok(res, {
        email: op.email,
        nickname: op.user.nickname || '',
        role: op.kind,
        path: a.path,
        // 只有超管能拿到后台密码明文；管理员仍需要在后台输入它。
        password: op.kind === 'super' ? adminPasswordPlain() : '',
        hasCustomPassword: !!(a.hash && a.salt),
        canManageSettings: op.kind === 'super',
      });
    }

    // 老的自定义密码只有哈希、没有明文：超管在前台输入一次验证后记住。
    if (parts[2] === 'reveal' && req.method === 'POST') {
      const op = adminOperator(req);
      if (!op) return sendJson(res, 403, { ok: false, error: '仅管理员可用' });
      if (op.kind !== 'super') return sendJson(res, 403, { ok: false, error: '只有超级管理员能查看/重置后台密码' });
      const b = await readBody(req);
      const pw = String(b.password || '');
      if (!adminPasswordOk(pw)) {
        await new Promise((r) => setTimeout(r, 400));
        return sendJson(res, 400, { ok: false, error: '后台密码不正确' });
      }
      const a = adminCfg();
      a.plain = pw;
      device.save(cfg);
      log.info('admin', '超级管理员前台验证并记住后台密码');
      return ok(res, { path: a.path, password: pw });
    }

    // 忘记后台密码时的兜底：只有超管能重置
    if (parts[2] === 'reset-password' && req.method === 'POST') {
      const op = adminOperator(req);
      if (!op) return sendJson(res, 403, { ok: false, error: '仅管理员可用' });
      if (op.kind !== 'super') return sendJson(res, 403, { ok: false, error: '只有超级管理员能重置后台密码' });
      const pw = 'jz-' + crypto.randomBytes(8).toString('hex');
      setAdminPassword(pw);
      log.info('admin', '超级管理员前台重置后台密码');
      return ok(res, { path: adminCfg().path, password: pw });
    }

    // 后台会话必须存在；下面每个接口还会按角色细分权限。
    const admin = requireAdmin(req);

    if (parts[2] === 'status') {
      return ok(res, {
        authed: true,
        email: admin.user ? admin.user.email : '',
        nickname: admin.user ? admin.user.nickname : '',
        role: admin.role,
      });
    }

    if (parts[2] === 'plugin-errors') {
      if (req.method === 'GET') {
        const q = new URL(req.url, 'http://local').searchParams;
        return ok(res, {
          ...pluginErrorLog.summary(),
          groups: pluginErrorLog.groups({ since: Number(q.get('since') || 0) || undefined }),
          errors: pluginErrorLog.list({
            userId: q.get('userId') || '',
            pluginId: q.get('pluginId') || '',
            limit: q.get('limit') || 100,
          }),
        });
      }
      if (req.method === 'DELETE') {
        pluginErrorLog.clear();
        return ok(res, { cleared: true });
      }
    }

    if (parts[2] === 'mail-queue') {
      if (req.method === 'GET') return ok(res, { queue: mailQueue.list(100) });
      if (req.method === 'POST' && parts[3] === 'retry') {
        const result = await mailQueue.run((mail) => accounts.sendMail(mail));
        return ok(res, result);
      }
    }

    if (parts[2] === 'backups') {
      if (req.method === 'GET') return ok(res, { backups: backupManager.list() });
      if (req.method === 'POST' && !parts[3]) {
        if (admin.role !== 'super') throw new Error('只有超级管理员能创建备份');
        const b = await readBody(req);
        return ok(res, { backup: backupManager.create({ label: b.label || '手动备份', reason: 'manual' }) });
      }
      if (req.method === 'POST' && parts[3] && parts[4] === 'restore') {
        if (admin.role !== 'super') throw new Error('只有超级管理员能恢复备份');
        const b = await readBody(req);
        const result = backupManager.restore(parts[3], b.confirm);
        try {
          const fresh = device.load();
          Object.keys(cfg).forEach((key) => { delete cfg[key]; });
          Object.assign(cfg, fresh);
          device.save(cfg);
        } catch (e) {
          log.warn('backup', '配置已写回，但热加载失败，重启后生效: ' + (e && e.message ? e.message : e));
        }
        return ok(res, result);
      }
      if (req.method === 'DELETE' && parts[3]) {
        if (admin.role !== 'super') throw new Error('只有超级管理员能删除备份');
        return ok(res, { removed: backupManager.remove(parts[3]) });
      }
    }

    // 后台设置：改密码、改入口路径（只有超管）
    if (parts[2] === 'settings') {
      if (req.method === 'GET') {
        const a = adminCfg();
        return ok(res, {
          path: a.path,
          hasCustomPassword: !!(a.hash && a.salt),
          canManageSettings: admin.role === 'super',
        });
      }
      if (req.method === 'POST') {
        if (admin.role !== 'super') throw new Error('只有超级管理员能修改后台密码或入口路径');
        const b = await readBody(req);
        const cur = String(b.currentPassword || '');
        if (!cur) throw new Error('请先填写当前密码（改密码和改路径都要验证）');
        if (!adminPasswordOk(cur)) throw new Error('当前密码不对');
        if (b.password != null) {
          const pw = String(b.password);
          if (pw.length < 6) throw new Error('新密码至少 6 位');
          setAdminPassword(pw);
          log.info('admin', '后台密码已修改');
        }
        if (b.path != null) {
          let p = String(b.path).trim();
          if (!p.startsWith('/')) p = '/' + p;
          p = p.replace(/\/+$/, '');
          if (!/^\/[A-Za-z0-9._~-]{1,64}$/.test(p)) throw new Error('路径只能用字母、数字、- _ . ~，且以 / 开头');
          if (p === '/api' || p.startsWith('/api/')) throw new Error('这个路径和接口冲突，换一个');
          if (p === '/' || p === '/admin') {
          }
          adminCfg().path = p;
          device.save(cfg);
          log.info('admin', '后台路径已改为 ' + p);
        }
        const a = adminCfg();
        return ok(res, { path: a.path, hasCustomPassword: !!(a.hash && a.salt) });
      }
    }
    if (parts[2] === 'codes' && req.method === 'GET') return ok(res, { codes: accounts.pendingCodes() });

    if (parts[2] === 'users') {
      const id = parts[3];
      if (req.method === 'GET' && !id) {
        return ok(res, { users: accounts.load().map(accounts.publicUser) });
      }
      if (req.method === 'POST' && id) {
        const b = await readBody(req);
        const user = accounts.findById(id);
        if (!user) throw new Error('用户不存在');
        const targetRole = accounts.roleOf(user);
        if (targetRole === 'super') throw new Error('超级管理员不能被修改、封禁或删除');
        if (b.owner != null) {
          if (admin.role !== 'super') throw new Error('只有超级管理员能设置或撤销管理员');
          user.owner = !!b.owner;
          user.role = b.owner ? 'admin' : 'user';
          tenants.stop(user.id);
        }
        if (b.banned != null) {
          if (targetRole === 'admin' && admin.role !== 'super') throw new Error('管理员不能封禁其他管理员');
          user.banned = !!b.banned;
          if (user.banned) tenants.stop(user.id);
        }
        if (b.token != null) {
          if (admin.role !== 'super') throw new Error('只有超级管理员能重置用户令牌');
          user.token = String(b.token || '');
        }
        const saved = accounts.update(user);
        store.authorChanged(saved);
        log.info('admin', (saved.banned ? '封禁' : '更新') + '用户: ' + saved.email + ' by ' + (admin.user ? admin.user.email : admin.role));
        return ok(res, { user: accounts.publicUser(saved) });
      }
      if (req.method === 'DELETE' && id) {
        const user = accounts.findById(id);
        if (!user) throw new Error('用户不存在');
        const targetRole = accounts.roleOf(user);
        if (targetRole === 'super') throw new Error('超级管理员不能删除');
        if (targetRole === 'admin' && admin.role !== 'super') throw new Error('管理员不能删除其他管理员');
        accounts.remove(id);
        tenants.stop(id);
        tenants.removeHome(id);
        log.info('admin', '删除用户: ' + user.email + ' by ' + (admin.user ? admin.user.email : admin.role));
        return ok(res, { deleted: id });
      }
      throw new Error('接口不存在');
    }

    if (parts[2] === 'store') {
      const actor = admin.user || { id: 'legacy-' + admin.role, email: '', nickname: '管理员', role: admin.role };
      const sub = parts[3] || '';
      if (sub === 'summary' && req.method === 'GET') {
        return ok(res, store.summary(actor));
      }
      if (sub === 'submissions' && req.method === 'GET' && !parts[4]) {
        return ok(res, {
          submissions: store.adminList(actor, {
            status: String(req.url.split('?')[1] ? new URL(req.url, 'http://local').searchParams.get('status') || '' : ''),
            kind: String(new URL(req.url, 'http://local').searchParams.get('kind') || ''),
            q: String(new URL(req.url, 'http://local').searchParams.get('q') || ''),
          }),
        });
      }
      if (sub === 'submissions' && parts[4]) {
        const id = parts[4];
        if (parts[5] === 'file' && req.method === 'GET') {
          const item = store.findItem(id);
          if (!item) throw new Error('投稿不存在');
          const file = store.packageFile(item);
          if (!fs.existsSync(file)) return send(res, 404, 'text/plain; charset=utf-8', 'Not Found');
          const buf = fs.readFileSync(file);
          res.writeHead(200, {
            'Content-Type': item.contentType || 'application/octet-stream',
            'Content-Length': buf.length,
            'Content-Disposition': 'attachment; filename="' + encodeURIComponent(item.filename || 'package') + '"',
          });
          return res.end(buf);
        }
        if (!parts[5] && req.method === 'GET') return ok(res, { submission: store.adminDetail(actor, id) });
        if (parts[5] === 'review' && req.method === 'POST') {
          const b = await readBody(req);
          const submission = store.review(actor, id, b.action, b);
          const approved = submission.status === 'approved';
          if (submission.authorId) {
            notifyUser(submission.authorId, {
              type: 'review',
              key: 'review:' + submission.id,
              title: (approved ? '投稿已通过：' : '投稿未通过：') + String(submission.name || submission.itemId || ''),
              body: approved
                ? '版本 v' + String(submission.version || '1.0.0') + ' 已通过审核，可在商店查看。'
                : '驳回原因：' + String(submission.rejectReason || submission.reviewNote || '未填写原因'),
              url: '/#/store?tab=my',
            });
          }
          const mailQueued = !!(submission.authorEmail && accounts.smtpConfigured());
          if (mailQueued) {
            sendReviewMail(submission)
              .then((r) => {
                if (r && r.skipped) log.info('store', '审核邮件未发送: ' + r.skipped + ' submission=' + submission.id);
                else log.info('store', '审核邮件已发送: ' + submission.authorEmail + ' submission=' + submission.id);
              })
              .catch((e) => {
                const mail = reviewMailPayload(submission);
                if (mail.to) mailQueue.add(mail, e);
                log.warn('store', '审核邮件发送失败，已进入重试队列 ' + submission.authorEmail + ': ' + (e && e.message ? e.message : e));
              });
          }
          return ok(res, { submission, mailQueued });
        }
        if (parts[5] === 'hide' && req.method === 'POST') {
          const b = await readBody(req);
          const submission = store.hide(actor, id, b.hidden !== false);
          if (submission.authorId) {
            notifyUser(submission.authorId, {
              type: 'store',
              key: 'hide:' + submission.id,
              title: (b.hidden !== false ? '已下架：' : '已重新上架：') + String(submission.name || submission.itemId),
              body: b.hidden !== false ? '商店条目已下架，修改后可重新投稿。' : '商店条目已恢复上架。',
              url: '/#/store?tab=my',
            });
          }
          return ok(res, { submission });
        }
        if (parts[5] === 'official' && req.method === 'POST') {
          const b = await readBody(req);
          return ok(res, { submission: store.setOfficial(actor, id, !!b.official) });
        }
        if (parts[5] === 'retry' && req.method === 'POST') {
          return ok(res, store.retryPublish(actor, id));
        }
      }
      if (sub === 'categories') {
        if (req.method === 'GET') return ok(res, { categories: store.categories(), canEdit: admin.role === 'super' });
        if (req.method === 'POST') {
          const b = await readBody(req);
          return ok(res, { categories: store.setCategories(actor, String(b.kind || ''), b.values) });
        }
      }
      if (sub === 'settings') {
        if (req.method === 'GET') return ok(res, store.settings(actor));
        if (req.method === 'POST') {
          const b = await readBody(req);
          return ok(res, store.updateSettings(actor, b));
        }
      }
      throw new Error('接口不存在');
    }

    if (parts[2] === 'announcements') {
      const id = parts[3];
      if (req.method === 'GET' && !id) return ok(res, { notices: sortedNotices() });

      if (req.method === 'POST' && !id) {
        const b = await readBody(req);
        const title = String(b.title || '').trim();
        if (!title) throw new Error('标题不能为空');
        const item = {
          id: crypto.randomBytes(8).toString('hex'),
          title,
          content: String(b.content || ''),
          pinned: !!b.pinned,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        saveNotices(loadNotices().concat([item]));
        log.info('admin', '发布公告: ' + title);
        return ok(res, { notice: item });
      }

      if ((req.method === 'PUT' || req.method === 'PATCH') && id) {
        const b = await readBody(req);
        const list = loadNotices();
        const idx = list.findIndex((x) => String(x.id) === String(id));
        if (idx < 0) throw new Error('公告不存在');
        if (b.title != null) {
          const t = String(b.title).trim();
          if (!t) throw new Error('标题不能为空');
          list[idx].title = t;
        }
        if (b.content != null) list[idx].content = String(b.content);
        if (b.pinned != null) list[idx].pinned = !!b.pinned;
        list[idx].updatedAt = Date.now();
        saveNotices(list);
        return ok(res, { notice: list[idx] });
      }

      if (req.method === 'DELETE' && id) {
        const list = loadNotices().filter((x) => String(x.id) !== String(id));
        saveNotices(list);
        return ok(res, { deleted: id });
      }
      throw new Error('接口不存在');
    }

    throw new Error('接口不存在');
  }

  async function handleExtApi(req, res, parts, query) {
    const sub = String(parts[2] || '');
    if (sub !== 'genius' && sub !== 'friends') {
      return sendJson(res, 404, { ok: false, error: '接口不存在' });
    }
    // 令牌只有按手表这一种: cfg.extApi[watchId]。令牌即身份, 拿到它就锁定那块表
    const perWatch = cfg.extApi || {};
    const watchTokens = Object.keys(perWatch).filter((wid) => perWatch[wid] && perWatch[wid].enabled && perWatch[wid].token);
    if (!watchTokens.length) {
      return sendJson(res, 403, { ok: false, error: '该接口未启用，请在 WebUI「我的 → 对外 API」里为这块手表打开' });
    }
    const m = /^Bearer\s+(\S+)\s*$/i.exec(String(req.headers.authorization || ''));
    const tk = String(query.get('token') || (m ? m[1] : '')).trim();
    let scopeWatch = '';
    for (const wid of watchTokens) {
      if (safeEqual(tk, perWatch[wid].token)) { scopeWatch = String(wid); break; }
    }
    if (!scopeWatch) {
      log.warn('geniusapi', `令牌不正确 ip=${clientIp(req)}`);
      return sendJson(res, 401, { ok: false, error: '令牌不正确' });
    }

    const hasId = sub === 'friends' && parts[3];
    const allow = hasId ? ['GET', 'POST', 'DELETE'] : ['GET', 'POST'];
    if (allow.indexOf(req.method) < 0) {
      return sendJson(res, 405, { ok: false, error: '该接口只支持 ' + allow.join(' / ') });
    }

    let list;
    try {
      list = await watchList(false);
    } catch (e) {
      return sendJson(res, 200, { ok: false, error: '获取手表列表失败: ' + (e && e.message ? e.message : e) });
    }
    if (!list.length) return sendJson(res, 200, { ok: false, error: '当前账号没有绑定手表' });

    // 令牌锁死目标表; 传了 watchId 也只能是它自己
    let wid = String(query.get('watchId') || '').trim();
    if (wid && wid !== scopeWatch) {
      return sendJson(res, 403, { ok: false, error: '这个令牌只对应手表 ' + scopeWatch + '，不能操作 ' + wid });
    }
    wid = scopeWatch;
    const target = list.find((w) => String(w.watchId) === wid);
    if (!target) return sendJson(res, 404, { ok: false, error: '找不到该手表: ' + wid });

    if (sub === 'friends') return handleExtFriends(req, res, parts, query, target);
    return handleExtGenius(req, res, query, target);
  }

  function streamLogs(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (res.flushHeaders) res.flushHeaders();

    res.write('retry: 3000\n');
    res.write('event: init\ndata: ' + JSON.stringify({
      level: log.levelName(),
      seq: log.seq(),
      entries: log.recent(200),
    }) + '\n\n');

    const unsub = log.subscribe((e) => {
      try { res.write('data: ' + JSON.stringify(e) + '\n\n'); } catch (err) {  }
    });
    const hb = setInterval(() => {
      try { res.write(': ping\n\n'); } catch (e) {  }
    }, 20000);
    if (hb.unref) hb.unref();

    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      clearInterval(hb);
      unsub();
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('error', cleanup);
    res.on('close', cleanup);
  }

  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
  };

  function mimeOf(file) {
    return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  }

  // 深色模式下白得刺眼）；把自身高度报给父页面（否则要么出现双层滚动条，
  function injectPluginBridge(html, id) {
    const cfgObj = JSON.stringify({ id, api: '/api/plugin/' + encodeURIComponent(id) + '/api' });
    const bridge = '<script>window.JZ_PLUGIN=' + cfgObj + ';'
      + 'try{var t=localStorage.getItem("jz_theme");if(t)document.documentElement.setAttribute("data-theme",t);}catch(e){}'
      + '(function(){'
      + 'function report(){try{var h=Math.ceil(document.documentElement.getBoundingClientRect().height);'
      + 'parent.postMessage({__jzPluginHeight:h},"*");}catch(e){}}'
      + 'window.addEventListener("load",function(){report();'
      + 'if(window.ResizeObserver){new ResizeObserver(report).observe(document.documentElement);}'
      + 'setInterval(report,1200);});'
      + '})();'
      + '<\/script>';
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + bridge);
    return bridge + html;
  }

  async function handlePlugins(req, res, parts, query) {
    const sub = parts[2] || '';

    if (!sub && req.method === 'GET') {
      return ok(res, {
        enabled: cfg.plugins.enabled !== false,
        // full = 本地版，能自己上传；managed = 云端版，只能装插件市场里的
        mode: PLUGIN_MODE,
        consoleUrl: String(process.env.JZ_CONSOLE_URL || '').trim(),
        dirs: { user: require('./plugin').USER_DIR, builtin: require('./plugin').BUILTIN_DIR },
        list: pluginMgr.list(),
      });
    }

    if (sub === 'upload' && req.method === 'POST') {
      if (PLUGIN_MODE === 'managed') throw new Error(MANAGED_HINT);
      const buf = await readRawBody(req, 20 * 1024 * 1024);
      const name = String(query.get('name') || 'plugin.zip');
      const r = await pluginMgr.install(buf, name);
      log.info('plugin', `已安装插件 ${r.id} v${r.version}` + (r.loaded ? '' : '（加载失败: ' + r.error + '）'));
      return ok(res, { result: r, plugins: pluginMgr.list() });
    }

    if (sub === 'toggle' && req.method === 'POST') {
      const b = await readBody(req);
      cfg.plugins.enabled = !!b.enabled;
      device.save(cfg);
      if (!cfg.plugins.enabled) {
        pluginMgr.closeAll();
        pluginMgr.plugins.clear();
        log.info('plugin', '插件系统已关闭，所有插件停止运行');
      } else {
        await pluginMgr.init();
        log.info('plugin', '插件系统已开启');
      }
      return ok(res, { enabled: cfg.plugins.enabled, list: pluginMgr.list() });
    }

    if (sub === 'rescan' && req.method === 'POST') {
      pluginMgr.closeAll();
      pluginMgr.plugins.clear();
      pluginMgr.lastError.clear();
      await pluginMgr.init();
      return ok(res, { list: pluginMgr.list() });
    }

    const id = decodeURIComponent(sub);
    const action = parts[3] || '';
    const p = pluginMgr.get(id);

    if (action === 'cover' && req.method === 'GET') {
      const c = pluginMgr.coverFile(id);
      if (c.url) { res.writeHead(302, { Location: c.url }); return res.end(); }
      const buf = fs.readFileSync(c.file);
      res.writeHead(200, { 'Content-Type': mimeOf(c.file), 'Cache-Control': 'no-cache', 'Content-Length': buf.length });
      return res.end(buf);
    }

    if (action === 'enable' && req.method === 'POST') {
      if (!p) throw new Error('插件不存在');
      if (!cfg.plugins.enabled) throw new Error('插件系统总开关是关的，先打开它');
      const list = await pluginMgr.enable(id);
      log.info('plugin', `已启用插件 ${id}`);
      return ok(res, { list });
    }

    if (action === 'disable' && req.method === 'POST') {
      if (!p) throw new Error('插件不存在');
      const list = await pluginMgr.disable(id);
      log.info('plugin', `已禁用插件 ${id}`);
      return ok(res, { list });
    }

    if (action === 'reload' && req.method === 'POST') {
      if (!p) throw new Error('插件不存在');
      const list = await pluginMgr.reload(id);
      return ok(res, { list });
    }

    if (action === 'config' && req.method === 'GET') {
      if (!p) throw new Error('插件不存在');
      return ok(res, { config: p.configAll(), fields: p.manifest.config });
    }

    if (action === 'config' && req.method === 'POST') {
      if (!p) throw new Error('插件不存在');
      const b = await readBody(req);
      const vals = p.configSet(b.values || b);
      log.info('plugin', `插件 ${id} 的配置已更新`);
      return ok(res, { config: vals, list: pluginMgr.list() });
    }

    // 卸载：不可逆（插件目录连数据一起删），确认值必须和 id 一致
    if (action === 'uninstall' && req.method === 'POST') {
      if (!p) throw new Error('插件不存在');
      const b = await readBody(req);
      if (String(b.confirm || '') !== id) {
        throw new Error('卸载需要二次确认：confirm 字段要填插件的 id（' + id + '）');
      }
      const list = await pluginMgr.uninstall(id);
      return ok(res, { list });
    }

    throw new Error('接口不存在');
  }

  async function handlePluginSelf(req, res, parts, query) {
    const id = decodeURIComponent(parts[2]);
    const rest = parts.slice(3);

    if (rest[0] === 'ui') {
      const rel = rest.slice(1).join('/');
      const { file } = pluginMgr.uiFile(id, rel);
      const buf = fs.readFileSync(file);
      const type = mimeOf(file);
      if (type.indexOf('text/html') === 0) {
        const html = injectPluginBridge(buf.toString('utf8'), id);
        return send(res, 200, type, html);
      }
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Content-Length': buf.length });
      return res.end(buf);
    }

    if (rest[0] === 'api') {
      const q = {};
      query.forEach((v, k) => { q[k] = v; });

      let body = null;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const raw = await readRawBody(req, 4 * 1024 * 1024);
        const ct = String(req.headers['content-type'] || '');
        if (/json/i.test(ct)) {
          try { body = raw.length ? JSON.parse(raw.toString('utf8')) : {}; } catch (e) { body = {}; }
        } else {
          body = raw.toString('utf8');
        }
      }

      const ctx = {
        method: req.method,
        path: '/' + rest.slice(1).join('/'),
        query: q,
        body,
        headers: {
          'content-type': req.headers['content-type'] || '',
          'user-agent': req.headers['user-agent'] || '',
        },
        ip: clientIp(req),
      };
      const r = await pluginMgr.handleRequest(id, ctx);
      const payload = Buffer.isBuffer(r.body)
        ? r.body
        : Buffer.from(typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
      res.writeHead(r.status, { 'Content-Type': r.type, 'Cache-Control': 'no-store', 'Content-Length': payload.length });
      return res.end(payload);
    }

    throw new Error('接口不存在');
  }

  // 平台和实例共享 INSTANCE_SECRET，平台用它对一张 t:'platform' 的票据签名来调这里。
  // 只有平台知道密钥，所以这条通道等价于「平台身份」，不需要也不接受 Cookie。
  // 平台（admin-0）根本没有写权限。走 HTTP 让实例自己装，是唯一不需要 root 的路子。
  async function handlePlatform(req, res, parts, query) {
    const tk = String(req.headers['x-jz-ticket'] || query.get('ticket') || '').trim();
    const ticket = verifyTicket(tk, 'platform');
    if (!ticket) {
      log.warn('platform', `平台票据校验失败 ip=${clientIp(req)}`);
      return sendJson(res, 401, { ok: false, error: '平台票据无效或已过期' });
    }

    const action = parts[3] || '';

    if (parts[2] === 'plugin-errors' && req.method === 'POST') {
      const b = await readBody(req);
      const user = accounts.findById(String(ticket.u || ''));
      const saved = pluginErrorLog.add({
        userId: String(ticket.u || ''),
        userEmail: user ? String(user.email || '') : '',
        pluginId: b.pluginId,
        pluginName: b.pluginName,
        version: b.version,
        event: b.event || 'runtime',
        message: b.message,
        stack: b.stack,
        at: b.at,
      });
      if (saved && !saved.duplicate) {
        const owner = accounts.findByEmail(accounts.SUPER_EMAIL);
        if (owner) {
          notifyUser(owner.id, {
            type: 'plugin-error',
            key: 'plugin-error-tenant:' + ticket.u + ':' + saved.pluginId,
            title: '租户插件报错：' + (saved.pluginName || saved.pluginId),
            body: (user ? user.email + ' · ' : '') + saved.message,
            url: '/xiezhoukf224',
            silent: true,
          });
        }
      }
      return ok(res, { accepted: !!saved, deduped: !!saved && saved.at !== Number(b.at || 0) });
    }

    if (parts[2] === 'plugins' && !action && req.method === 'GET') {
      return ok(res, { mode: PLUGIN_MODE, list: pluginMgr.list() });
    }

    if (parts[2] === 'plugins' && action === 'install' && req.method === 'POST') {
      const buf = await readRawBody(req, 20 * 1024 * 1024);
      const name = String(query.get('name') || 'plugin.zip');
      const r = await pluginMgr.install(buf, name, { by: 'platform' });
      log.info('plugin', `平台下发安装 ${r.id} v${r.version}` + (r.loaded ? '' : '（加载失败: ' + r.error + '）'));
      return ok(res, { result: r, list: pluginMgr.list() });
    }

    if (parts[2] === 'plugins' && action === 'uninstall' && req.method === 'POST') {
      const b = await readBody(req);
      const id = String((b && b.id) || '').trim();
      if (!id) throw new Error('缺少插件 id');
      // 平台只能卸「平台装过的」。内置插件和用户自己传的都不归它管，
      // 否则平台侧一个越权调用就能把用户本地装的插件删了
      if (!pluginMgr.isManaged(id)) throw new Error('这个插件不是从插件市场装的，平台不能卸载');
      const list = await pluginMgr.uninstall(id);
      log.info('plugin', `平台下发卸载 ${id}`);
      return ok(res, { list });
    }

    throw new Error('接口不存在');
  }

  const biliDmCache = new Map();
  async function biliDanmaku(cid) {
    const hit = biliDmCache.get(cid);
    if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.list;
    const r = await fetch('https://comment.bilibili.com/' + encodeURIComponent(cid) + '.xml', {
      headers: { 'User-Agent': bili.UA, Referer: bili.REFERER },
    });
    if (!r.ok) throw new Error('取弹幕失败（HTTP ' + r.status + '）');
    const buf = Buffer.from(await r.arrayBuffer());
    let xml = '';
    if (buf[0] === 0x78) {
      try { xml = zlib.inflateSync(buf).toString('utf8'); } catch (e) { xml = buf.toString('utf8'); }
    } else {
      xml = buf.toString('utf8');
    }
    const list = [];
    const re = /<d p="([^"]*)"[^>]*>([\s\S]*?)<\/d>/g;
    let m;
    while ((m = re.exec(xml))) {
      const t = Number(String(m[1]).split(',')[0]);
      const text = m[2]
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&amp;/g, '&')
        .trim();
      if (!text || !isFinite(t)) continue;
      list.push({ t, text: text.slice(0, 40) });
      if (list.length >= 3000) break;
    }
    list.sort((a, b) => a.t - b.t);
    biliDmCache.set(cid, { at: Date.now(), list });
    log.info('bili', `弹幕已取 ${cid}：${list.length} 条`);
    return list;
  }

  const biliStreamCache = new Map();
  const biliCoverCache = new Map();
  const BILI_COVER_MAX = 200;

  async function biliCover(req, res, query) {
    let u = String(query.get('u') || '').trim();
    if (u.startsWith('//')) u = 'https:' + u;
    let host = '';
    try { host = new URL(u).hostname; } catch (e) { throw new Error('封面地址不合法'); }
    if (!/(^|\.)hdslb\.com$/i.test(host)) throw new Error('只代理 B站图床');

    const hit = biliCoverCache.get(u);
    if (hit && Date.now() - hit.at < 24 * 3600 * 1000) {
      res.writeHead(200, {
        'Content-Type': hit.type,
        'Content-Length': hit.buf.length,
        'Cache-Control': 'public, max-age=86400',
      });
      return res.end(hit.buf);
    }

    const buf = await new Promise((resolve, reject) => {
      const r = https.request(u, {
        method: 'GET',
        headers: { 'User-Agent': bili.UA, Referer: bili.REFERER },
        timeout: 12000,
      }, (up) => {
        if ((up.statusCode || 200) >= 400) { up.resume(); return reject(new Error('上游 ' + up.statusCode)); }
        const chunks = [];
        up.on('data', (c) => chunks.push(c));
        up.on('end', () => resolve(Buffer.concat(chunks)));
      });
      r.on('timeout', () => r.destroy(new Error('封面超时')));
      r.on('error', reject);
      r.end();
    });

    const type = /\.png(\?|$)/i.test(u) ? 'image/png' : 'image/jpeg';
    if (biliCoverCache.size >= BILI_COVER_MAX) {
      biliCoverCache.delete(biliCoverCache.keys().next().value);
    }
    biliCoverCache.set(u, { buf, type, at: Date.now() });
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=86400',
    });
    return res.end(buf);
  }

  async function biliStream(req, res, query) {
    const bvid = String(query.get('bvid') || '').trim();
    if (!/^BV[0-9A-Za-z]{8,12}$/.test(bvid)) throw new Error('视频编号不对（要 BV 开头的那种）');
    let cid = String(query.get('cid') || '').trim();
    if (!cid) {
      const pages = await bili.getPages(bvid);
      cid = String((pages[0] || {}).cid || '');
    }
    const key = bvid + ':' + cid;
    let hit = biliStreamCache.get(key);
    if (!hit || Date.now() - hit.at > 10 * 60 * 1000) {
      const p = await bili.getPlayUrl(bvid, cid);
      hit = { url: p.parts[0].url, at: Date.now(), quality: p.quality };
      biliStreamCache.set(key, hit);
      log.info('bili', `通话推流取直链 ${bvid}（${p.quality}）`);
    }
    const headers = {
      'User-Agent': bili.UA,
      Referer: bili.REFERER,
      Origin: 'https://www.bilibili.com',
    };
    // <video> 的 seek / 边下边播全靠 Range，必须原样转发
    if (req.headers.range) headers.Range = req.headers.range;

    const mod = hit.url.startsWith('https:') ? https : http;
    const up = mod.request(hit.url, { method: 'GET', headers, timeout: 20000 }, (upRes) => {
      const pass = { 'Content-Type': upRes.headers['content-type'] || 'video/mp4' };
      ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'].forEach((k) => {
        if (upRes.headers[k]) pass[k] = upRes.headers[k];
      });
      pass['Cache-Control'] = 'no-store';
      res.writeHead(upRes.statusCode || 200, pass);
      upRes.pipe(res);
    });
    up.on('timeout', () => up.destroy(new Error('上游超时')));
    up.on('error', (e) => {
      log.warn('bili', '通话推流失败: ' + (e && e.message ? e.message : e));
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      try { res.end('上游取流失败'); } catch (x) {  }
    });
    // 浏览器关掉 <video> 时要掐掉上游，否则会一直在后台下载
    req.on('close', () => { try { up.destroy(); } catch (e) {  } });
    up.end();
  }

  async function handleVideoCall(req, res, parts, query) {
    const action = parts[2] || 'status';
    if (action === 'status' && req.method === 'GET') {
      const st = videocall.status();
      const b = query.get('b');
      st.stale = !!(b && htmlBuild && b !== htmlBuild);
      if (st.stale) st.build = htmlBuild;
      return ok(res, st);
    }
    if (action === 'answer' && req.method === 'POST') {
      return ok(res, await videocall.answer());
    }
    if (action === 'reject' && req.method === 'POST') {
      const b = await readBody(req).catch(() => ({}));
      return ok(res, await videocall.reject(b && b.reason));
    }
    if (action === 'hangup' && req.method === 'POST') {
      return ok(res, await videocall.hangup());
    }
    if (action === 'headless') {
      if (req.method === 'GET') return ok(res, headless.status());
      const b = await readBody(req).catch(() => ({}));
      const act = String((b && b.action) || '');
      if (act === 'prepare') return ok(res, await headless.prepare());
      if (act === 'stop') return ok(res, headless.stop('手动停止'));
      if (act === 'start') {
        const tok = String((cfg.webui && cfg.webui.token) || '');
        const url = 'http://127.0.0.1:' + (listenPort || 8787)
          + '/?token=' + encodeURIComponent(tok) + '&autorun=1';
        return ok(res, await headless.start(url));
      }
      throw new Error('未知操作：' + act);
    }
    if (action === 'captions' && req.method === 'POST') {
      return ok(res, await videocall.startCaptions());
    }
    // 前端 Agora 的报错回传：浏览器里的异常只能在那边看到，
    if (action === 'rtclog' && req.method === 'POST') {
      const b = await readBody(req).catch(() => ({}));
      log.warn('call', '[前端RTC] ' + String((b && b.text) || '').slice(0, 400));
      return ok(res, { logged: true });
    }
    throw new Error('接口不存在');
  }

  async function handleApi(req, res, parts, query) {
    if (parts[1] === 'map' && parts[2] === 'search' && parts.length === 3) {
      if (req.method !== 'GET') throw new Error('地点搜索仅支持读取。');
      const controller = new AbortController();
      const closed = () => { if (!res.writableEnded) controller.abort(new Error('地点搜索已取消。')); };
      res.once('close', closed);
      try {
        const result = await searchPlaces({ q: query.get('q') || '',
          latitude: query.has('latitude') ? query.get('latitude') : undefined,
          longitude: query.has('longitude') ? query.get('longitude') : undefined,
          signal: controller.signal });
        if (!res.destroyed) return ok(res, result);
        return;
      } finally { res.removeListener('close', closed); }
    }
    if (parts[1] === 'plugins') return handlePlugins(req, res, parts, query);
    if (parts[1] === 'plugin' && parts[2]) return handlePluginSelf(req, res, parts, query);

    if (parts[1] === 'watches') return ok(res, { watches: await watchList(query.get('refresh') === '1') });
    if (parts[1] === 'notices') return ok(res, { notices: ensure(await api.getNoticeNew()) });

    if (parts[1] === 'videocall') return handleVideoCall(req, res, parts, query);

    if (parts[1] === 'update') {
      if ((parts[2] === 'check' || !parts[2]) && req.method === 'GET') {
        return ok(res, await checkUpdate(query.get('force') === '1'));
      }
      if (parts[2] === 'apply' && req.method === 'POST') {
        try {
          backupManager.create({ label: '升级前自动快照', reason: 'pre-update' });
        } catch (e) {
          log.warn('backup', '升级前快照失败，继续升级: ' + (e && e.message ? e.message : e));
        }
        return ok(res, await applyUpdate());
      }
      throw new Error('接口不存在');
    }

    if (parts[1] === 'system') return ok(res, await sysInfo());

    if (parts[1] === 'yiyan') return ok(res, await fetchYiyan(query.get('refresh') === '1'));

    // 实时日志: 拉取 / SSE 推送 / 切级别 / 清空
    if (parts[1] === 'logs') {
      if (!parts[2] && req.method === 'GET') {
        return ok(res, {
          level: log.levelName(),
          levels: ['debug', 'info', 'warn', 'error', 'silent'],
          seq: log.seq(),
          subscribers: log.subscriberCount(),
          entries: log.recent(clampInt(query.get('limit') || 300, 1, 1000, 300), Number(query.get('since') || 0) || 0),
        });
      }
      if (parts[2] === 'stream' && req.method === 'GET') {
        streamLogs(req, res);
        return null;
      }
      if (parts[2] === 'level' && req.method === 'POST') {
        const b = await readBody(req);
        const name = String(b.level || '').toLowerCase();
        if (log.LEVELS[name] == null) throw new Error('级别只能是 debug / info / warn / error / silent');
        log.setLevel(name);
        log.info('webui', '日志级别已切换为 ' + name);
        return ok(res, { level: log.levelName() });
      }
      if (!parts[2] && req.method === 'DELETE') {
        const seq = log.clear();
        return ok(res, { cleared: true, seq });
      }
      throw new Error('接口不存在');
    }

    if (parts[1] === 'onebot') {
      // 保存公共设置: 心跳 / QQ 兼容。端口、令牌、会话范围都是按手表的, 见下面的 watch 路由
      if (parts[2] === 'config' && req.method === 'POST') {
        const b = await readBody(req);
        const o = Object.assign({}, cfg.onebot || {});
        if (b.heartbeat != null) o.heartbeat = clampInt(b.heartbeat, 0, 600, 30);
        if (b.qqCompat != null) o.qqCompat = !!b.qqCompat;
        cfg.onebot = o;
        device.save(cfg);
        await restartOneBot();
        return ok(res, await onebotStateAll());
      }

      // 按手表分开的实例: 保存某块表的端口 / 令牌 / 会话范围
      if (parts[2] === 'watch' && parts[3] === 'token' && req.method === 'POST') {
        const b = await readBody(req);
        const wid = String(b.watchId || '').trim();
        const which = String(b.which || '');
        if (!wid) throw new Error('缺少 watchId');
        if (which !== 'http' && which !== 'ws') throw new Error('which 只能是 http 或 ws');
        const wc = device.normalizeOnebotWatch((cfg.onebotWatches || {})[wid] || {});
        wc[which] = Object.assign({}, wc[which], { token: '' });
        cfg.onebotWatches = cfg.onebotWatches || {};
        cfg.onebotWatches[wid] = wc;
        device.save(cfg);
        await restartOneBot();
        return ok(res, await onebotStateAll());
      }

      if (parts[2] === 'watch' && req.method === 'POST') {
        const b = await readBody(req);
        const wid = String(b.watchId || '').trim();
        if (!wid) throw new Error('缺少 watchId');
        const wc = device.normalizeOnebotWatch((cfg.onebotWatches || {})[wid] || {});

        if (b.enabled != null) wc.enabled = !!b.enabled;
        if (b.http) {
          if (b.http.enabled != null) wc.http.enabled = !!b.http.enabled;
          if (b.http.host != null && String(b.http.host).trim()) wc.http.host = String(b.http.host).trim();
          if (b.http.port != null) wc.http.port = clampInt(b.http.port, 0, 65535, 0);
        }
        if (b.ws) {
          if (b.ws.enabled != null) wc.ws.enabled = !!b.ws.enabled;
          if (b.ws.host != null && String(b.ws.host).trim()) wc.ws.host = String(b.ws.host).trim();
          if (b.ws.port != null) wc.ws.port = clampInt(b.ws.port, 0, 65535, 0);
        }
        if (b.wsClient) {
          if (b.wsClient.enabled != null) wc.wsClient.enabled = !!b.wsClient.enabled;
          if (b.wsClient.url != null) wc.wsClient.url = String(b.wsClient.url).trim();
          if (b.wsClient.token != null) wc.wsClient.token = String(b.wsClient.token).trim();
          if (b.wsClient.reconnect != null) wc.wsClient.reconnect = clampInt(b.wsClient.reconnect, 1, 3600, 5);
        }
        if (wc.wsClient.enabled && !/^wss?:\/\//i.test(wc.wsClient.url)) {
          throw new Error('反向 WS 地址必须以 ws:// 或 wss:// 开头');
        }
        if (b.targets != null) {
          const arr = Array.isArray(b.targets) ? b.targets : [];
          wc.targets = arr.map((x) => String(x)).filter((x) => /^[sg]:.+/.test(x));
        }
        if (!wc.http.port || !wc.ws.port) {
          const p = pickPorts(wid);
          if (!wc.http.port) wc.http.port = p.http;
          if (!wc.ws.port) wc.ws.port = p.ws;
        }
        if (wc.http.enabled && wc.ws.enabled && Number(wc.http.port) === Number(wc.ws.port)) {
          throw new Error('HTTP 与 WS 不能使用同一个端口');
        }
        const used = usedPorts(wid);
        if (wc.http.enabled && used.has(Number(wc.http.port))) throw new Error(`HTTP 端口 ${wc.http.port} 已经被别的实例占用`);
        if (wc.ws.enabled && used.has(Number(wc.ws.port))) throw new Error(`WS 端口 ${wc.ws.port} 已经被别的实例占用`);

        cfg.onebotWatches = cfg.onebotWatches || {};
        cfg.onebotWatches[wid] = wc;
        device.save(cfg);
        log.info('onebot', `手表 ${wid} 的配置已保存（${wc.enabled ? '启用' : '停用'}）`);
        await restartOneBot();
        return ok(res, await onebotStateAll());
      }

      // 注意: 没有全局令牌路由了。令牌一律按手表, 走 /api/onebot/watch/token

      if (!parts[2] && req.method === 'GET') return ok(res, await onebotStateAll());
      throw new Error('接口不存在');
    }

    if (parts[1] === 'bili') {
      if (!parts[2] && req.method === 'GET') return ok(res, await biliState());

      if (parts[2] === 'watch' && req.method === 'POST') {
        const b = await readBody(req);
        const wid = String(b.watchId || '').trim();
        if (!wid) throw new Error('缺少 watchId：点播是按手表分开设置的');
        const c = device.normalizeBiliWatch((cfg.biliBots || {})[wid] || {});
        if (b.enabled != null) c.enabled = !!b.enabled;
        if (b.maxDuration != null) c.maxDuration = clampInt(b.maxDuration, 0, 7200, c.maxDuration);
        if (b.maxBytes != null) c.maxBytes = clampInt(b.maxBytes, 0, 100 * 1024 * 1024, c.maxBytes);
        if (b.maxPerDay != null) c.maxPerDay = clampInt(b.maxPerDay, 0, 999, c.maxPerDay);
        if (b.commentImage != null) c.commentImage = !!b.commentImage;
        if (b.searchImage != null) c.searchImage = !!b.searchImage;
        // 视频通话 bot：开启后来电自动接听。默认关，必须显式打开
        if (b.callBot != null) c.callBot = !!b.callBot;
        if (b.targets != null) {
          const arr = Array.isArray(b.targets) ? b.targets : [];
          c.targets = arr.map((x) => String(x)).filter((x) => /^[sg]:.+/.test(x));
        }
        cfg.biliBots = cfg.biliBots || {};
        cfg.biliBots[wid] = c;
        device.save(cfg);
        log.info('bili', `手表 ${wid} 的通话B站bot已${c.callBot ? '启用' : '关闭'}`);
        log.info('bili', `手表 ${wid} 的点播已${c.enabled ? '启用' : '关闭'}（`
          + (c.targets.length ? '指定 ' + c.targets.length + ' 个会话' : '按手表自动匹配会话') + '）');
        return ok(res, await biliState());
      }

      if (parts[2] === 'search' && !parts[3] && req.method === 'GET') {
        const kw = String(query.get('kw') || '').trim();
        if (!kw) throw new Error('缺少搜索关键词');
        const list = await bili.search(kw, { limit: BILI_MAX_RESULTS });
        return ok(res, { keyword: kw, list });
      }

      // 前端 <img> 没法带 Referer，所以必须由服务端转一手。
      if (parts[2] === 'cover' && req.method === 'GET') {
        return biliCover(req, res, query);
      }

      if (parts[2] === 'search' && parts[3] === 'preview' && req.method === 'GET') {
        const kw = String(query.get('kw') || '').trim();
        if (!kw) throw new Error('缺少搜索关键词');
        const list = await bili.search(kw, { limit: BILI_MAX_RESULTS });
        const img = await buildSearchImage(kw, list);
        log.info('bili', `预览搜索结果图「${kw}」：${img.width}x${img.height}（${img.count} 条）`);
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': img.png.length,
          'Cache-Control': 'no-store',
          'X-Search-Count': String(img.count),
        });
        return res.end(img.png);
      }

      if (parts[2] === 'comment' && !parts[3]) {
        if (req.method === 'GET') return ok(res, biliCommentCfg());
        if (req.method === 'POST') {
          const b = await readBody(req);
          const cur = biliCommentCfg();
          cfg.biliComment = device.normalizeBiliComment({
            sessdata: b.sessdata != null ? String(b.sessdata) : cur.sessdata,
            maxComments: b.maxComments != null ? b.maxComments : cur.maxComments,
            maxHeight: b.maxHeight != null ? b.maxHeight : cur.maxHeight,
          });
          device.save(cfg);
          log.info('bili', '评论长图设置已更新（'
            + (cfg.biliComment.sessdata ? '已填 SESSDATA' : '没填 SESSDATA，只能取热门评论') + '）');
          return ok(res, biliCommentCfg());
        }
      }

      if (parts[2] === 'comment' && parts[3] === 'preview' && req.method === 'GET') {
        const bvid = String(query.get('bvid') || '').trim();
        if (!/^BV[0-9A-Za-z]{8,12}$/.test(bvid)) throw new Error('视频编号不对（要 BV 开头的那种）');
        const cmt = await buildCommentImage(bvid);
        log.info('bili', `预览评论长图 ${bvid}：${cmt.width}x${cmt.height}（画了 ${cmt.shown} 条）`);
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': cmt.png.length,
          'Cache-Control': 'no-store',
          'X-Comment-Shown': String(cmt.shown),
          'X-Comment-Total': String(cmt.data.total || 0),
          'X-Comment-Complete': cmt.data.complete ? '1' : '0',
        });
        return res.end(cmt.png);
      }

      if (parts[2] === 'info' && req.method === 'GET') {
        const bvid = String(query.get('bvid') || '').trim();
        if (!/^BV[0-9A-Za-z]{8,12}$/.test(bvid)) throw new Error('视频编号不对（要 BV 开头的那种）');
        const info = await bili.getVideoInfo(bvid);
        const pages = await bili.getPages(bvid);
        const first = pages[0] || {};
        return ok(res, {
          bvid,
          cid: String(first.cid || ''),
          title: String(info.title || ''),
          owner: String((info.owner && info.owner.name) || ''),
          duration: Number(info.duration) || 0,
          pageCount: pages.length,
        });
      }

      // 必须代理的两个理由：
      if (parts[2] === 'stream' && req.method === 'GET') {
        return biliStream(req, res, query);
      }

      if (parts[2] === 'danmaku' && req.method === 'GET') {
        const cid = String(query.get('cid') || '').trim();
        if (!/^\d{1,20}$/.test(cid)) throw new Error('cid 不对');
        return ok(res, { cid, list: await biliDanmaku(cid) });
      }

      throw new Error('接口不存在');
    }

    // ===== 对外 API: 加好友口令 / 好友管理 =====
    // 令牌只有按手表这一种: extApi[watchId], 令牌即身份, 只能操作自己那块表
    if (parts[1] === 'genius-api') {
      const state = async () => {
        const per = cfg.extApi || {};
        await ensureWatchNames(false);
        const watches = (watchNames || []).map((w) => {
          const e = per[w.watchId] || {};
          return { watchId: w.watchId, name: w.name, enabled: !!e.enabled, token: e.token || '' };
        });
        return { watches };
      };
      if (!parts[2] && req.method === 'GET') return ok(res, await state());

      // 开关和重置令牌都必须指定是哪块表
      if ((parts[2] === 'config' || parts[2] === 'token') && req.method === 'POST') {
        const b = await readBody(req);
        const wid = String(b.watchId || '').trim();
        if (!wid) throw new Error('缺少 watchId：对外接口的令牌是按手表分开的');
        cfg.extApi = cfg.extApi || {};
        const e = Object.assign({ enabled: false, token: '' }, cfg.extApi[wid] || {});
        if (parts[2] === 'config') {
          if (b.enabled != null) e.enabled = !!b.enabled;
          // 开启时若还没令牌, 立刻生成一个, 用户马上就能复制去用
          if (e.enabled && !e.token) e.token = newGeniusToken();
        } else {
          e.token = newGeniusToken();
        }
        cfg.extApi[wid] = e;
        device.save(cfg);
        log.info('geniusapi', `手表 ${wid} 的对外接口已` + (parts[2] === 'token' ? '重置令牌' : (e.enabled ? '启用' : '关闭')));
        return ok(res, await state());
      }

      throw new Error('接口不存在');
    }

    if (parts[1] === 'announcements') {
      if (!parts[2]) return ok(res, await fetchNotices(query.get('refresh') === '1'));
      return ok(res, { notice: await fetchNotice(parts[2]) });
    }

    if (parts[1] === 'account') {
      if (parts[2] === 'login' && !parts[3] && req.method === 'POST') {
        const b = await readBody(req);
        const account = String(b.account || '').trim();
        const password = String(b.password || '');
        if (!account || !password) throw new Error('请输入账号和密码');
        const r = await sso.loginByPassword(cfg, account, password);
        if (!r.json || r.json.code !== '000001') {
          if (r.json && r.json.code === '010410') {
            let ch = {};
            try { ch = typeof r.json.data === 'string' ? JSON.parse(r.json.data) : (r.json.data || {}); } catch (e) { ch = {}; }
            return ok(res, {
              needVerify: true,
              account,
              challenge: {
                checkCode: ch.checkCode,
                checkTypes: ch.checkTypes || [],
                endTime: ch.endTime,
                mobileNumber: ch.mobileNumber,
              },
            });
          }
          const msg = (r.json && (r.json.desc || r.json.message)) || '账号或密码错误';
          throw new Error('登录失败: ' + msg);
        }
        await finishLogin(account, r.json.data, r.rsaKey);
        return ok(res, { userName: cfg.userName, loggedIn: true });
      }

      if (parts[2] === 'captcha' && req.method === 'GET') {
        const c = cfg.captcha || {};
        const id = String(process.env.JZ_CAPTCHA_ID || c.id || '').trim();
        return ok(res, {
          enabled: !!id,
          id,
          param: String(process.env.JZ_CAPTCHA_PARAM || c.param || 'validate'),
        });
      }

      if (parts[2] === 'sms-code' && req.method === 'POST') {
        const b = await readBody(req);
        const account = String(b.account || '').trim();
        if (!/^1\d{10}$/.test(account)) throw new Error('请输入 11 位手机号');
        const r = await sso.sendRandCode(cfg, {
          userName: account,
          areaCode: String(b.areaCode || '86'),
          captchaId: String((cfg.captcha && cfg.captcha.id) || process.env.JZ_CAPTCHA_ID || '').trim(),
          captchaValidate: String(b.captchaValidate || '').trim(),
          captchaParam: String((cfg.captcha && cfg.captcha.param) || 'validate'),
          codeType: String(b.codeType || '1'),
        });
        const j = r.json || {};
        if (j.code === '010106') {
          throw new Error('小天才要求先完成人机验证（滑块）才会发短信：当前版本还接不了这层验证，请改用密码登录。');
        }
        if (j.code !== '000001') throw new Error('发送验证码失败: ' + (j.desc || j.message || j.code || '未知错误'));
        log.info('account', `短信验证码已发送 ${account.slice(0, 3)}****${account.slice(-2)}`);
        return ok(res, { sent: true, tip: j.desc || '' });
      }

      if (parts[2] === 'sms-login' && req.method === 'POST') {
        const b = await readBody(req);
        const account = String(b.account || '').trim();
        const code = String(b.code || '').trim();
        if (!/^1\d{10}$/.test(account)) throw new Error('请输入 11 位手机号');
        if (!/^\d{4,8}$/.test(code)) throw new Error('验证码格式不对');
        let r = await sso.randcodeLogin(cfg, { userName: account, randCode: code });
        let j = r.json || {};
        if (j.code === '010410') {
          let ch = {};
          try { ch = typeof j.data === 'string' ? JSON.parse(j.data) : (j.data || {}); } catch (e) { ch = {}; }
          r = await sso.changeDeviceRandcodeLogin(cfg, { mobilePhone: account, randCode: code, checkCode: ch.checkCode });
          j = r.json || {};
        }
        if (j.code !== '000001') {
          throw new Error('登录失败: ' + (j.desc || j.message || j.code || '验证码错误或已过期'));
        }
        await finishLogin(account, j.data, r.rsaKey);
        return ok(res, { userName: cfg.userName, loggedIn: true });
      }

      if (parts[2] === 'login' && parts[3] === 'wechat' && req.method === 'POST') {
        const b = await readBody(req);
        let session;
        try {
          session = typeof b.session === 'string' ? JSON.parse(b.session) : b.session;
        } catch (e) {
          throw new Error('微信登录会话格式无效，请重新授权');
        }
        if (!session || typeof session !== 'object') {
          throw new Error('缺少小天才账号会话，请重新授权');
        }
        const ticket = String(session.ticket || '').trim();
        if (!ticket) throw new Error('小天才没有返回登录票据，请重新授权');

        // The host's MobileAccount.token is the official SSO login payload.
        let loginData = ticket;
        let account = String(
          session.userName
          || session.mobileNumber
          || session.mobileId
          || session.authId
          || '微信账号'
        ).trim();
        let decodedTicket = null;
        try { decodedTicket = JSON.parse(ticket); } catch (e) { /* host may issue an opaque token */ }
        if (decodedTicket && typeof decodedTicket === 'object') {
          delete decodedTicket.ticket;
          if (!decodedTicket.accountId && session.ssoAccountId) {
            decodedTicket.accountId = String(session.ssoAccountId);
          }
          loginData = JSON.stringify(decodedTicket);
          account = String(
            decodedTicket.userName
            || decodedTicket.loginName
            || decodedTicket.mobilePhone
            || decodedTicket.mobileNumber
            || account
          ).trim();
        } else if (session.ssoAccountId) {
          try {
            loginData = JSON.stringify({ accountId: String(session.ssoAccountId), ticket });
          } catch (e) {
            throw new Error('小天才返回的登录票据无法解析，请重新授权');
          }
        }
        // Verify the host's official token before replacing a working WebUI
        // account. A token can survive briefly in the host store after the
        const previous = {
          token: cfg.token,
          userName: cfg.userName,
          ssoRsaKey: cfg.ssoRsaKey,
          authId: cfg.authId,
          mobileId: cfg.mobileId,
          bizRsaKey: cfg.bizRsaKey,
          bizDeviceId: cfg.bizDeviceId,
          bizMac: cfg.bizMac,
          bizMachineId: cfg.bizMachineId,
          nDeviceId: cfg.nDeviceId,
          parentSessionExpired: api.sessionExpired,
        };
        cfg.token = loginData;
        cfg.userName = account;
        cfg.ssoRsaKey = undefined;
        try { cfg.authId = JSON.parse(loginData).accountId; } catch (e) { /* host may return an opaque token */ }
        if (session.bizDeviceId) cfg.bizDeviceId = String(session.bizDeviceId);
        if (session.bizMac) cfg.bizMac = String(session.bizMac);
        if (session.bizMachineId) cfg.bizMachineId = String(session.bizMachineId);
        if (session.bizNDeviceId) cfg.nDeviceId = String(session.bizNDeviceId);
        cfg.bizRsaKey = null;
        api._expiredToken = null;
        let probe, accountProbe, watchProbe;
        try {
          probe = ensure(await api.getMobileInit());
          const hostAccount = probe?.mobileAccount || {};
          const mobileId = String(hostAccount.id || session.mobileId || '').trim();
          if (hostAccount.id) cfg.mobileId = String(hostAccount.id);
          if (hostAccount.authId) cfg.authId = String(hostAccount.authId);
          if (!mobileId) throw new Error('宿主没有返回家长账号 ID');
          accountProbe = ensure(await api.getMobileAccount(mobileId));
          const watches = Array.isArray(probe?.mobileWatchs) ? probe.mobileWatchs : [];
          if (!watches.length) throw new Error('宿主账号没有可用的手表');
          const watchId = String(watches[0]?.watchId || '').trim();
          if (!watchId) throw new Error('宿主手表数据缺少设备 ID');
          watchProbe = ensure(await api.getWatchAccount(watchId));
          if (!watchProbe || typeof watchProbe !== 'object') {
            throw new Error('宿主手表账号读取失败');
          }
        } catch (error) {
          cfg.token = previous.token;
          cfg.userName = previous.userName;
          cfg.ssoRsaKey = previous.ssoRsaKey;
          cfg.authId = previous.authId;
          cfg.mobileId = previous.mobileId;
          cfg.bizRsaKey = previous.bizRsaKey;
          cfg.bizDeviceId = previous.bizDeviceId;
          cfg.bizMac = previous.bizMac;
          cfg.bizMachineId = previous.bizMachineId;
          cfg.nDeviceId = previous.nDeviceId;
          if (previous.parentSessionExpired) api._expiredToken = previous.token;
          else api._expiredToken = null;
          throw new Error(/000003/.test(error?.message || '')
            ? '小天才宿主业务身份验证失败，请回到小天才重新登录后再从网页发起微信登录。'
            : `宿主账号验证失败：${error?.message || '请重新登录'}`);
        }
        const hostAccount = probe?.mobileAccount || {};
        const verifiedAccount = hostAccount.number || hostAccount.name || account;
        await finishLogin(verifiedAccount, loginData);
        if (hostAccount.id) cfg.mobileId = hostAccount.id;
        if (hostAccount.authId) cfg.authId = hostAccount.authId;
        device.save(cfg);
        return ok(res, { userName: cfg.userName, loggedIn: true, via: 'wechat' });
      }

      if (parts[2] === 'verify' && parts[3] === 'questions' && req.method === 'POST') {
        const b = await readBody(req);
        const account = String(b.account || '').trim();
        const checkCode = String(b.checkCode || '');
        if (!account || !checkCode) throw new Error('缺少验证参数');
        const r = await sso.getSecurityQuestions(cfg, { userName: account, checkCode, changeDeviceType: 0 });
        const j = r.json || {};
        if (j.code !== '000001') throw new Error('获取密保问题失败: ' + (j.desc || j.code || '未知错误'));
        let data = j.data;
        if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { data = {}; } }
        data = data || {};
        return ok(res, {
          questions: data.securityQuestions || [],
          tip: data.tip || '',
          endTime: data.endTime || 0,
          checkCode,
        });
      }

      if (parts[2] === 'verify' && parts[3] === 'question' && req.method === 'POST') {
        const b = await readBody(req);
        const account = String(b.account || '').trim();
        const checkCode = String(b.checkCode || '');
        const questionId = String(b.questionId || '');
        const answer = String(b.answer || '').trim();
        // 密码只在这一步的内存里过一下, 不落盘; 用于换票失败时兜底重新登录
        const password = String(b.password || '');
        if (!account || !checkCode || !questionId || !answer) throw new Error('请填写完整验证信息');

        const vr = await sso.validateSecurityQuestion(cfg, { userName: account, checkCode, questionId, answer, changeDeviceType: 0 });
        if (!vr.json || vr.json.code !== '000001') {
          const vj = vr.json || {};
          throw new Error('密保验证失败: ' + (vj.desc || vj.code || '未知错误'));
        }

        const cr = await sso.changeDeviceLoginRetry(cfg, {
          mobilePhone: account,
          checkCode,
          checkType: 4,
          changeDeviceType: 0,
          randCode: '',
        });
        if (cr.json && cr.json.code === '000001') {
          await finishLogin(account, cr.json.data, cr.rsaKey);
          return ok(res, { userName: cfg.userName, loggedIn: true });
        }

        // 重新用账密 loginV3 就能直接拿到票据(用户实测有效)。密码没带上来就明确提示。
        const cj = cr.json || {};
        const code = cj.code || '';
        if (password) {
          log.warn('account', `换取票据失败(${code}), 改用账密重新登录`);
          const rr = await sso.loginByPassword(cfg, account, password);
          if (rr.json && rr.json.code === '000001') {
            await finishLogin(account, rr.json.data, rr.rsaKey);
            return ok(res, { userName: cfg.userName, loggedIn: true, viaRelogin: true });
          }
          const rj = rr.json || {};
          throw new Error('换取登录票据失败: ' + (cj.desc || code || '未知错误') +
            '；重新登录也没成功: ' + (rj.desc || rj.code || '未知错误'));
        }
        throw new Error('换取登录票据失败: ' + (cj.desc || code || '未知错误') +
          '。验证其实已经通过了，点「登录」再登一次就能进去（服务端这时已经认这台设备）');
      }
      if (parts[2] === 'logout' && req.method === 'POST') {
        cfg.token = null;
        cfg.authId = null;
        cfg.mobileId = null;
        device.save(cfg);
        cache.at = 0;
        capCache.clear();
        avatarCache.clear();
        chatTargets = null;
        chatLog.clear();
        if (im) { try { im.close(); } catch (e) {  } im = null; }
        return ok(res, { result: true });
      }
      if (query.get('check') === '1' && cfg.token && !api.sessionExpired) {
        await safe(() => api.getDialogAccounts());
      }
      return ok(res, {
        userName: cfg.userName || '',
        loggedIn: !!cfg.token,
        sessionExpired: api.sessionExpired === true,
        authId: cfg.authId || '',
        mobileId: cfg.mobileId || '',
      });
    }

    if (parts[1] === 'ui' && parts[2] === 'font') {
      const fontDir = INSTANCE_HOME;
      const fileOf = (ext) => path.join(fontDir, 'user-font' + ext);
      const dropOld = () => {
        for (const ext of ['.ttf', '.otf', '.woff', '.woff2']) {
          try { fs.unlinkSync(fileOf(ext)); } catch (e) {  }
        }
      };
      const state = () => ({
        font: cfg.uiFont && cfg.uiFont.file
          ? {
            name: cfg.uiFont.name,
            url: '/api/ui/font/file?v=' + (cfg.uiFont.at || 0),
            storeId: cfg.uiFont.storeId || '',
            storeVersion: cfg.uiFont.storeVersion || '',
            size: Number(cfg.uiFont.size || 0),
          }
          : null,
      });

      if (parts[3] === 'file' && req.method === 'GET') {
        const f = cfg.uiFont;
        if (!f || !f.file) return send(res, 404, 'text/plain; charset=utf-8', 'Not Found');
        const full = path.join(fontDir, path.basename(f.file));
        if (!fs.existsSync(full)) return send(res, 404, 'text/plain; charset=utf-8', 'Not Found');
        const buf = fs.readFileSync(full);
        res.writeHead(200, {
          'Content-Type': f.mime || 'font/ttf',
          'Cache-Control': 'public, max-age=31536000, immutable',
          'Content-Length': buf.length,
        });
        return res.end(buf);
      }

      if (!parts[3] && req.method === 'GET') return ok(res, state());

      if (!parts[3] && req.method === 'POST') {
        const b = await readBody(req, 24 * 1024 * 1024);
        const data = String(b.data || '');
        const m = /^data:([^;,]+);base64,(.+)$/s.exec(data);
        if (!m) throw new Error('字体文件格式不对：请选择 ttf / otf / woff / woff2');
        const mime = m[1].toLowerCase();
        if (!/font|octet-stream/.test(mime)) throw new Error('这不是字体文件');
        const buf = Buffer.from(m[2], 'base64');
        if (!buf.length) throw new Error('字体文件为空');
        if (buf.length > 12 * 1024 * 1024) throw new Error('字体文件请控制在 12MB 以内');
        const ext = /woff2/.test(mime) ? '.woff2' : /woff/.test(mime) ? '.woff' : /otf/.test(mime) ? '.otf' : '.ttf';
        if (!fs.existsSync(fontDir)) fs.mkdirSync(fontDir, { recursive: true });
        dropOld();
        fs.writeFileSync(fileOf(ext), buf);
        cfg.uiFont = {
          name: String(b.name || '自定义字体').slice(0, 60),
          mime: mime === 'application/octet-stream' ? 'font/ttf' : mime,
          file: 'user-font' + ext,
          storeId: String(b.storeId || '').replace(/[^a-z0-9._-]/gi, '').slice(0, 48),
          storeVersion: String(b.storeVersion || '').replace(/[^0-9A-Za-z._+-]/g, '').slice(0, 24),
          size: buf.length,
          at: Date.now(),
        };
        device.save(cfg);
        log.info('webui', '自定义字体已更新: ' + cfg.uiFont.name);
        return ok(res, state());
      }

      if (!parts[3] && req.method === 'DELETE') {
        cfg.uiFont = null;
        device.save(cfg);
        dropOld();
        return ok(res, state());
      }

      throw new Error('接口不存在');
    }

    if (parts[1] === 'ui' && parts[2] === 'background') {
      if (req.method === 'GET') return ok(res, { background: cfg.uiBackground || null });
      if (req.method === 'POST') {
        const b = await readBody(req);
        const bg = b && typeof b.background === 'string' ? b.background : null;
        if (bg && bg.length > 7 * 1024 * 1024) throw new Error('背景图过大, 请控制在 5MB 以内');
        cfg.uiBackground = bg || null;
        device.save(cfg);
        return ok(res, { background: cfg.uiBackground });
      }
    }

    if (parts[1] === 'links') {
      if (!parts[2] || parts[2] === 'state') {
        return ok(res, linkLib.state(cfg));
      }
      if (parts[2] === 'search') {
        return ok(res, linkLib.search(query.get('q') || '', {
          limit: query.get('limit'),
          offset: query.get('offset'),
        }));
      }
      if (parts[2] === 'text') {
        if (req.method === 'GET') return ok(res, { text: linkLib.currentText() });
        if (req.method === 'POST') {
          const b = await readBody(req);
          const r = linkLib.saveText(b && typeof b.text === 'string' ? b.text : '');
          return ok(res, { count: r.count, state: linkLib.state(cfg) });
        }
      }
      if (parts[2] === 'refresh' && req.method === 'POST') {
        const r = await linkLib.refresh(cfg, { force: true });
        if (!r.ok) throw new Error(r.error || '同步失败');
        return ok(res, { count: r.count, notModified: !!r.notModified, state: linkLib.state(cfg) });
      }
      if (parts[2] === 'auto' && req.method === 'POST') {
        const b = await readBody(req);
        const on = !(b && b.auto === false);
        cfg.links = device.normalizeLinks({ auto: on });
        device.save(cfg);
        // 开关变了要重起定时器，否则关掉了还在跑、打开了又不起
        linkLib.startAutoRefresh(cfg, log);
        return ok(res, { state: linkLib.state(cfg) });
      }
      // 丢掉本地覆盖，回到程序自带的内置表（排障用，界面不提供）
      if (parts[2] === 'reset' && req.method === 'POST') {
        const r = linkLib.reset();
        linkLib.startAutoRefresh(cfg, log);
        return ok(res, { count: r.count, state: linkLib.state(cfg) });
      }
      throw new Error('链接库地址由平台统一下发，不能修改');
    }

    if (parts[1] === 'config') {
      const show = JSON.parse(JSON.stringify(cfg));
      if (show.token) show.token = String(show.token).slice(0, 24) + '...';
      if (show.ai && show.ai.apiKey) show.ai.apiKey = String(show.ai.apiKey).slice(0, 6) + '...';
      return ok(res, { config: show });
    }

    if (parts[1] === 'ai') {
      const a = cfg.ai;
      if (parts[2] === 'config' && req.method === 'POST') {
        // 托管模式下接口地址/密钥/模型由平台统一提供，改了也不生效
        if (AI_MANAGED) throw new Error('AI 接口由云端平台统一配置，实例里不能修改');
        const b = await readBody(req);
        if (b.baseUrl != null) a.baseUrl = String(b.baseUrl).trim();
        if (b.apiKey) a.apiKey = String(b.apiKey);
        if (b.model != null && String(b.model).trim()) a.model = String(b.model).trim();
        if (b.temperature != null && b.temperature !== '') a.temperature = Number(b.temperature);
        device.save(cfg);
        return ok(res, { result: true });
      }
      if (parts[2] === 'models' && req.method === 'POST') {
        if (AI_MANAGED) throw new Error('AI 接口由云端平台统一配置，实例里不能修改');
        const b = await readBody(req).catch(() => ({}));
        const rt = aiRuntime();
        const baseUrl = String((b && b.baseUrl) || rt.baseUrl || '').trim();
        const apiKey = String((b && b.apiKey) || rt.apiKey || '');
        try {
          const check = new URL(baseUrl);
          if (!['http:', 'https:'].includes(check.protocol)) throw new Error();
        } catch (e) {
          throw new Error('请先填写以 http:// 或 https:// 开头的完整接口地址');
        }
        try {
          const listed = await aiListModels({ baseUrl, apiKey, timeoutMs: 20000 });
          log.info('ai', `模型列表已拉取 ${listed.count} 个（${listed.url}）`);
          return ok(res, {
            models: listed.models,
            count: listed.count,
            ms: listed.ms,
            source: baseUrl,
          });
        } catch (e) {
          throw new Error('拉取模型失败：' + (e && e.message ? e.message : String(e)));
        }
      }
      if (parts[2] === 'sessions' && req.method === 'POST') {
        const b = await readBody(req);
        const keys = Array.isArray(b.keys) ? b.keys.map(String) : [];
        const targets = await loadChatTargets();
        const picked = [];
        const missed = [];
        keys.forEach((k) => {
          const t = targets.find((x) => x.key === k);
          if (!t) { missed.push(k); return; }
          picked.push(t.type === 'group'
            ? { key: 'g:' + t.dialogId, type: 'group', name: t.name, dialogId: t.dialogId }
            : { key: 's:' + t.receiverId, type: 'single', name: t.name, receiverId: t.receiverId });
        });
        a.sessions = picked;
        device.save(cfg);
        log.info('ai', `启用会话已更新 ${picked.length} 个`
          + (missed.length ? `；${missed.length} 个没对上会话列表（会话还没加载完时会这样，刷新后重勾）: ${JSON.stringify(missed.slice(0, 5))}` : ''));
        return ok(res, { count: picked.length, missed });
      }
      if (parts[2] === 'trigger' && req.method === 'POST') {
        const b = await readBody(req);
        a.trigger = b.trigger === 'keyword' ? 'keyword' : 'auto';
        if (b.keywords != null) a.keywords = aiTrigger.splitKeywords(b.keywords);
        if (b.keywordsMode != null) {
          const mode = String(b.keywordsMode);
          a.keywordsMode = ['auto', 'prefix', 'contains'].indexOf(mode) >= 0 ? mode : 'auto';
        }
        device.save(cfg);
        log.info('ai', `触发方式已更新 trigger=${a.trigger} mode=${a.keywordsMode || 'auto'} keywords=${JSON.stringify(a.keywords || [])}`);
        return ok(res, { trigger: a.trigger, keywords: a.keywords, keywordsMode: a.keywordsMode || 'auto' });
      }
      if (parts[2] === 'prompt' && req.method === 'POST') {
        const b = await readBody(req);
        a.systemPrompt = String(b.systemPrompt || '');
        device.save(cfg);
        return ok(res, { systemPrompt: a.systemPrompt });
      }
      if (parts[2] === 'vision' && req.method === 'POST') {
        const b = await readBody(req);
        if (b.vision != null) a.vision = b.vision !== false && b.vision !== 'false';
        if (b.visionMaxBytes != null && b.visionMaxBytes !== '') {
          const n = Number(b.visionMaxBytes);
          if (Number.isFinite(n)) a.visionMaxBytes = Math.min(5 * 1024 * 1024, Math.max(256 * 1024, n));
        }
        if (b.visionPrompt != null) a.visionPrompt = String(b.visionPrompt);
        device.save(cfg);
        log.info('ai', `识图设置已更新 vision=${a.vision !== false} maxBytes=${a.visionMaxBytes}`);
        return ok(res, { vision: a.vision !== false, visionMaxBytes: a.visionMaxBytes, visionPrompt: a.visionPrompt });
      }
      if (parts[2] === 'start' && req.method === 'POST') {
        const rt = aiRuntime();
        if (!rt.baseUrl) {
          throw new Error(AI_MANAGED
            ? '托管模式没拿到 AI 网关地址（JZ_AI_BASE_URL），检查实例环境变量'
            : '请先配置 AI 接口地址');
        }
        if (!rt.model) {
          throw new Error('没有模型名：托管模式由 JZ_AI_MODEL 下发，自带密钥时请在「接口配置」里填');
        }
        await startAiAuto('手动启动');
        if (!aiRunning) throw new Error('没有启用任何会话，AI 不会开始监听');
        a.autoStart = true;
        device.save(cfg);
        return ok(res, { running: true, model: rt.model, managed: AI_MANAGED });
      }
      if (parts[2] === 'stop' && req.method === 'POST') {
        aiRunning = false;
        a.autoStart = false;
        device.save(cfg);
        log.info('ai', 'AI 已停止（下次启动不再自动恢复，除非重新点启动）');
        return ok(res, { running: false });
      }
      if (parts[2] === 'test' && req.method === 'POST') {
        const rt = aiRuntime();
        if (!rt.baseUrl) {
          throw new Error(AI_MANAGED
            ? '托管模式没拿到 AI 网关地址（JZ_AI_BASE_URL）'
            : '请先配置 AI 接口地址');
        }
        const b = await readBody(req).catch(() => ({}));
        const text = String((b && b.text) || '连通性测试，请只回复 ok').slice(0, 200);
        const t0 = Date.now();
        try {
          const reply = await aiChat(rt, [
            { role: 'system', content: String(rt.systemPrompt || '').slice(0, 1000) },
            { role: 'user', content: text },
          ]);
          return ok(res, {
            ok: true, managed: AI_MANAGED, source: AI_SOURCE,
            model: rt.model || '', ms: Date.now() - t0, reply: String(reply).slice(0, 500),
          });
        } catch (e) {
          throw new Error('AI 自检失败（' + (rt.model || '未设置模型') + '）: '
            + (e && e.message ? e.message : String(e)));
        }
      }

      const targets = await loadChatTargets().catch(() => []);
      const enabledKeys = (a.sessions || []).map((s) => aiTrigger.sessionKeyOf(s)).filter(Boolean);
      const rt = aiRuntime();
      return ok(res, {
        // source 决定文案（platform=官方 AI，own=自带密钥）
        managed: AI_MANAGED,
        source: AI_MANAGED ? AI_SOURCE : '',
        config: {
          baseUrl: rt.baseUrl || '',
          hasKey: !!rt.apiKey,
          apiKeyMask: rt.apiKey ? String(rt.apiKey).slice(0, 6) + '...' : '',
          model: rt.model || '',
          temperature: a.temperature,
          trigger: a.trigger || 'auto',
          keywords: a.keywords || [],
          keywordsMode: a.keywordsMode || 'auto',
          timeoutMs: a.timeoutMs,
          systemPrompt: a.systemPrompt || '',
          vision: a.vision !== false,
          visionMaxBytes: a.visionMaxBytes,
          visionPrompt: a.visionPrompt || '',
        },
        sessions: a.sessions,
        autoStart: a.autoStart !== false,
        running: aiRunning,
        connected: !!(im && im.connected),
        targets: targets.map((t) => ({
          key: t.key, type: t.type, name: t.name, sub: t.sub || '',
          enabled: enabledKeys.includes(t.key),
        })),
        diagnostics: {
          selfImAccountId: (im && im.imAccountId) || cfg.imAccountId || 0,
          chatTargets: (chatTargets || []).length,
          sessions: (a.sessions || []).length,
          keywords: (a.keywords || []).length,
          hasBaseUrl: !!rt.baseUrl,
          hasKey: !!rt.apiKey,
          model: rt.model || '',
        },
      });
    }

    if (parts[1] === 'chats') {
      if (parts[2] === 'emojis') {
        return ok(res, {
          emojis: EMOJI_PRESET.emojis.map((e, i) => ({
            index: i + 1,
            code: e.code,
            desc: e.desc,
            descEn: e.descEn || '',
            url: emojiAsset(e.code),
          })),
        });
      }
      if (parts[2] === 'link-presets') {
        return ok(res, linkLib.state(cfg, { full: query.get('full') === '1' }));
      }
      if (parts[2] === 'connect' && req.method === 'POST') {
        const c = await ensureIM();
        return ok(res, { connected: true, imAccountId: c.imAccountId });
      }
      if (parts[2] === 'status') {
        return ok(res, imStatus());
      }
      if (parts[2] === 'avatar') {
        if (req.method !== 'GET') throw new Error('头像接口只支持读取');
        const key = String(query.get('key') || '');
        const targets = await loadChatTargets();
        const target = targets.find(target => target.key === key);
        const peer = watchPeerOf(target);
        const watchId = watchIdOf(target);
        if (watchId) {
          const account = await safe(() => api.getWatchAccount(watchId));
          const url = account ? await getAvatarUrl(watchId, account) : '';
          if (url) return ok(res, { url });
        }
        return ok(res, { url: peer ? await getAvatarUrl('chat:' + key, peer) : '' });
      }
      if (parts[2] === 'messages') {
        // 「连上了但一直没收到数据」要能在页面上看出来, 否则只能干等
        return ok(res, { messages: chatLog.get(query.get('key') || '') || [], im: imStatus() });
      }
      if (parts[2] === 'send' && req.method === 'POST') {
        const r = await sendChat(await readBody(req));
        return ok(res, { result: true, url: r && r.url, parts: r && r.parts });
      }
      if (parts[2] === 'voice' && req.method === 'POST') {
        const b = await readBody(req);
        const key = String(b.key || '');
        const targets = await loadChatTargets();
        const t = targets.find((x) => x.key === key);
        if (!t) throw new Error('会话不存在');
        const data = String(b.data || '');
        if (!data) throw new Error('录音数据为空');
        const buf = Buffer.from(data, 'base64');
        if (!buf.length) throw new Error('录音数据为空');
        if (buf.length > 10 * 1024 * 1024) throw new Error('录音超过 10MB');
        const ext = /mp4|m4a/i.test(String(b.mime || '')) ? '.m4a' : '.webm';
        const c = await ensureIM();
        const tmp = path.join(os.tmpdir(), 'watch_rec_' + crypto.randomBytes(6).toString('hex') + ext);
        fs.writeFileSync(tmp, buf);
        try {
          const n = await sendVoiceParts(c, t, tmp);
          return ok(res, { result: true, parts: n });
        } finally {
          try { fs.unlinkSync(tmp); } catch (e) {}
        }
      }
      if (parts[2] === 'media' && req.method === 'POST') {
        const key = String(query.get('key') || '');
        const kind = query.get('kind') === 'video' ? 'video' : 'image';
        const filename = String(query.get('filename') || (kind === 'video' ? 'video.mp4' : 'image.jpg'));
        const targets = await loadChatTargets();
        const t = targets.find((x) => x.key === key);
        if (!t) throw new Error('会话不存在');
        const buf = await readRawBody(req, 100 * 1024 * 1024);
        if (!buf.length) throw new Error('文件为空');
        const c = await ensureIM();
        const group = t.type === 'group';
        const dialogId = group ? t.dialogId : t.receiverId;
        if (kind === 'video') {
          const n = await sendVideoBuffer(c, t, buf, filename);
          return ok(res, { result: true, parts: n });
        }
        const img = await uploadImage(cfg, { buf, filename, group, dialogId, myImAccountId: c.imAccountId });
        const obj = buildPhoto(img);
        const r = group
          ? await c.sendGroupPayload(t.dialogId, c.imAccountId, obj)
          : await c.sendSinglePayload(t.receiverId, obj);
        if (!r.ok) throw new Error(r.desc || r.code || '发送失败');
        const url = (img.source && img.source.downloadUrl) || '';
        pushChat(key, { self: true, text: '[图片]', kind: 'photo', url, time: Date.now() });
        return ok(res, { result: true, url });
      }
      const targets = await loadChatTargets(query.get('refresh') === '1');
      const st = imStatus();
      return ok(res, {
        targets: targets.map((t) => ({
          key: t.key, type: t.type, name: t.name, sub: t.sub, count: (chatLog.get(t.key) || []).length,
          ...(watchIdOf(t) ? { watchId: watchIdOf(t) } : {}),
        })),
        connected: st.alive,
        im: st,
      });
    }

    if (parts[1] === 'bind') {
      const b = await readBody(req);
      if (parts[2] === 'lookup') {
        const bindNumber = String(b.bindNumber || '').trim();
        if (!bindNumber) throw new Error('请输入绑定号');
        const r = await api.getWatchByBindNumber(bindNumber, b.randcode ? String(b.randcode) : undefined);
        log.debug('bind', 'lookup ' + JSON.stringify({
          bindNumber,
          hasCode: !!b.randcode,
          code: r.json && r.json.code,
          desc: r.json && r.json.desc,
        }));
        if (r.json && r.json.code !== '000001' && isWatchCodeResponse(r.json)) {
          return ok(res, { needCode: true, hint: r.json.desc || '需要手表验证码' });
        }
        const watch = ensure(r) || {};
        const watchId = watch.id || watch.watchId;
        const relations = (await safe(() => api.getWatchRelations(watchId))) || [];
        const admin = relations.find((x) => x && Number(x.type) === 0) || null;
        const alreadyBound = relations.some((x) => x && x.mobileId === cfg.mobileId);
        const needMobileCheck = !!(await safe(() => api.needMobileCheck(watchId)));
        const [allTalents, noBindTalents, geniusLimit] = await Promise.all([
          safe(() => api.getAllDetailGeniusAccounts(cfg.mobileId, bindNumber)),
          safe(() => api.getNoBindGeniusAccounts(cfg.mobileId, bindNumber)),
          safe(() => api.getGeniusAccountNumberInfo(bindNumber)),
        ]);
        const talents = [];
        for (const arr of [allTalents, noBindTalents]) {
          if (!Array.isArray(arr)) continue;
          for (const x of arr) {
            if (!x || !x.id || talents.some((y) => y.id === x.id)) continue;
            talents.push({
              id: x.id,
              geniusNumber: x.geniusNumber || '',
              name: x.name || '',
              bindNumber: x.bindNumber || '',
              watchId: x.watchId || '',
              isLogin: Number(x.isLogin || 0),
              isOwnGeniusAccount: x.isOwnGeniusAccount !== false,
            });
          }
        }
        log.debug('bind', 'lookup result ' + JSON.stringify({
          watchId,
          relations: relations.length,
          hasAdmin: !!admin,
          alreadyBound,
          talents: talents.length,
        }));
        return ok(res, {
          watch: { watchId, model: watch.shortModel || watch.model || '' },
          relations,
          admin,
          alreadyBound,
          needMobileCheck,
          talents,
          geniusLimit: geniusLimit || null,
        });
      }
      if (parts[2] === 'submit') {
        const watchId = String(b.watchId || '');
        if (!watchId) throw new Error('缺少 watchId');
        const type = Number(b.type);
        if (type !== 0 && type !== 3) throw new Error('绑定类型不正确');

        if (type === 3) {
          const relations = (await safe(() => api.getWatchRelations(watchId))) || [];
          const admin = relations.find((x) => x && Number(x.type) === 0);
          if (!admin) throw new Error('未找到管理员');
          const need = !!(await safe(() => api.needMobileCheck(watchId)));
          if (need) {
            const num = String(b.adminNumber || admin.mobileNumber || '').trim();
            if (!num) return ok(res, { needAdminNumber: true, hint: '请输入管理员完整手机号' });
            const v = ensure(await api.verifyAdminMobile(watchId, num));
            if (!v || v.pass !== true) {
              const left = v && v.remainingCount;
              throw new Error('管理员手机号校验未通过' + (left != null && left !== undefined ? `（剩余 ${left} 次）` : ''));
            }
          }
        }

        let transferred = false;
        if (b.origGeniusId) {
          const origWatchId = String(b.origWatchId || '');
          if (!origWatchId) throw new Error('缺少旧手表 watchId');
          const mr = await api.migrateGeniusAccount({
            destBindNumber: String(b.bindNumber || ''),
            destWatchId: watchId,
            origBindNumber: String(b.origBindNumber || ''),
            origGeniusId: String(b.origGeniusId || ''),
            origWatchId,
            recovery: Number(b.recovery || 0),
            tipsShow: 1,
            randcode: b.transferCode ? String(b.transferCode) : undefined,
          });
          const mj = unwrap(mr);
          if (mj.code !== '000001') {
            if (/管理员|权限|验证/.test(mj.desc || '')) {
              return ok(res, { needAdminCode: true, hint: mj.desc, origWatchId });
            }
            throw new Error(`[${mj.code}] ${mj.desc || '迁移失败'}`);
          }
          transferred = true;
        }

        const r = await api.createMobileWatch({
          mobileId: cfg.mobileId,
          watchId,
          salutation: String(b.salutation || '家长'),
          type,
          randcode: b.randcode ? String(b.randcode) : undefined,
        });
        if (r.json && r.json.code !== '000001' && isWatchCodeResponse(r.json)) {
          return ok(res, { needCode: true, hint: r.json.desc || '需要手表验证码' });
        }
        const cj = unwrap(r);
        if (cj.code !== '000001') {
          if (transferred && /已绑定|已经绑定|重复/.test(cj.desc || '')) {
            cache.at = 0;
            invalidateChatTargets();
            return ok(res, { result: true, transferred });
          }
          throw new Error(`[${cj.code}] ${cj.desc || '绑定失败'}`);
        }
        cache.at = 0;
        // 1.3.7 之前是永久），用户绑完表切到聊天页还是看不到它 —— 只能重启实例。
        invalidateChatTargets();
        return ok(res, { result: true, transferred });
      }
      if (parts[2] === 'transfercode') {
        const r = await api.sendTalentTransferRandcode({
          mobileId: cfg.mobileId,
          watchId: String(b.origWatchId || ''),
          adminPhoneNumber: String(b.phone || ''),
          noAdminPhoneNumber: cfg.userName,
        });
        const d = ensure(r) || {};
        if (!d.randCodeKey) throw new Error('服务端未返回验证码校验标识');
        return ok(res, {
          randCodeKey: d.randCodeKey,
          adminPhoneNumber: d.adminPhoneNumber || '',
          adminSalutation: d.adminSalutation || '',
        });
      }
      throw new Error('接口不存在');
    }

    if (parts[1] !== 'watch' || !parts[2]) throw new Error('接口不存在');
    const id = decodeURIComponent(parts[2]);
    const action = parts[3] || 'overview';

    if (action === 'capabilities') {
      const caps = await getCaps(id, query.get('refresh') === '1');
      const account = (await safe(() => api.getWatchAccount(id))) || {};
      return ok(res, {
        ok: caps.ok,
        modules: caps.map,
        watch: {
          innerModel: account.innerModel || '',
          model: account.model || '',
          firmware: account.firmware || '',
        },
      });
    }

    if (action === 'overview') {
      const account = ensure(await api.getWatchAccount(id));
      const [members, classModes, guard] = await Promise.all([
        safe(() => api.getWatchMembers(id)),
        safe(() => api.getClassModes(id)),
        safe(() => api.getGuardStatus(id)),
      ]);
      const status = (cfg.watchStatus && cfg.watchStatus[id]) || {};
      const avatarUrl = await getAvatarUrl(id, account);
      const batteryInfo = selectBattery({ apiValue: account.battery, pushValue: status.battery, pushAt: status.batteryAt, pushTimeKind: 'received' });
      const onlineStatus = selectOnline(account.online, account.watchOnline);
      return ok(res, { account, members, classModes, guard, status, avatarUrl, batteryInfo, onlineStatus });
    }

    if (action === 'status') {
      let list;
      try { list = await watchList(false); }
      catch (e) { list = cache.list; }
      const w = list.find((x) => x.watchId === id) || {};
      const st = (cfg.watchStatus && cfg.watchStatus[id]) || {};
      const batteryInfo = w.battery != null && w.batterySource === 'api'
        ? { battery: w.battery, batteryAt: w.batteryAt || null, batterySource: w.batterySource, batteryTimeKind: w.batteryTimeKind || null }
        : selectBattery({ pushValue: st.battery, pushAt: st.batteryAt, pushTimeKind: 'received' });
      return ok(res, {
        ...batteryInfo,
        onlineStatus: w.onlineStatus == null ? null : w.onlineStatus,
        lastLat: st.lastLat != null ? st.lastLat : null,
        lastLng: st.lastLng != null ? st.lastLng : null,
        lastAddress: st.lastAddress || '',
        lastLocAt: st.lastLocAt || null,
        lastSeenAt: st.lastSeenAt || null,
        lastSeenAgo: st.lastSeenAt ? Math.max(0, Math.round((Date.now() - st.lastSeenAt) / 1000)) : null,
        online: w.online,
        watchOnline: w.watchOnline,
      });
    }

    if (action === 'avatar') {
      const account = ensure(await api.getWatchAccount(id));
      return ok(res, { url: await getAvatarUrl(id, account), icon: account.icon || '' });
    }

    if (action === 'location') {
      const location = ensure(await api.getWatchLocation(id));
      const account = (await safe(() => api.getWatchAccount(id))) || {};
      return ok(res, {
        location,
        lossSwitch: Number(account.lossSwitch) || 0,
        watchOnline: account.watchOnline,
        online: account.online,
        onlineStatus: selectOnline(account.online, account.watchOnline),
      });
    }

    if (action === 'track') {
      const date = query.get('date') || new Date().toISOString().slice(0, 10);
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date));
      if (!m) throw new Error('日期格式应为 YYYY-MM-DD');
      const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0).getTime();
      const data = ensure(await api.getLocationTrack(id, t));
      return ok(res, { date, points: (data && data.locationContrail) || [] });
    }

    if (action === 'health') {
      await requireCap(id, MODULES.health, '健康数据');
      const date = query.get('date') || new Date().toISOString().slice(0, 10);
      const home = await safe(() => api.getHealthHome(id, date));
      const sport = await safe(() => api.getSportHome(id, date));
      const now = new Date();
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 18, 0, 0).getTime();
      const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0).getTime();
      const sleep = await safe(() => api.getSleepDetail(id, start, end));
      const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const temperature = await safe(() => api.getTemperature(id, dayStart, dayStart + 86400000));
      const heartRate = await safe(() => api.getHeartRate(id, date));
      return ok(res, { date, home, sport, sleep, temperature, heartRate });
    }

    if (action === 'contacts') {
      if (req.method === 'GET') return ok(res, { contacts: ensure(await api.getContacts(id)) });
      if (req.method === 'POST') {
        const b = await readBody(req);
        if (!b.salutation || !b.mobileNumber) throw new Error('称呼和号码不能为空');
        const r = await api.addContact({
          watchId: id,
          mobileNumber: String(b.mobileNumber),
          shortNumber: b.shortNumber ? String(b.shortNumber) : undefined,
          salutation: String(b.salutation),
          type: 3,
          role: 0,
          status: 0,
          countryCode: '86',
        });
        return ok(res, { result: ensure(r) });
      }
      if (req.method === 'PUT' && parts[4]) {
        const b = await readBody(req);
        const list = ensure(await api.getContacts(id)) || [];
        const cur = list.find((x) => String(x.id) === String(decodeURIComponent(parts[4])));
        if (!cur) throw new Error('联系人不存在');
        ensure(await api.updateContact({
          id: cur.id,
          watchId: id,
          mobileNumberNew: String(b.mobileNumber || cur.mobileNumberNew || cur.mobileNumber || ''),
          shortNumber: b.shortNumber ? String(b.shortNumber) : (cur.shortNumber || undefined),
          mobileNumberIsHide: cur.mobileNumberIsHide || 0,
          shortNumberIsHide: cur.shortNumberIsHide || 0,
          salutation: String(b.salutation || cur.salutation || ''),
          type: Number(cur.type),
          role: cur.role || 0,
          countryCode: cur.countryCode || '86',
          autoCall: cur.autoCall || 0,
          sn: cur.sn || 0,
        }));
        return ok(res, { result: true });
      }
      if (req.method === 'DELETE' && parts[4]) {
        return ok(res, { result: ensure(await api.deleteContact(decodeURIComponent(parts[4]))) });
      }
      throw new Error('不支持的方法');
    }

    if (action === 'guard') {
      if (req.method === 'GET') {
        const status = await safe(() => api.getGuardStatus(id));
        const common = await safe(() => api.getCommonAreas(id));
        const danger = await safe(() => api.getDangerAreas(id));
        return ok(res, { status, common, danger });
      }
      if (req.method === 'POST' && parts[4] === 'danger') {
        const b = await readBody(req);
        const { latitude, longitude, radius } = validateDangerArea(b);
        const picture = await renderDangerAreaSnapshot({ latitude, longitude, radius });
        ensure(await api.addDangerArea({ watchId: id, latitude, longitude, radius, areaPic: picture.toString('base64') }));
        return ok(res, { result: true });
      }
      if (req.method === 'DELETE' && parts[4] === 'danger' && parts[5]) {
        ensure(await api.deleteDangerArea(id, parts[5]));
        return ok(res, { result: true });
      }
      throw new Error('不支持的方法');
    }

    if (action === 'settings') {
      if (req.method === 'GET' && parts[4] === 'timezones') {
        const list = await safe(() => api.getGlobalTimeZones());
        return ok(res, { list: list || [] });
      }
      if (req.method === 'GET') {
        const volume = await safe(() => api.getVolume(id));
        const sms = await safe(() => api.getSmsSync(id));
        const time0 = await safe(() => api.getTimeManageList(id, 0));
        const time1 = await safe(() => api.getTimeManageList(id, 1));
        const endurance = await safe(() => api.getEndurance(id));
        const charges = await safe(() => api.getWatchCharges(id));
        const classModes = await safe(() => api.getClassModes(id));
        const disableMode = await safe(() => api.getDisableModeSetting(id));
        const systemMode = await safe(() => api.getSystemMode(id));
        const beforeSchool = await safe(() => api.getBeforeSchool(id));
        const account = await safe(() => api.getWatchAccount(id));
        const receiveType = await safe(() => api.getReceiveType(id));
        const flow = await safe(() => api.getDataFlowLimit(id));
        const chargeAlert = await safe(() => api.getChargeAlertSwitch());
        const languages = account
          ? await safe(() => api.getWatchLanguages(account.innerModel || account.model, account.firmware))
          : null;
        const caps = await getCaps(id);
        return ok(res, {
          volume, sms, time0, time1, endurance, charges, classModes, disableMode, systemMode, beforeSchool, receiveType,
          flow, chargeAlert, languages,
          capabilities: caps.map,
          capabilityOk: caps.ok,
          capabilityStale: !!caps.stale,
          watch: account ? {
            innerModel: account.innerModel || '',
            model: account.model || '',
            firmware: account.firmware || '',
          } : null,
          timezone: account ? {
            globalTimeZone: account.globalTimeZone,
            globalTimeZoneV2: account.globalTimeZoneV2,
            language: account.language,
          } : null,
          waterSwitch: account ? account.waterSwitch : null,
          waterInterval: account ? account.waterInterval : null,
          waterAlarm: account ? account.waterAlarm : null,
          powerLowProtectSwitch: account ? account.powerLowProtectSwitch : null,
          locationAlertSwitch: account ? account.locationAlertSwitch : null,
          interactionCallSwitch: account ? account.interactionCallSwitch : null,
        });
      }
      if (parts[4] === 'time') {
        if (req.method === 'POST') {
          const b = await readBody(req);
          const type = Number(b.type) === 1 ? 1 : 0;
          if (!b.startTime || !b.endTime) throw new Error('请填写开始与结束时间');
          if (type === 1) await requireCap(id, MODULES.sleepMode, '睡眠模式');
          ensure(await api.addTimeManage(id, {
            name: b.name || (type === 1 ? '睡眠模式' : '定时开关机'),
            type,
            startTime: clock(b.startTime),
            endTime: clock(b.endTime),
            classWeek: b.classWeek == null || b.classWeek === '' ? 31 : Number(b.classWeek),
            switchStatus: 1,
          }));
          return ok(res, { result: true });
        }
        if (req.method === 'PUT') {
          const b = await readBody(req);
          if (!b.id) throw new Error('缺少时段 ID');
          const type = Number(b.type) === 1 ? 1 : 0;
          if (type === 1) await requireCap(id, MODULES.sleepMode, '睡眠模式');
          const list = (await safe(() => api.getTimeManageList(id, type))) || [];
          const cur = list.find((x) => String(x.id) === String(b.id));
          if (!cur) throw new Error('时段不存在');
          const next = Object.assign({}, cur, {
            name: b.name || cur.name,
            startTime: b.startTime ? clock(b.startTime) : cur.startTime,
            endTime: b.endTime ? clock(b.endTime) : cur.endTime,
            classWeek: b.classWeek == null || b.classWeek === '' ? cur.classWeek : Number(b.classWeek),
            switchStatus: b.switchStatus == null ? cur.switchStatus : Number(b.switchStatus),
          });
          ensure(await api.updateTimeManage(next));
          return ok(res, { result: true });
        }
        if (req.method === 'DELETE' && parts[5]) {
          const type = Number(query.get('type')) === 1 ? 1 : 0;
          if (type === 1) await requireCap(id, MODULES.sleepMode, '睡眠模式');
          ensure(await api.deleteTimeManage(id, decodeURIComponent(parts[5]), type));
          return ok(res, { result: true });
        }
        throw new Error('不支持的方法');
      }
      if (parts[4] === 'classmode') {
        if (req.method === 'POST' && parts[5] === 'add') {
          const b = await readBody(req);
          await requireCap(id, MODULES.multiClassMode, '多时段上课禁用');
          const periods = parsePeriods(b.startTime, b.endTime);
          if (!periods.length) throw new Error('请填写开始与结束时间');
          ensure(await api.addClassMode(id, {
            title: b.title || '上课禁用',
            classWeek: b.classWeek == null || b.classWeek === '' ? 31 : Number(b.classWeek),
            periods,
            holidaySwitch: b.holidaySwitch === true || b.holidaySwitch === '1',
          }));
          return ok(res, { result: true });
        }
        if (req.method === 'PUT' && parts[5]) {
          const b = await readBody(req);
          await requireCap(id, MODULES.multiClassMode, '多时段上课禁用');
          const className = decodeURIComponent(parts[5]);
          const list = (await safe(() => api.getClassModes(id))) || [];
          const cur = list.find((x) => String(x.classId) === className || String(x.id) === className);
          if (!cur) throw new Error('时段不存在');
          const next = {};
          ['classId', 'classWeek', 'createTime', 'holidaySwitch', 'id', 'timePeriod', 'title', 'type', 'watchId']
            .forEach((k) => { if (cur[k] !== undefined && cur[k] !== null) next[k] = cur[k]; });
          if (b.title) next.title = b.title;
          if (b.classWeek != null && b.classWeek !== '') next.classWeek = Number(b.classWeek);
          if (b.startTime && b.endTime) next.timePeriod = JSON.stringify(parsePeriods(b.startTime, b.endTime));
          if (b.classSwitch != null) next.classSwitch = Number(b.classSwitch);
          next.tempSwitch = 0;
          ensure(await api.updateClassMode(next));
          return ok(res, { result: true });
        }
        if (req.method === 'DELETE' && parts[5]) {
          await requireCap(id, MODULES.multiClassMode, '多时段上课禁用');
          ensure(await api.deleteClassMode(decodeURIComponent(parts[5])));
          return ok(res, { result: true });
        }
      }
      if (req.method === 'POST' && parts[4] === 'classmode') {
        const b = await readBody(req);
        ensure(await api.setClassDisabled(id, !!b.disabled));
        return ok(res, { result: true });
      }
      if (req.method === 'POST' && parts[4] === 'disablemode') {
        const b = await readBody(req);
        ensure(await api.updateDisableModeSetting(id, {
          classModeWeichat: Number(b.classModeWeichat),
          classModeCall: Number(b.classModeCall),
          sleepModeWeichat: Number(b.sleepModeWeichat),
          sleepModeCall: Number(b.sleepModeCall),
          enduranceWeichat: Number(b.enduranceWeichat),
          enduranceCall: Number(b.enduranceCall),
        }));
        return ok(res, { result: true });
      }
      if (req.method === 'POST' && parts[4] === 'endurance') {
        const b = await readBody(req);
        if (b.enduranceType != null) ensure(await api.changeEndurance(id, b.enduranceType));
        if (b.autoSwitch != null || b.threshold != null || b.smartPowerSaveSwitch != null) {
          const cur = (await safe(() => api.getEndurance(id))) || {};
          ensure(await api.updateEnduranceSetting(id, {
            autoSwitch: b.autoSwitch != null ? Number(b.autoSwitch) : cur.autoSwitch,
            threshold: b.threshold != null ? Number(b.threshold) : cur.threshold,
            smartPowerSaveSwitch: b.smartPowerSaveSwitch != null ? Number(b.smartPowerSaveSwitch) : cur.smartPowerSaveSwitch,
          }));
        }
        return ok(res, { result: true });
      }
      if (req.method === 'POST' && parts[4] === 'systemmode') {
        const b = await readBody(req);
        ensure(await api.switchSystemMode(id, Number(b.status) === 1 ? 1 : 0));
        return ok(res, { result: true });
      }
      if (req.method === 'POST' && parts[4] === 'beforeschool') {
        const b = await readBody(req);
        ensure(await api.updateBeforeSchool(id, b.status ? 1 : 0));
        return ok(res, { result: true });
      }
      // 提醒与通话开关: 这几个字段只能整对象提交(PUT /watchaccount)
      if (req.method === 'POST' && parts[4] === 'watchswitch') {
        const b = await readBody(req);
        const allow = ['waterSwitch', 'waterAlarm', 'waterInterval', 'powerLowProtectSwitch', 'locationAlertSwitch', 'interactionCallSwitch'];
        const patch = {};
        allow.forEach((k) => {
          if (b[k] !== undefined && b[k] !== null && b[k] !== '') patch[k] = Number(b[k]);
        });
        if (!Object.keys(patch).length) throw new Error('没有需要修改的字段');
        ensure(await api.updateWatchAccount(id, patch));
        return ok(res, { result: true, patch });
      }
      if (req.method === 'POST' && parts[4] === 'receivetype') {
        const b = await readBody(req);
        ensure(await api.updateReceiveType(id, Number(b.receiveType), Number(b.isDisplayAll)));
        return ok(res, { result: true });
      }
      if (req.method === 'POST' && parts[4] === 'flow') {
        const b = await readBody(req);
        await requireCap(id, MODULES.dataFlow, '流量限制');
        ensure(await api.setDataFlowLimit(id, Number(b.stream)));
        return ok(res, { result: true });
      }
      if (req.method === 'POST' && parts[4] === 'language') {
        const b = await readBody(req);
        if (!b.language) throw new Error('请选择语言');
        await requireCap(id, MODULES.watchLanguage, '手表语言');
        ensure(await api.setWatchLanguage(id, String(b.language)));
        return ok(res, { result: true });
      }
      if (req.method === 'POST' && parts[4] === 'timezone') {
        const b = await readBody(req);
        const key = String(b.zoneKey || '').trim();
        if (!key) throw new Error('请填写时区标识');
        await requireCap(id, [MODULES.timeZoneNew, MODULES.timeZone], '时区设置');
        const list = (await safe(() => api.getGlobalTimeZones())) || [];
        const hit = list.find((x) => x.k === key);
        if (!hit) throw new Error('时区标识不存在: ' + key);
        ensure(await api.setWatchTimeZone(id, hit.gmt || '', hit.k));
        return ok(res, { result: true });
      }
      if (req.method === 'POST' && parts[4] === 'chargealert') {
        const b = await readBody(req);
        const u = unwrap(await api.updateChargeAlertSwitch(b.chargeSwitch ? 1 : 0));
        if (u.code !== '000001' && u.code !== '000058') throw new Error(`[${u.code}] ${u.desc || '请求失败'}`);
        return ok(res, { result: true, changed: u.code === '000001' });
      }
      if (req.method === 'POST' && parts[4] === 'volume') {
        const b = await readBody(req);
        ensure(await api.updateVolume(id, {
          type: 0,
          soundMode: Number(b.soundMode || 0),
          disableMode: Number(b.disableMode || 0),
          soundLevel: b.soundLevel === '' || b.soundLevel == null ? null : Number(b.soundLevel),
          totalLevel: b.totalLevel === '' || b.totalLevel == null ? null : Number(b.totalLevel),
          modeDefault: b.modeDefault || undefined,
        }));
        return ok(res, { result: true });
      }
      throw new Error('不支持的方法');
    }

    if (action === 'autocall') {
      const list = (await safe(() => api.getContacts(id))) || [];
      const contacts = list
        .filter((x) => x.id && x.autoCall != null && Number(x.type) !== 6)
        .map((x) => ({
          id: x.id,
          name: x.salutation || x.name || x.mobileNumber || '-',
          number: x.mobileNumber || '',
          shortNumber: x.shortNumber || '',
          type: x.type,
          autoCall: Number(x.autoCall) === 1,
        }));
      if (req.method === 'GET') return ok(res, { contacts });
      if (req.method === 'POST') {
        const b = await readBody(req);
        await requireCap(id, MODULES.autoCall, '自动接听授权');
        const target = list.find((x) => String(x.id) === String(b.id));
        if (!target) throw new Error('联系人不存在');
        ensure(await api.updateAutoCallList(id, [{
          id: target.id,
          mobileNumber: target.mobileNumber,
          shortNumber: target.shortNumber,
          type: target.type,
          autoCall: b.autoCall ? 1 : 0,
        }]));
        return ok(res, { result: true });
      }
      throw new Error('不支持的方法');
    }

    if (action === 'lost') {
      if (req.method === 'POST' && !parts[4]) {
        const b = await readBody(req);
        const enabled = !!b.enabled;
        ensure(await api.setLossSwitch(id, enabled));
        cache = { at: 0, list: [] };
        return ok(res, { result: true, lossSwitch: enabled ? 1 : 0 });
      }
      if (parts[4] === 'photos' && req.method === 'GET') {
        const raw = ensure(await api.getLostPhotos(id));
        const list = Array.isArray(raw) ? raw : ((raw && (raw.photos || raw.list || raw.pictureList || raw.data)) || []);
        const pick = (p) => {
          const urlKeys = ['url', 'picUrl', 'pictureUrl', 'photoUrl', 'imageUrl', 'downloadUrl', 'storeAddr', 'fileUrl'];
          for (const k of urlKeys) {
            const v = p[k];
            if (typeof v === 'string' && v) return /^https?:/i.test(v) ? { url: v } : { key: v };
          }
          const keyKeys = ['key', 'fileKey', 'picKey', 'pictureKey', 'resourceKey', 'resoureKey'];
          for (const k of keyKeys) {
            if (typeof p[k] === 'string' && p[k]) return { key: p[k] };
          }
          return {};
        };
        const place = (p) => {
          const l = p.location || p.pictureLocation || p.netLostPictureLocation;
          if (typeof l === 'string') return l;
          if (l && typeof l === 'object') {
            return [l.province, l.city, l.region, l.descForStrategy || l.address || l.desc].filter(Boolean).join(' ');
          }
          return p.address || '';
        };
        const keys = [];
        const picked = list.map((p) => {
          const x = pick(p || {});
          if (x.key && keys.indexOf(x.key) < 0) keys.push(x.key);
          return x;
        });
        const urlMap = {};
        if (keys.length) {
          const urls = await safe(() => api.getFileUrls(keys, 1));
          if (Array.isArray(urls)) keys.forEach((k, i) => { urlMap[k] = urls[i] || ''; });
        }
        const photos = list.map((p, i) => ({
          id: (p && p.id) || '',
          url: picked[i].url || urlMap[picked[i].key] || '',
          location: place(p || {}),
          createTime: p && (p.createTime || p.pictureTime || p.uploadTime || p.takePhotoTime || p.time),
        })).filter((p) => p.url);
        return ok(res, { photos });
      }
      if (parts[4] === 'wifi' && req.method === 'GET') {
        const raw = ensure(await api.getLostWifi(id));
        const list = Array.isArray(raw) ? raw : ((raw && (raw.wifiList || raw.list || raw.data)) || []);
        const wifi = list.map((x) => (typeof x === 'string'
          ? { name: x }
          : {
            name: x.ssid || x.wifiName || x.name || '',
            signal: x.signal != null ? x.signal : (x.signalth != null ? x.signalth : (x.rssi != null ? x.rssi : (x.level || 0))),
            mac: x.mac || x.bssid || '',
          }));
        let meta = null;
        if (!wifi.length) {
          const loc = (await safe(() => api.getWatchLocation(id))) || {};
          meta = { wifiCount: loc.wifiCount, reportTime: loc.createTime || null };
        }
        return ok(res, { wifi, meta });
      }
      if (parts[4] === 'message') {
        if (req.method === 'GET') {
          const raw = ensure(await api.getLostMessage(id));
          const message = typeof raw === 'string' ? raw : ((raw && (raw.message || raw.content || raw.leaveMessage)) || '');
          return ok(res, { message });
        }
        if (req.method === 'POST') {
          const b = await readBody(req);
          const message = String(b.message || '').slice(0, 500);
          if (!message) throw new Error('留言不能为空');
          ensure(await api.setLostMessage(id, message));
          return ok(res, { result: true });
        }
      }
      if (parts[4] === 'sound' && req.method === 'POST') {
        const acc = (await safe(() => api.getWatchAccount(id))) || {};
        if (Number(acc.lossSwitch) !== 1) throw new Error('请先开启丢表模式再响铃');
        const b = await readBody(req);
        ensure(await api.playLostSound(id, b.action === 'stop'));
        return ok(res, { result: true });
      }
      throw new Error('不支持的操作');
    }

    if (action === 'apps') {
      const storeSwitch = await safe(() => api.getStoreSwitch(id));
      const installed = (await safe(() => api.getUserApps(id))) || [];
      const account = (await safe(() => api.getWatchAccount(id))) || {};
      const catalog = (await safe(() => api.getStoreApps(id, account.model, account.firmware))) || [];
      const byPkg = {};
      catalog.forEach((a) => { if (a && a.packageName) byPkg[a.packageName] = a; });
      const apps = installed.map((x) => {
        const c = byPkg[x.packageName] || {};
        return Object.assign({}, c, x, {
          name: c.name || x.name || x.packageName,
          icon: c.icon || x.icon || '',
          versionName: c.versionName || '',
          size: c.size || 0,
        });
      });
      const model = account.innerModel || account.model || '';
      const levels = await safe(() => api.getAllAppLevels());
      const duration = await safe(() => api.getDurationSetting(id, model));
      const todayUse = await safe(() => api.getTodayUse(id, model));
      const report = await safe(() => api.getReportSwitch(id));
      return ok(res, { storeSwitch, apps, levels, duration, todayUse, report });
    }

    if (action === 'appstore') {
      if (req.method === 'GET') {
        const account = (await safe(() => api.getWatchAccount(id))) || {};
        const model = account.innerModel || account.model || '';
        const storeSwitch = await safe(() => api.getStoreSwitch(id));
        const levels = await safe(() => api.getAllAppLevels());
        const duration = await safe(() => api.getDurationSetting(id, model));
        const todayUse = await safe(() => api.getTodayUse(id, model));
        const report = await safe(() => api.getReportSwitch(id));
        const authorities = model ? await safe(() => api.getAppAuthorities({ watchId: id, model, firmware: account.firmware || '' })) : null;
        return ok(res, { storeSwitch, levels, duration, todayUse, report, authorities, model });
      }
      if (req.method === 'POST' && parts[4] === 'store') {
        const b = await readBody(req);
        ensure(await api.updateStoreSwitch(id, {
          autoUpdateSwitch: b.autoUpdateSwitch,
          downChannelSwitch: b.downChannelSwitch,
          watchAllowSwitch: b.watchAllowSwitch,
          allowDownloadSwitch: b.allowDownloadSwitch,
          watchAuthoriseSwitch: b.watchAuthoriseSwitch,
          userAppLevel: b.userAppLevel,
          personalRecommend: b.personalRecommend,
        }));
        return ok(res, { result: true });
      }
      if (req.method === 'POST' && parts[4] === 'duration') {
        const b = await readBody(req);
        ensure(await api.updateDurationSetting(id, {
          isOpen: Number(b.isOpen) ? 1 : 0,
          totalDuration: Number(b.totalDuration),
          remindSwitch: Number(b.remindSwitch) ? 1 : 0,
          remindDuration: Number(b.remindDuration),
          watchVersionType: 0,
        }));
        return ok(res, { result: true });
      }
      if (req.method === 'POST' && parts[4] === 'report') {
        const b = await readBody(req);
        ensure(await api.updateReportSwitch(id, b.reportSwitch, b.nickname));
        return ok(res, { result: true });
      }
      throw new Error('不支持的方法');
    }

    if (action === 'chatcontrol') {
      const PRIVACY_IDS = [2764, 2763, 2905, 3422, 2665, 2367, 3185, 3917, 2368, 2366, 2369, 2370, 2917];
      if (req.method === 'GET') {
        const parentAudit = await safe(() => api.getParentAuditSwitch(id));
        const subs = await safe(() => api.getSubSwitches(id));
        const privacy = await safe(() => api.getPrivacyItems(id, PRIVACY_IDS));
        return ok(res, { parentAudit, subs, privacy });
      }
      if (req.method === 'POST' && parts[4] === 'parentaudit') {
        const b = await readBody(req);
        ensure(await api.setParentAuditSwitch(id, b.v ? 1 : 0));
        return ok(res, { result: true });
      }
      // 只能改 status，不认识的 id 服务端会自己拒掉。
      if (req.method === 'POST' && parts[4] === 'privacy') {
        const b = await readBody(req);
        const sid = Number(b.switchId);
        if (!sid) throw new Error('缺少 switchId');
        ensure(await api.updatePrivacyItem(sid, b.status ? 1 : 0));
        return ok(res, { result: true, switchId: sid, status: b.status ? 1 : 0 });
      }
      throw new Error('不支持的方法');
    }

    if (action === 'wifi') {
      await requireCap(id, MODULES.wifi, 'WiFi 设置');
      const list = await safe(() => api.getWatchWifiList(id));
      const max = await safe(() => api.getWatchWifiMax());
      return ok(res, { list, max });
    }

    if (action === 'alarms') {
      if (req.method === 'GET') return ok(res, { alarms: ensure(await api.getAlarms(id)) });
      if (req.method === 'POST' && parts.length === 4) {
        const b = await readBody(req);
        const hours = Number(b.hours);
        const minutes = Number(b.minutes);
        if (!(hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59)) throw new Error('时间不正确');
        ensure(await api.addAlarm({
          watchId: id,
          mobileId: cfg.mobileId,
          title: String(b.title || '闹钟'),
          hours,
          minutes,
          weeks: Number(b.weeks || 127),
          status: 1,
          soundSwitch: 1,
          vibrationSwitch: 1,
          display: 1,
          weatherAlarmSwitch: 0,
        }));
        return ok(res, { result: true });
      }
      if (req.method === 'POST' && parts[5] === 'toggle') {
        const list = ensure(await api.getAlarms(id)) || [];
        const alarm = list.find((x) => String(x.id) === String(parts[4]));
        if (!alarm) throw new Error('闹钟不存在');
        const next = Object.assign({}, alarm, { status: Number(alarm.status) === 1 ? 0 : 1 });
        ensure(await api.updateAlarm(next));
        return ok(res, { result: true });
      }
      if (req.method === 'DELETE' && parts[4]) {
        ensure(await api.deleteAlarm(decodeURIComponent(parts[4])));
        return ok(res, { result: true });
      }
      throw new Error('不支持的方法');
    }

    if (action === 'hidden') {
      const baseState = await safe(() => api.getBaseState(id));
      const shutdown = await safe(() => api.getShutdownStatus(id));
      const shutdownLocations = await safe(() => api.getShutdownLocations(id));
      const markAreas = await safe(() => api.getMarkAreas(id));
      const accessibility = await safe(() => api.getAccessibility(id));
      const authorizes = await safe(() => api.getAuthorizes(id));
      const notices = await safe(() => api.getNoticeNew());
      const disableMode = await safe(() => api.getDisableModeSetting(id));
      const noticeContent = await safe(() => api.getNoticeContent(id));
      const whiteApps = await safe(() => api.getFuncWhiteApp(id));
      const beforeSchool = await safe(() => api.getBeforeSchool(id));
      const baiduNetdisk = await safe(() => api.getBaiduNetdisk(id));
      const autoCall = await safe(() => api.getAutoCallSwitch(id));
      const userAgreement = await safe(() => api.getUserAgreement());
      const systemMode = await safe(() => api.getSystemMode(id));
      const receiveType = await safe(() => api.getReceiveType(id));
      const watchAccount = await safe(() => api.getWatchAccount(id));
      const bindNumber = watchAccount && watchAccount.bindNumber;
      const nfcPending = bindNumber ? await safe(() => api.getNfcPendingCards(id, bindNumber)) : null;
      const nfcCards = bindNumber ? await safe(() => api.getNfcCards(id, bindNumber)) : null;
      return ok(res, {
        baseState, shutdown, shutdownLocations, markAreas, accessibility, authorizes, notices,
        disableMode, noticeContent, whiteApps, beforeSchool, baiduNetdisk, autoCall, userAgreement,
        systemMode, receiveType, nfcPending, nfcCards,
      });
    }

    if (action === 'friends') {
      if (req.method === 'GET') {
        const friends = await withFriendAvatars(ensure(await api.getWatchFriends(id)) || []);
        return ok(res, { friends });
      }
      if (req.method === 'DELETE' && parts[4]) {
        ensure(await api.deleteWatchFriend(decodeURIComponent(parts[4])));
        return ok(res, { result: true });
      }
      throw new Error('不支持的方法');
    }

    // ===== 加好友口令 =====
    if (action === 'genius') {
      const config = await safe(() => api.getGeniusConfig());
      const account = await safe(() => api.getGeniusAccount(id));
      const geniusNumber = (account && account.geniusNumber) || '';
      let command = null;
      if (geniusNumber) {
        const r = await api.getGeniusCommand(id, geniusNumber);
        if (r.json && r.json.code === '000001') command = r.json.data;
      }
      return ok(res, { config, geniusNumber, command });
    }

    if (action === 'profile') {
      if (req.method === 'GET') return ok(res, { account: ensure(await api.getWatchAccount(id)) });
      if (req.method === 'POST') {
        const b = await readBody(req);
        let changed = false;
        if (b.name) { ensure(await api.updateBabyName(id, String(b.name))); changed = true; }
        if (b.realName) { ensure(await api.updateBabyRealName(id, String(b.realName))); changed = true; }

        const attrs = {};
        if (b.birthday) {
          const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(b.birthday));
          if (!m) throw new Error('生日格式应为 YYYY-MM-DD');
          attrs.birthday = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
        }
        if (b.height !== '' && b.height != null) attrs.height = Number(b.height);
        if (b.weight !== '' && b.weight != null) attrs.doubleWeight = Number(b.weight);
        if (b.gender !== '' && b.gender != null) attrs.gender = Number(b.gender);
        if (b.grade !== '' && b.grade != null) attrs.grade = Number(b.grade);
        if (b.classes !== '' && b.classes != null) attrs.classes = Number(b.classes);
        if (Object.keys(attrs).length) { ensure(await api.updateWatchAttributes(id, attrs)); changed = true; }

        if (!changed) throw new Error('没有需要保存的字段');
        cache.at = 0;
        return ok(res, { result: true });
      }
      throw new Error('不支持的方法');
    }

    if (action === 'autoagree') {
      if (req.method === 'GET') return ok(res, { enabled: (cfg.autoAgreeWatchIds || []).includes(id) });
      if (req.method === 'POST') {
        const b = await readBody(req);
        const set = new Set(cfg.autoAgreeWatchIds || []);
        if (b.enabled) set.add(id); else set.delete(id);
        cfg.autoAgreeWatchIds = Array.from(set);
        device.save(cfg);
        if (b.enabled) await ensureIM().catch(() => {});
        return ok(res, { enabled: !!b.enabled });
      }
      throw new Error('不支持的方法');
    }

    // ===== 解绑 =====
    if (action === 'unbind' && req.method === 'POST') {
      const b = await readBody(req);
      const relationId = String(b.relationId || '');
      if (!relationId) throw new Error('缺少关系 ID');
      ensure(await api.unbind(relationId));
      cache.at = 0;
      invalidateChatTargets();
      return ok(res, { result: true });
    }

    throw new Error('接口不存在');
  }

  const server = http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: '请求地址不合法' });
    }
    const parts = url.pathname.split('/').filter(Boolean);

    // 请求日志: 静态资源(字体/表情图)只在 debug 级别打印, 避免刷屏
    const t0 = Date.now();
    res.on('finish', () => {
      const ms = Date.now() - t0;
      if (url.pathname === '/api/logs/stream') return;
      if (parts[0] === 'assets') {
        if (log.isEnabled('debug')) log.request(req.method, url.pathname, res.statusCode, ms, res._bytes);
        return;
      }
      log.request(req.method, url.pathname, res.statusCode, ms, res._bytes, res._failed);
    });

    try {
      if (url.pathname === '/sw' || url.pathname === '/sw.js') {
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'CDN-Cache-Control': 'no-store',
          'Cloudflare-CDN-Cache-Control': 'no-store',
        });
        return res.end([
          "const CACHE = 'jz-shell-v4';",
          "self.addEventListener('install', (e) => {",
          "  self.skipWaiting();",
          "  e.waitUntil(caches.open(CACHE).then((c) => c.add('/')).catch(() => {}));",
          '});',
          "self.addEventListener('activate', (e) => {",
          '  e.waitUntil((async () => {',
          '    const keys = await caches.keys();',
          '    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));',
          '    await self.clients.claim();',
          '  })());',
          '});',
          "self.addEventListener('fetch', (e) => {",
          '  const req = e.request;',
          "  if (req.method !== 'GET') return;",
          '  const url = new URL(req.url);',
          '  if (url.origin !== self.location.origin) return;',
          "  if (url.pathname === '/') {",
          '    e.respondWith((async () => {',
          '      const cache = await caches.open(CACHE);',
          '      try {',
          "        const net = await fetch(req, { cache: 'no-store' });",
          '        if (net && net.ok) { cache.put(req, net.clone()); return net; }',
          '        return (await cache.match(req)) || net || Response.error();',
          '      } catch (err) {',
          '        return (await cache.match(req)) || Response.error();',
          '      }',
          '    })());',
          '    return;',
          '  }',
          '  if (/^\\/assets\\/(app\\.[0-9a-f]+\\.(js|css)|icon\\.png|icon-180\\.png|node-mascot\\.svg)$/.test(url.pathname)) {',
          '    e.respondWith((async () => {',
          '      const cache = await caches.open(CACHE);',
          '      const hit = await cache.match(req);',
          '      if (hit) return hit;',
          '      const r = await fetch(req).catch(() => null);',
          '      if (r && r.ok) cache.put(req, r.clone());',
          '      return r || Response.error();',
          '    })());',
          '  }',
          '});',
        ].join('\n'));
      }

      if (url.pathname === '/fresh') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end([
          '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
          '<title>正在更新 JZClient…</title>',
          '<div style="font:16px/1.6 system-ui;padding:48px 24px;text-align:center">正在清理旧版本缓存…</div>',
          '<script>(async function(){',
          'try { var rs=await navigator.serviceWorker.getRegistrations(); await Promise.all(rs.map(function(r){return r.unregister();})); } catch(e){}',
          'try { var ks=await caches.keys(); await Promise.all(ks.map(function(k){return caches.delete(k);})); } catch(e){}',
          "location.replace('/');",
          '})();</script>',
        ].join(''));
      }

      // 房主（面板令牌）不注册账号，走主实例；注册用户各有一个独立进程 + 独立配置目录，
      const tenantUser = sessionUser(req);
      if (tenantUser && !tenantUser.owner && !/^\/api\/(user|admin|store)(\/|$)/.test(url.pathname)
        && url.pathname !== (adminCfg().path || '/admin') && url.pathname !== ((adminCfg().path || '/admin') + '/')) {
        const t = await tenants.ensure(tenantUser.id, { platformUrl: platformBaseUrl() });
        return proxyTenant(req, res, t);
      }

      const adminPath = adminCfg().path || '/admin';
      if (url.pathname === adminPath || url.pathname === adminPath + '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(ADMIN_PAGE_HTML);
      }

      if (url.pathname === '/captcha-test') {
        const cid = String((cfg.captcha && cfg.captcha.id) || process.env.JZ_CAPTCHA_ID || '');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end([
          '<!doctype html><meta charset="utf-8"><title>captcha test</title>',
          '<body style="background:#222;color:#ddd;font:14px/1.6 sans-serif;padding:16px">',
          '<div id="st">boot</div><div id="cap" style="width:340px;margin-top:12px"></div>',
          '<script>',
          '(function(){var oc=document.createElement.bind(document);document.createElement=function(t){var el=oc(t);',
          'if(String(t).toLowerCase()==="script"){var v="";Object.defineProperty(el,"src",{configurable:true,get:function(){return v},',
          'set:function(x){v=String(x).replace(/^http:\\/\\/(c\\.dun\\.163\\.com|cstaticdun[^/]*)/i,"https://$1");el.setAttribute("src",v)}});}',
          'return el;};})();',
          '</script>',
          '<script src="https://cstaticdun.126.net/load.min.js"></script>',
          '<script>',
          'var st=document.getElementById("st");',
          'function log(m){st.textContent+=" | "+m;}',
          'log("sdk="+typeof window.initNECaptcha+" ver="+(window.initNECaptcha&&window.initNECaptcha.VERSION));',
          'try{',
          'window.initNECaptcha({captchaId:"' + cid + '",element:"#cap",mode:"inline",protocol:"https",width:"320px",lang:"zh-CN",',
          'onVerify:function(e,v){log("VERIFY err="+JSON.stringify(e));},',
          'onClose:function(){log("close");},',
          'onReady:function(){log("ready");}},',
          'function(i){log("LOADED");window.__c=i;try{i.popUp&&i.popUp();}catch(x){log("popUpThrow:"+x.message);}},',
          'function(e){log("ERROR "+JSON.stringify(e));});',
          '}catch(e){log("THROW "+e.message);}',
          'setTimeout(function(){log("t+8s")},8000);',
          '</script>',
        ].join('\n'));
      }

      // 首页: 带 ?token= 时自动种 Cookie 再跳回干净 URL(方便从终端直接点链接进来)
      if (!parts.length) {
        // 云端托管：带 ?ticket= 时验签换 Cookie，令牌本身不出现在 URL 里
        const qticket = url.searchParams.get('ticket');
        if (qticket) {
          if (verifyTicket(qticket)) {
            res.writeHead(302, { 'Set-Cookie': authCookie(), Location: '/' });
            return res.end();
          }
          log.warn('webui', `托管票据校验失败 ip=${clientIp(req)}`);
          res.writeHead(302, { Location: '/?auth=fail' });
          return res.end();
        }

        const qt = url.searchParams.get('token');
        if (qt) {
          if (safeEqual(qt, AUTH_TOKEN)) {
            const keep = url.searchParams.get('autorun') === '1' ? '/?autorun=1' : '/';
            res.writeHead(302, { 'Set-Cookie': authCookie(), Location: keep });
            return res.end();
          }
          log.warn('webui', `URL 令牌错误 ip=${clientIp(req)}`);
          res.writeHead(302, { Location: '/?auth=fail' });
          return res.end();
        }
        return sendHtml(req, res);
      }

      // ===== 令牌接口(免鉴权) =====
      if (parts[0] === 'api' && parts[1] === 'auth') {
        if (parts[2] === 'status') {
          const u = sessionUser(req);
          return sendJson(res, 200, { ok: true, data: { authed: isAuthed(req), email: u ? u.email : '', via: u ? 'user' : '' } });
        }
        // 本机登录页的「一键获取令牌」：只返回令牌，不直接写 Cookie。
        if (parts[2] === 'local-token' && req.method === 'POST') {
          if (!isLocalDirectRequest(req)) {
            return sendJson(res, 403, { ok: false, error: '一键获取令牌仅支持在本机直接打开时使用，请手动输入令牌' });
          }
          res.setHeader('Cache-Control', 'no-store');
          log.info('webui', '本机登录页一键获取令牌');
          return sendJson(res, 200, { ok: true, data: { token: AUTH_TOKEN } });
        }
        // 已登录后在「我的 → 访问令牌」查看，给插件或脚本授权用。
        if (parts[2] === 'token' && req.method === 'GET') {
          if (!isAuthed(req)) {
            return sendJson(res, 401, { ok: false, unauthorized: true, error: '未授权，请先登录面板' });
          }
          res.setHeader('Cache-Control', 'no-store');
          log.info('webui', '已登录用户查看面板访问令牌');
          return sendJson(res, 200, { ok: true, data: { token: AUTH_TOKEN } });
        }
        if (parts[2] === 'login' && req.method === 'POST') {
          const ip = clientIp(req);
          if (authBlocked(ip)) {
            return sendJson(res, 429, { ok: false, error: '令牌错误次数过多，请 10 分钟后再试' });
          }
          const b = await readBody(req);
          if (!safeEqual(String(b.token || '').trim(), AUTH_TOKEN)) {
            noteAuthFail(ip);
            log.warn('webui', `令牌错误 ip=${ip}`);
            await new Promise((r) => setTimeout(r, 400));
            return sendJson(res, 401, { ok: false, error: '令牌不正确' });
          }
          authFails.delete(ip);
          // 面板令牌登录明确切回主实例；清掉旧邮箱会话，避免 sessionUser 抢先覆盖。
          res.setHeader('Set-Cookie', [authCookie(), `${USER_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`]);
          log.info('webui', `令牌验证通过 ip=${ip}`);
          return sendJson(res, 200, { ok: true, data: { authed: true } });
        }
        if (parts[2] === 'logout' && req.method === 'POST') {
          res.setHeader('Set-Cookie', [
            `${AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
            `${USER_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
          ]);
          return sendJson(res, 200, { ok: true, data: { authed: false } });
        }
        return sendJson(res, 404, { ok: false, error: '接口不存在' });
      }

      // 公告后台: 独立密码登录, 不走 WebUI 令牌
      if (parts[0] === 'api' && parts[1] === 'admin') {
        return await handleAdmin(req, res, parts);
      }

      // 注册用户：登录 / 注册 / 设置令牌
      if (parts[0] === 'api' && parts[1] === 'user') {
        return await handleUser(req, res, parts);
      }

      if (parts[0] === 'api' && parts[1] === 'store') {
        return await handleStore(req, res, parts, url.searchParams);
      }

      // 对外 API: 用自己的令牌校验, 不走 WebUI 的 Cookie 鉴权
      if (parts[0] === 'api' && parts[1] === 'ext') {
        return await handleExtApi(req, res, parts, url.searchParams);
      }

      if (parts[0] === 'api' && parts[1] === 'platform') {
        return await handlePlatform(req, res, parts, url.searchParams);
      }

      // 其余 /api 一律要求已持令牌
      if (parts[0] === 'api' && !isAuthed(req)) {
        return sendJson(res, 401, { ok: false, unauthorized: true, error: '未授权，请先输入访问令牌' });
      }

      if (parts[0] === 'assets' && parts[1] === 'fonts' && parts[2]) {
        const name = path.basename(parts[2]);
        const file = path.join(__dirname, 'assets', 'fonts', name);
        if (!fs.existsSync(file)) return send(res, 404, 'text/plain; charset=utf-8', 'Not Found');
        const ftype = /\.woff2$/i.test(name) ? 'font/woff2'
          : /\.woff$/i.test(name) ? 'font/woff'
            : /\.otf$/i.test(name) ? 'font/otf'
              : 'font/ttf';
        const buf = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': ftype, 'Cache-Control': 'public, max-age=604800', 'Content-Length': buf.length });
        return res.end(buf);
      }
      if (parts[0] === 'assets' && parts[1] === 'emoji' && parts[2]) {
        const file = path.join(EMOJI_DIR, path.basename(parts[2]));
        if (!fs.existsSync(file)) return send(res, 404, 'text/plain; charset=utf-8', 'Not Found');
        const buf = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=604800', 'Content-Length': buf.length });
        return res.end(buf);
      }
      if (parts[0] === 'assets' && parts[1] && parts.length === 2) {
        const name = path.basename(parts[1]);
        const file = path.join(__dirname, 'assets', name);
        if (!fs.existsSync(file)) return send(res, 404, 'text/plain; charset=utf-8', 'Not Found');
        const ext = path.extname(name).toLowerCase();
        const type = ext === '.png' ? 'image/png'
          : ext === '.svg' ? 'image/svg+xml'
            : ext === '.ico' ? 'image/x-icon'
              : ext === '.js' ? 'application/javascript; charset=utf-8'
                : ext === '.css' ? 'text/css; charset=utf-8'
                  : ext === '.json' ? 'application/json; charset=utf-8'
                    : 'application/octet-stream';
        const buf = fs.readFileSync(file);
        const hashed = /^app\.[0-9a-f]{10}\.(js|css)$/.test(name);
        const compressible = ext === '.js' || ext === '.css';
        let body = buf;
        const head = {
          'Content-Type': type,
          'Cache-Control': hashed ? 'public, max-age=31536000, immutable'
            : (ext === '.js' ? 'no-cache' : 'public, max-age=604800'),
          'Vary': 'Accept-Encoding',
        };
        if (compressible && acceptsGzip(req)) {
          try {
            body = zlib.gzipSync(buf, { level: 6 });
            head['Content-Encoding'] = 'gzip';
          } catch (e) { body = buf; }
        }
        head['Content-Length'] = body.length;
        res.writeHead(200, head);
        return res.end(body);
      }
      if (parts[0] !== 'api') {
        return send(res, 404, 'text/plain; charset=utf-8', 'Not Found');
      }
      await handleApi(req, res, parts, url.searchParams);
    } catch (e) {
      log.error('webui', `${req.method} ${url.pathname} 失败: ${e && e.message ? e.message : e}`);
      fail(res, e);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  listenPort = ((server.address() || {}).port) || port;
  log.info('webui', `服务已启动 http://${host}:${listenPort}`);
  process.once('exit', () => { try { headless.stop('进程退出'); } catch (e) {  } });

  log.info('webui', `日志级别 ${log.levelName()}（WP_LOG=debug 看请求体细节，WP_LOG=warn 只看告警）`);

  if (cfg.ai && cfg.ai.enabled) {
    const rt = aiRuntime();
    let where = String(rt.baseUrl || '(空)');
    try { where = new URL(where).host || where; } catch (e) {  }
    log.info('ai', `自动回复已启用 地址=${where} 模型=${rt.model || '(默认)'}`
      + ` 方式=${AI_MANAGED ? '托管(' + AI_SOURCE + ')' : '自填'}`);
  }

  await loadChatTargets().catch((e) => {
    log.warn('im', '会话列表拉取失败，收到的手表消息会暂时无法归档: ' + (e && e.message ? e.message : e));
  });

  startImBackground();

  const aiConfigured = !!((cfg.ai && (cfg.ai.sessions || []).length)
    || String((cfg.ai && cfg.ai.baseUrl) || '').trim() || AI_MANAGED);
  if (cfg.ai && cfg.ai.autoStart !== false && aiConfigured) {
    startAiAuto('上次退出时处于开启状态').catch((e) => {
      log.warn('ai', '自动启动失败（不影响其它功能）: ' + (e && e.message ? e.message : e));
    });
  }
  // 对外 API 令牌: 启用状态下确保已生成
  ensureGeniusToken();

  await restartOneBot();

  await refreshBiliScope().catch(() => {});

  await pluginMgr.init().catch((e) => {
    log.warn('plugin', '插件初始化失败: ' + (e && e.message ? e.message : e));
  });

  linkLib.startAutoRefresh(cfg, log);
  mailQueue.start((mail) => accounts.sendMail(mail), 60000);
  // 启动后先把上次没发出去的审核邮件补发一轮
  mailQueue.run((mail) => accounts.sendMail(mail)).catch(() => {});

  return {
    server,
    token: AUTH_TOKEN,
    url: `http://${host}:${port}`,
    onebots,
    // CLI 打印用: 每块表的地址/令牌快照(实例是活的, 这里取一份静态值)
    onebotSummary: () => {
      const out = [];
      onebots.forEach((inst, wid) => {
        const nm = (watchNames || []).find((x) => x.watchId === String(wid)) || {};
        out.push({
          watchId: String(wid),
          name: nm.name || '',
          http: { enabled: inst.http.enabled, running: inst.http.running, port: inst.http.port, token: inst.http.token },
          ws: { enabled: inst.ws.enabled, running: inst.ws.running, port: inst.ws.port, token: inst.ws.token },
          wsClient: {
            enabled: inst.wsClient.enabled, url: inst.wsClient.url,
            connected: inst.wsClient.connected, state: inst.wsClient.state,
          },
        });
      });
      return out;
    },
    close: () => new Promise((resolve) => {
      server.close(async () => {
        try { pluginMgr.closeAll(); } catch (e) {  }
        try { linkLib.stopAutoRefresh(); } catch (e) {  }
        try { mailQueue.stop(); } catch (e) {  }
        for (const inst of onebots.values()) {
          try { await inst.close(); } catch (e) {  }
        }
        onebots = new Map();
        log.setLevel(prevLevel);
        resolve();
      });
    }),
  };
}

module.exports = { startWebUI, chatIdsOf, matchChatKey };
