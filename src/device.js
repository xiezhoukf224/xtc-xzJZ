const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const CONFIG_DIR = process.env.WATCH_HOME
  ? path.resolve(process.env.WATCH_HOME)
  : path.join(os.homedir(), '.watch-parent-cli');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

const DEFAULTS = {
  deviceId: null,
  nDeviceId: null,
  ssoMac: null,
  machineId: null,
  mac: null,
  token: null,
  mobileId: null,
  authId: null,
  userName: null,
  areaCode: '86',
  ssoRsaKey: null,
  bizRsaKey: null,
  bizDeviceId: null,
  bizMac: null,
  bizMachineId: null,
  registId: null,
  apiHost: null,
  imDeviceId: null,
  imSyncKey: 0,
  imSyncKeys: {},
  imAccountId: null,
  watchStatus: {},
  autoAgreeWatchIds: [],
  // 网易易盾滑块配置（小天才发短信验证码前必须过人机验证）。
  // id 需要从官方 App 抓包得到（cstaticdun.126.net 的 URL 里），也可用环境变量 JZ_CAPTCHA_ID 覆盖。
  captcha: { id: '', param: 'validate' },
  webui: {
    port: 8787,          // WebUI 监听端口    host: '0.0.0.0',     // 默认允许局域网访问(接口需访问令牌)
    token: '',           // 访问令牌, 为空时首次启动自动生成并写回
  },
  // OneBot v11 桥接的**公共行为**设置。端口/令牌/会话范围都是按手表分开的,
  onebot: {
    heartbeat: 30,
    qqCompat: true,
  },
  ai: {
    baseUrl: '',
    apiKey: '',
    model: 'gpt-4o-mini',
    temperature: 0.7,
    trigger: 'auto',
    keywords: [],
    keywordsMode: 'auto',
    // 上次是否在运行。以前这个状态只在内存里, 重启服务就变回停止, 看着像功能坏了
    autoStart: true,
    timeoutMs: 120000,
    // 0 = 不传 max_tokens, 交给上游默认
    maxTokens: 0,
    systemPrompt: '你是一个家长端聊天助手。请用简短、口语化的中文回复，不要使用表情符号。',
    vision: true,
    visionMaxBytes: 4 * 1024 * 1024,
    // 只在「这条消息带图」时追加到系统提示词后面，用来告诉模型怎么看待图片
    visionPrompt: '用户发来的是图片，请直接看图回答，不要复述图片的描述文字。',
    sessions: [],
  },
  // 每块表一套自己的端口/令牌, 各自只推自己那块表的会话。port=0 表示自动分配(见 webui.js)
  onebotWatches: {},
  // 按手表分开的对外 API 令牌: watchId -> { enabled, token }。令牌即身份, 只能操作对应的那块表
  extApi: {},
  biliBots: {},
  // 不填只能拿到热门的前 3 条评论, 填了才能翻页拿全
  biliComment: {
    sessdata: '',
    maxComments: 60,
    maxHeight: 12000,
  },
  // 禁用名单必须在主配置里：插件被卸载后目录没了，但「我禁过它」这件事要留住
  plugins: {
    enabled: true,
    disabled: [],
    managed: [],
  },
  links: {
    auto: true,
  },
};

// 优化/修复：anjianhe —— 新增 keywordsMode / autoStart / timeoutMs / maxTokens 四个字段，
function normalizeAi(raw) {
  const d = DEFAULTS.ai;
  const r = raw && typeof raw === 'object' ? raw : {};
  const num = (v, min, max, def) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
  };
  // 字符串必须拆开而不是丢掉 —— 直接给空数组等于「升级后关键词全没了」，
  const kwList = Array.isArray(r.keywords)
    ? r.keywords
    : (typeof r.keywords === 'string' ? r.keywords.split(/[,，、;；|/\n\r\t\s]+/) : []);
  const keywords = kwList.map((x) => String(x == null ? '' : x).trim()).filter(Boolean);
  const sessions = Array.isArray(r.sessions)
    ? r.sessions.filter((s) => s && typeof s === 'object' && (s.type === 'group' || s.type === 'single'))
      .map((s) => {
        const out = { key: String(s.key || ''), type: s.type, name: String(s.name || '') };
        if (s.type === 'group') {
          if (s.dialogId != null && s.dialogId !== '') out.dialogId = s.dialogId;
        } else if (s.receiverId != null && s.receiverId !== '') {
          out.receiverId = s.receiverId;
        }
        return out;
      })
    : [];
  const mode = String(r.keywordsMode || '').trim();
  return {
    baseUrl: String(r.baseUrl || '').trim().replace(/\/+$/, ''),
    apiKey: String(r.apiKey || ''),
    model: String(r.model || d.model).trim() || d.model,
    temperature: num(r.temperature, 0, 2, d.temperature),
    trigger: r.trigger === 'keyword' ? 'keyword' : 'auto',
    keywords,
    keywordsMode: ['auto', 'prefix', 'contains'].indexOf(mode) >= 0 ? mode : d.keywordsMode,
    autoStart: r.autoStart !== false,
    timeoutMs: num(r.timeoutMs, 5000, 600000, d.timeoutMs),
    maxTokens: num(r.maxTokens, 0, 32000, d.maxTokens),
    systemPrompt: r.systemPrompt == null ? d.systemPrompt : String(r.systemPrompt),
    vision: r.vision !== false,
    visionMaxBytes: num(r.visionMaxBytes, 256 * 1024, 5 * 1024 * 1024, d.visionMaxBytes),
    visionPrompt: r.visionPrompt == null ? d.visionPrompt : String(r.visionPrompt),
    sessions,
  };
}

function onebotWatchDefaults() {
  return {
    enabled: false,
    http: { enabled: true, host: '0.0.0.0', port: 0, token: '' },
    ws: { enabled: true, host: '0.0.0.0', port: 0, token: '' },
    wsClient: { enabled: false, url: '', token: '', reconnect: 5 },
    targets: [],
  };
}

function normalizeOnebotWatch(raw) {
  const d = onebotWatchDefaults();
  const r = raw && typeof raw === 'object' ? raw : {};
  return Object.assign({}, d, r, {
    http: Object.assign({}, d.http, r.http || {}),
    ws: Object.assign({}, d.ws, r.ws || {}),
    wsClient: Object.assign({}, d.wsClient, r.wsClient || {}),
    targets: Array.isArray(r.targets) ? r.targets.map(String) : [],
  });
}

function normalizeOnebotWatches(raw) {
  const out = {};
  if (raw && typeof raw === 'object') {
    Object.keys(raw).forEach((k) => { out[String(k)] = normalizeOnebotWatch(raw[k]); });
  }
  return out;
}

function normalizeExtApi(raw) {
  const out = {};
  if (raw && typeof raw === 'object') {
    Object.keys(raw).forEach((k) => {
      const v = raw[k] || {};
      out[String(k)] = { enabled: !!v.enabled, token: String(v.token || '') };
    });
  }
  return out;
}

function biliWatchDefaults() {
  return {
    enabled: false,
    targets: [],
    maxDuration: 600,
    maxBytes: 100 * 1024 * 1024,
    maxPerDay: 20,
    commentImage: true,
    searchImage: true,
    callBot: false,
  };
}

function biliInt(v, min, max, def) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  const i = Math.round(n);
  if (i < min) return min;
  if (i > max) return max;
  return i;
}

function normalizeBiliWatch(raw) {
  const d = biliWatchDefaults();
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: !!r.enabled,
    targets: Array.isArray(r.targets) ? r.targets.map(String).filter(Boolean) : [],
    maxDuration: biliInt(r.maxDuration, 0, 7200, d.maxDuration),
    maxBytes: biliInt(r.maxBytes, 0, d.maxBytes, d.maxBytes),
    maxPerDay: biliInt(r.maxPerDay, 0, 999, d.maxPerDay),
    commentImage: r.commentImage !== false,
    searchImage: r.searchImage !== false,
    // 默认开会让用户莫名其妙被接听，必须显式开启）
    callBot: !!r.callBot,
  };
}

function normalizeBiliComment(raw) {
  const d = DEFAULTS.biliComment;
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    sessdata: String(r.sessdata || '').trim(),
    maxComments: biliInt(r.maxComments, 10, 300, d.maxComments),
    maxHeight: biliInt(r.maxHeight, 2000, 20000, d.maxHeight),
  };
}

function normalizeBiliBots(raw) {
  const out = {};
  if (raw && typeof raw === 'object') {
    Object.keys(raw).forEach((k) => { out[String(k)] = normalizeBiliWatch(raw[k]); });
  }
  return out;
}

function normalizePlugins(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: r.enabled !== false,
    disabled: Array.isArray(r.disabled) ? r.disabled.map(String).filter(Boolean) : [],
    managed: Array.isArray(r.managed) ? r.managed.map(String).filter(Boolean) : [],
  };
}

function normalizeLinks(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    auto: r.auto !== false,
  };
}

function normalizeImSyncKeys(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  Object.keys(raw).forEach((key) => {
    const n = Number(raw[key]);
    if (/^\d+$/.test(key) && Number.isSafeInteger(n) && n > 0) out[key] = n;
  });
  return out;
}

function rememberImSyncKey(cfg, accountId, syncKey) {
  if (!cfg) return;
  cfg.imSyncKeys = normalizeImSyncKeys(cfg.imSyncKeys);
  const id = String(accountId == null ? '' : accountId);
  const key = Number(syncKey);
  if (/^\d+$/.test(id) && id !== '0' && Number.isSafeInteger(key) && key >= 0) {
    cfg.imSyncKeys[id] = key;
    cfg.imSyncKey = key;
  }
}

function load() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const cfg = Object.assign({}, DEFAULTS, JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')));
      cfg.ai = normalizeAi(cfg.ai);
      cfg.webui = Object.assign({}, DEFAULTS.webui, cfg.webui || {});
      cfg.captcha = Object.assign({}, DEFAULTS.captcha, cfg.captcha || {});
      // 现在只有按手表的实例了, 但直接丢掉会让老用户已经接好的端口和令牌全废,
      const old = cfg.onebot || {};
      const legacy = (old.enabled || old.http || old.ws || old.wsClient)
        ? { enabled: old.enabled !== false, http: old.http || null, ws: old.ws || null, wsClient: old.wsClient || null }
        : null;
      cfg.onebot = Object.assign({}, DEFAULTS.onebot, old);
      ['enabled', 'http', 'ws', 'wsClient'].forEach((k) => { delete cfg.onebot[k]; });
      delete cfg.geniusApi;
      if (legacy) {
        Object.defineProperty(cfg, 'onebotLegacy', {
          value: legacy, enumerable: false, configurable: true, writable: true,
        });
      }
      cfg.onebotWatches = normalizeOnebotWatches(cfg.onebotWatches);
      cfg.extApi = normalizeExtApi(cfg.extApi);
      cfg.biliBots = normalizeBiliBots(cfg.biliBots);
      cfg.biliComment = normalizeBiliComment(cfg.biliComment);
      cfg.plugins = normalizePlugins(cfg.plugins);
      cfg.links = normalizeLinks(cfg.links);
      cfg.imSyncKeys = normalizeImSyncKeys(cfg.imSyncKeys);
      const currentImId = cfg.imAccountId == null ? '' : String(cfg.imAccountId);
      if (currentImId && cfg.imSyncKeys[currentImId] == null && Number(cfg.imSyncKey) > 0) {
        cfg.imSyncKeys[currentImId] = Number(cfg.imSyncKey);
      }
      return cfg;
    }
  } catch (e) {  }
  return Object.assign({}, DEFAULTS, {
    webui: Object.assign({}, DEFAULTS.webui),
    captcha: Object.assign({}, DEFAULTS.captcha),
    onebot: Object.assign({}, DEFAULTS.onebot),
    ai: normalizeAi(null),
    biliComment: Object.assign({}, DEFAULTS.biliComment),
    plugins: normalizePlugins(null),
    links: normalizeLinks(null),
    onebotWatches: {},
    extApi: {},
    biliBots: {},
    imSyncKeys: {},
  });
}

function save(cfg) {
  if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
}

function ensureIdentity(cfg) {
  let changed = false;
  if (!cfg.deviceId) {
    cfg.deviceId = crypto.randomUUID().replace(/-/g, '');
    changed = true;
  }
  if (!cfg.nDeviceId) {
    cfg.nDeviceId = cfg.deviceId;
    changed = true;
  }
  if (!cfg.machineId) {
    cfg.machineId = crypto.randomUUID().replace(/-/g, '').substring(0, 16);
    changed = true;
  }
  if (!cfg.ssoMac) {
    cfg.ssoMac = crypto.randomBytes(16).toString('hex');
    changed = true;
  }
  if (!cfg.mac) {
    const b = crypto.randomBytes(6);
    b[0] = (b[0] & 0xfc) | 0x02;
    cfg.mac = Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join(':').toUpperCase();
    changed = true;
  }
  if (!cfg.imDeviceId) {
    cfg.imDeviceId = crypto.randomUUID().replace(/-/g, '').toUpperCase();
    changed = true;
  }
  if (changed) save(cfg);
  return cfg;
}

module.exports = {
  load, save, ensureIdentity, CONFIG_FILE,
  onebotWatchDefaults, normalizeOnebotWatch, normalizeExtApi,
  biliWatchDefaults, normalizeBiliWatch, normalizeBiliBots, normalizeBiliComment,
  normalizePlugins, normalizeLinks, normalizeAi, normalizeImSyncKeys, rememberImSyncKey,
};
