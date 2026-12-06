// 也不会悄悄读到 ~/.watch-parent-cli/config.json 里的登录令牌。
// 真要跑不可信代码得用独立进程 + 权限隔离。文档里也这么写。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const zip = require('./zip');
const log = require('./logger');

const INSTANCE_DIR = process.env.WATCH_HOME
  ? path.resolve(process.env.WATCH_HOME)
  : path.join(os.homedir(), '.watch-parent-cli');
const USER_DIR = path.join(INSTANCE_DIR, 'plugins');
const BUILTIN_DIR = path.join(__dirname, '..', 'plugins');

//   用户不能自己上传 zip，只能装平台插件市场里那些管理员传上去的；
const PLUGIN_MODE = (function () {
  const m = String(process.env.JZ_PLUGIN_MODE || '').trim().toLowerCase();
  return m === 'managed' ? 'managed' : 'full';
})();

const MANAGED_HINT = '云端版不允许自行上传插件：请到云端的「插件市场」里安装，管理员审核过的插件都在那里';

const MANIFEST_NAMES = ['plugin.json', 'manifest.json'];
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;

const T = {
  load: 8000,
  hook: 8000,
  request: 20000,
  message: 6000,
};

const PERMISSIONS = [
  'chat.send',
  'chat.read',
  'watch.read',
  'watch.write',
  'http',
];

// 无论插件声不声明都不给的接口：这些一动就是不可逆的（解绑、删好友、迁移账号），
const API_DENY = new Set([
  'unbind', 'deleteWatchFriend', 'migrateGeniusAccount', 'createMobileWatch',
  'sendTalentTransferRandcode', 'checkTalentTransferRandcode',
]);

const ICONS = ['plug', 'star', 'bell', 'chart', 'gift', 'game', 'book', 'camera', 'music', 'robot'];

function now() { return Date.now(); }

function isInside(root, full) {
  const r = path.resolve(root) + path.sep;
  const f = path.resolve(full);
  return f === path.resolve(root) || f.indexOf(r) === 0;
}

function withTimeout(p, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(label + ' 超时（超过 ' + ms + 'ms 没有返回）')), ms);
    if (t.unref) t.unref();
    Promise.resolve(p).then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

function str(v, max) {
  const s = String(v == null ? '' : v).trim();
  return max && s.length > max ? s.slice(0, max) : s;
}

function validVersion(v) {
  return /^\d{1,4}(\.\d{1,4}){0,3}([-+][0-9A-Za-z.-]{1,20})?$/.test(v);
}

function normalizeManifest(raw, fallbackId) {
  const r = raw && typeof raw === 'object' ? raw : {};

  const id = str(r.id || fallbackId, 48).toLowerCase();
  if (!id) throw new Error('声明文件缺少 id');
  if (!ID_RE.test(id)) {
    throw new Error('id「' + id + '」不合法：只能用小写字母、数字、点、下划线、连字符，且以字母或数字开头');
  }

  const name = str(r.name, 40) || id;
  const version = str(r.version, 24) || '1.0.0';
  if (!validVersion(version)) throw new Error('version「' + version + '」不合法，应该像 1.0.0 这样');

  const perms = Array.isArray(r.permissions) ? r.permissions.map((x) => str(x, 24)).filter(Boolean) : [];
  const unknown = perms.filter((p) => PERMISSIONS.indexOf(p) < 0);
  if (unknown.length) {
    throw new Error('声明了未知权限 ' + unknown.join('、') + '，可用的是：' + PERMISSIONS.join('、'));
  }

  // 配置项：key 必须能当对象键，类型只支持这几种（前端按类型渲染控件）
  const config = [];
  if (Array.isArray(r.config)) {
    for (const c of r.config) {
      if (!c || typeof c !== 'object') continue;
      const key = str(c.key, 40);
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(key)) throw new Error('配置项 key「' + key + '」不合法');
      const type = ['text', 'number', 'boolean', 'select', 'password', 'textarea'].indexOf(c.type) >= 0 ? c.type : 'text';
      config.push({
        key,
        label: str(c.label, 40) || key,
        type,
        default: c.default === undefined ? (type === 'boolean' ? false : (type === 'number' ? 0 : '')) : c.default,
        hint: str(c.hint, 120),
        placeholder: str(c.placeholder, 60),
        options: Array.isArray(c.options)
          ? c.options.map((o) => (o && typeof o === 'object'
            ? { value: String(o.value), label: str(o.label, 40) || String(o.value) }
            : { value: String(o), label: String(o) }))
          : [],
      });
    }
  }

  let ui = null;
  if (r.ui && typeof r.ui === 'object') {
    const entry = str(r.ui.entry, 200);
    if (entry) {
      if (!/\.html?$/i.test(entry)) throw new Error('ui.entry 要指向一个 .html 文件');
      ui = { title: str(r.ui.title, 20) || name, entry };
    }
  }

  return {
    id,
    name,
    version,
    author: str(r.author, 40) || '匿名',
    description: str(r.description, 300),
    homepage: str(r.homepage, 300),
    main: str(r.main, 200) || 'main.js',
    cover: str(r.cover, 200),
    icon: ICONS.indexOf(str(r.icon, 20)) >= 0 ? str(r.icon, 20) : 'plug',
    permissions: perms,
    config,
    ui,
  };
}

class JsonFile {
  constructor(file) {
    this.file = file;
    this.data = null;
  }

  read() {
    if (this.data) return this.data;
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!this.data || typeof this.data !== 'object') this.data = {};
    } catch (e) {
      this.data = {};
    }
    return this.data;
  }

  // 先写临时文件再 rename：写一半断电也不会把原来的数据清空
  flush() {
    const tmp = this.file + '.' + process.pid + '.tmp';
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(this.read(), null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) {  }
      throw e;
    }
  }
}

// 插件能存的东西必须能 JSON 化，否则存进去读出来就变样了
function jsonSafe(v, depth) {
  const d = depth || 0;
  if (d > 8) throw new Error('存的值嵌套太深');
  if (v === null || v === undefined) return null;
  const t = typeof v;
  if (t === 'string') return v.length > 200000 ? v.slice(0, 200000) : v;
  if (t === 'number') return Number.isFinite(v) ? v : 0;
  if (t === 'boolean') return v;
  if (t === 'function' || t === 'symbol') return null;
  if (Array.isArray(v)) return v.slice(0, 5000).map((x) => jsonSafe(x, d + 1));
  if (t === 'object') {
    const out = {};
    Object.keys(v).slice(0, 2000).forEach((k) => { out[k] = jsonSafe(v[k], d + 1); });
    return out;
  }
  return null;
}

class Plugin {
  constructor(mgr, dir, manifest, builtin) {
    this.mgr = mgr;
    this.dir = dir;
    this.manifest = manifest;
    this.id = manifest.id;
    this.builtin = !!builtin;
    this.loaded = false;
    this.error = '';
    this.exports = null;
    this.api = null;
    this.sandbox = null;
    this.timers = new Set();
    this.aborts = new Set();
    this.handlers = { message: [], config: [] };
    this.loadedAt = 0;
  }

  logTag() { return 'plugin:' + this.id; }

  info(msg) { log.info(this.logTag(), msg); }
  warn(msg) { log.warn(this.logTag(), msg); }
  logError(msg) { log.error(this.logTag(), msg); }
  reportError(message, error) {
    const detail = error && (error.stack || error.message || String(error));
    const text = String(message || '插件运行出错') + (detail ? ': ' + detail : '');
    this.logError(text);
    if (this.mgr && typeof this.mgr.reportError === 'function') {
      this.mgr.reportError(this, String(message || '插件运行出错'), error);
    }
  }

  has(perm) { return this.manifest.permissions.indexOf(perm) >= 0; }

  need(perm, what) {
    if (!this.has(perm)) {
      throw new Error('插件没有声明 ' + perm + ' 权限，不能' + (what || '使用这个接口')
        + '（在 plugin.json 的 permissions 里加上）');
    }
  }

  dataDir() {
    // 内置插件的代码在程序目录里 —— 那里可能只读，而且会被 git 跟踪、被升级覆盖，
    const d = this.builtin
      ? path.join(USER_DIR, '.data', this.id)
      : path.join(this.dir, 'data');
    try { fs.mkdirSync(d, { recursive: true }); } catch (e) {  }
    return d;
  }

  store() {
    if (!this._store) this._store = new JsonFile(path.join(this.dataDir(), 'store.json'));
    return this._store;
  }

  configFile() {
    if (!this._config) this._config = new JsonFile(path.join(this.dataDir(), 'config.json'));
    return this._config;
  }

  configAll() {
    const saved = this.configFile().read();
    const out = {};
    for (const c of this.manifest.config) {
      out[c.key] = Object.prototype.hasOwnProperty.call(saved, c.key) ? saved[c.key] : c.default;
    }
    return out;
  }

  configSet(patch) {
    const defs = {};
    this.manifest.config.forEach((c) => { defs[c.key] = c; });
    const saved = this.configFile().read();
    Object.keys(patch || {}).forEach((k) => {
      const d = defs[k];
      if (!d) return;
      let v = patch[k];
      if (d.type === 'boolean') v = !!v;
      else if (d.type === 'number') { const n = Number(v); v = Number.isFinite(n) ? n : d.default; }
      else v = str(v, 2000);
      saved[k] = v;
    });
    this.configFile().flush();
    // 通知插件自己：配置变了要重读，否则它得等到下次重启才生效
    for (const fn of this.handlers.config) {
      try { fn(this.api, this.configAll()); } catch (e) { this.reportError('onConfig 出错', e); }
    }
    return this.configAll();
  }

  async load() {
    if (this.loaded) return;
    const mainFile = path.join(this.dir, this.manifest.main);
    if (!isInside(this.dir, mainFile)) throw new Error('main 指向了插件目录之外');
    if (!fs.existsSync(mainFile)) throw new Error('找不到入口文件 ' + this.manifest.main);

    const code = fs.readFileSync(mainFile, 'utf8');
    const ctx = this.buildContext(mainFile);
    // ⚠️ 定义和调用必须写在同一段脚本里交给 runInContext：
    const wrapped = '(function (exports, require, module, __filename, __dirname) {\n'
      + code + '\n})(module.exports, require, module, __filename, __dirname)';
    try {
      vm.runInContext(wrapped, ctx, { timeout: T.load, filename: mainFile, displayErrors: true });
    } catch (e) {
      if (e && e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
        throw new Error('插件代码执行超过 ' + T.load + 'ms 被强制中断（八成是死循环）');
      }
      throw new Error('插件代码执行出错: ' + (e && e.message ? e.message : e));
    }

    const module = ctx.module;
    const exp = module.exports;
    if (!exp || typeof exp !== 'object') throw new Error('插件没有 module.exports 任何东西');
    this.exports = exp;

    if (typeof exp.onMessage === 'function') this.handlers.message.push(exp.onMessage);
    if (typeof exp.onConfig === 'function') this.handlers.config.push(exp.onConfig);

    if (typeof exp.onLoad === 'function') {
      await withTimeout(Promise.resolve(exp.onLoad(this.api)), T.hook, 'onLoad');
    }
    this.loaded = true;
    this.error = '';
    this.loadedAt = now();
  }

  unload() {
    if (this.loaded && this.exports && typeof this.exports.onUnload === 'function') {
      try {
        const r = this.exports.onUnload(this.api);
        if (r && typeof r.then === 'function') {
          r.catch((e) => this.reportError('onUnload 出错', e));
        }
      } catch (e) {
        this.reportError('onUnload 出错', e);
      }
    }
    for (const t of this.timers) {
      try { clearTimeout(t); } catch (e) {  }
      try { clearInterval(t); } catch (e) {  }
    }
    this.timers.clear();
    for (const c of this.aborts) {
      try { c.abort(); } catch (e) {  }
    }
    this.aborts.clear();
    try { if (this._store) this._store.flush(); } catch (e) {  }
    try { if (this._config) this._config.flush(); } catch (e) {  }

    this.loaded = false;
    this.exports = null;
    this.api = null;
    this.sandbox = null;
    this._store = null;
    this._config = null;
    this.handlers = { message: [], config: [] };
  }

  buildContext(mainFile) {
    const self = this;
    const sandbox = {};

    const addTimer = (t) => {
      self.timers.add(t);
      if (t.unref) t.unref();
      return t;
    };
    const wrapCb = (fn) => (typeof fn === 'function' ? fn : () => {});

    sandbox.console = {
      log: (...a) => self.info(a.map(fmtArg).join(' ')),
      info: (...a) => self.info(a.map(fmtArg).join(' ')),
      warn: (...a) => self.warn(a.map(fmtArg).join(' ')),
      error: (...a) => self.reportError(a.map(fmtArg).join(' ')),
      debug: (...a) => log.debug(self.logTag(), a.map(fmtArg).join(' ')),
    };

    sandbox.setTimeout = (fn, ms, ...a) => addTimer(setTimeout(wrapCb(fn), clampMs(ms), ...a));
    sandbox.setInterval = (fn, ms, ...a) => addTimer(setInterval(wrapCb(fn), clampMs(ms), ...a));
    sandbox.clearTimeout = (t) => { self.timers.delete(t); clearTimeout(t); };
    sandbox.clearInterval = (t) => { self.timers.delete(t); clearInterval(t); };
    sandbox.setImmediate = (fn, ...a) => addTimer(setImmediate(wrapCb(fn), ...a));
    sandbox.queueMicrotask = (fn) => queueMicrotask(wrapCb(fn));

    sandbox.Buffer = Buffer;
    sandbox.URL = URL;
    sandbox.URLSearchParams = URLSearchParams;
    sandbox.TextEncoder = TextEncoder;
    sandbox.TextDecoder = TextDecoder;
    sandbox.AbortController = AbortController;
    sandbox.structuredClone = typeof structuredClone === 'function' ? structuredClone : undefined;
    sandbox.performance = { now: () => now() };
    sandbox.process = {
      env: {},
      platform: process.platform,
      version: process.version,
      nextTick: (fn, ...a) => process.nextTick(wrapCb(fn), ...a),
      uptime: () => process.uptime(),
    };

    sandbox.module = { exports: {}, filename: mainFile };
    sandbox.exports = sandbox.module.exports;
    sandbox.require = this.makeRequire();
    sandbox.__filename = mainFile;
    sandbox.__dirname = this.dir;

    const ctx = vm.createContext(sandbox);
    sandbox.globalThis = sandbox;
    sandbox.global = sandbox;
    sandbox.window = sandbox;
    this.sandbox = ctx;
    this.api = this.buildApi();
    return ctx;
  }

  // 插件内部的 require：只能引自己的文件 + 几个安全的 Node 内置模块
  // ⚠️ 相对路径的基准是「当前正在执行的那个文件所在目录」，不是插件根目录。
  makeRequire() {
    const self = this;
    const cache = new Map();

    function loadFile(full) {
      const hit = cache.get(full);
      if (hit) return hit.exports;
      const code = fs.readFileSync(full, 'utf8');
      const mod = { exports: {} };
      cache.set(full, mod);
      if (/\.json$/i.test(full)) {
        mod.exports = JSON.parse(code);
        return mod.exports;
      }
      self.sandbox.__jz_mod__ = mod;
      // 每个模块拿到的 require 都以它自己的目录为基准，和 Node 一致
      self.sandbox.__jz_req__ = makeReq(path.dirname(full));
      self.sandbox.__jz_file__ = full;
      self.sandbox.__jz_dir__ = path.dirname(full);
      const wrapped = '(function (exports, require, module, __filename, __dirname) {\n' + code
        + '\n})(__jz_mod__.exports, __jz_req__, __jz_mod__, __jz_file__, __jz_dir__)';
      try {
        vm.runInContext(wrapped, self.sandbox, { timeout: T.load, filename: full });
      } finally {
        delete self.sandbox.__jz_mod__;
        delete self.sandbox.__jz_req__;
        delete self.sandbox.__jz_file__;
        delete self.sandbox.__jz_dir__;
      }
      return mod.exports;
    }

    // baseDir = 发起 require 的那个文件所在目录
    function makeReq(baseDir) {
      function req(name) {
        const n = String(name || '');
        if (n === 'crypto' || n === 'zlib' || n === 'util' || n === 'path' || n === 'url' || n === 'querystring') {
          return require(n);
        }
        if (n === 'fs' || n === 'child_process' || n === 'net' || n === 'http' || n === 'https') {
          throw new Error('插件里不能用 require("' + n + '")。要发请求用 jz.fetch()，要存数据用 jz.store');
        }
        if (n.charAt(0) === '.') {
          const base = path.resolve(baseDir, n);
          if (!isInside(self.dir, base)) throw new Error('插件不能引用自己目录之外的文件: ' + n);
          const tries = [base, base + '.js', base + '.json', path.join(base, 'index.js')];
          for (const f of tries) {
            if (fs.existsSync(f) && fs.statSync(f).isFile()) return loadFile(f);
          }
          throw new Error('找不到插件内的文件: ' + n);
        }
        throw new Error('插件里不能 require("' + n + '")，只能引自己的文件（./xxx）或 crypto/util/path/zlib/url/querystring');
      }
      req.resolve = (n) => n;
      return req;
    }

    return makeReq(self.dir);
  }

  buildApi() {
    const self = this;
    const host = this.mgr.host;
    const dir = this.dir;

    const timers = {
      after(ms, fn) { return sandboxTimer(self, 'timeout', fn, ms); },
      every(ms, fn) { return sandboxTimer(self, 'interval', fn, ms); },
      clear(id) {
        try { clearTimeout(id); } catch (e) {  }
        try { clearInterval(id); } catch (e) {  }
        self.timers.delete(id);
      },
      daily(hhmm, fn) {
        const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
        if (!m) throw new Error('jz.timers.daily 的时间格式要像 "08:30"');
        const h = Number(m[1]);
        const mi = Number(m[2]);
        if (h > 23 || mi > 59) throw new Error('jz.timers.daily 的时间不合法: ' + hhmm);
        let lastDay = '';
        return sandboxTimer(self, 'interval', () => {
          const d = new Date();
          const day = d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
          if (d.getHours() === h && d.getMinutes() === mi && lastDay !== day) {
            lastDay = day;
            Promise.resolve().then(fn).catch((e) => self.reportError('定时任务出错', e));
          }
        }, 30000);
      },
    };

    const api = {
      id: this.id,
      name: this.manifest.name,
      version: this.manifest.version,
      dir,
      log: {
        debug: (m) => log.debug(self.logTag(), m),
        info: (m) => self.info(m),
        warn: (m) => self.warn(m),
        error: (m) => self.reportError(m),
      },
      timers,
      store: {
        get(key, def) {
          const d = self.store().read();
          return Object.prototype.hasOwnProperty.call(d, String(key)) ? d[String(key)] : def;
        },
        set(key, val) {
          const d = self.store().read();
          d[String(key)] = jsonSafe(val);
          self.store().flush();
          return d[String(key)];
        },
        delete(key) {
          const d = self.store().read();
          delete d[String(key)];
          self.store().flush();
        },
        all() { return Object.assign({}, self.store().read()); },
      },
      config: {
        all: () => self.configAll(),
        get(key) {
          const all = self.configAll();
          return Object.prototype.hasOwnProperty.call(all, key) ? all[key] : undefined;
        },
        set(key, val) {
          const patch = {};
          patch[key] = val;
          return self.configSet(patch)[key];
        },
      },
      watches: {
        async list() {
          self.need('watch.read', '读手表列表');
          return host.watches();
        },
        async get(watchId) {
          self.need('watch.read', '读手表信息');
          const list = await host.watches();
          return list.find((w) => String(w.watchId) === String(watchId)) || null;
        },
        async location(watchId) {
          self.need('watch.read', '读位置');
          return host.location(String(watchId));
        },
        async health(watchId, date) {
          self.need('watch.read', '读健康数据');
          return host.apiCall('getHealthHome', [String(watchId), date]);
        },
        async sport(watchId, date) {
          self.need('watch.read', '读运动数据');
          return host.apiCall('getSportHome', [String(watchId), date]);
        },
        async contacts(watchId) {
          self.need('watch.read', '读通讯录');
          return host.apiCall('getContacts', [String(watchId)]);
        },
        async alarms(watchId) {
          self.need('watch.read', '读闹钟');
          return host.apiCall('getAlarms', [String(watchId)]);
        },
        async read(method, ...args) {
          self.need('watch.read', '调用平台接口');
          return callPlatform(self, method, args, 'read');
        },
        async write(method, ...args) {
          self.need('watch.write', '修改手表设置');
          return callPlatform(self, method, args, 'write');
        },
      },
      chat: {
        async targets() {
          self.need('chat.read', '读会话列表');
          return host.chatTargets();
        },
        async history(key, limit) {
          self.need('chat.read', '读聊天记录');
          return host.history(String(key), Math.max(1, Math.min(Number(limit) || 20, 200)));
        },
        async send(body) {
          self.need('chat.send', '发消息');
          const b = Object.assign({}, body || {});
          if (!b.key) throw new Error('jz.chat.send 需要 key（会话标识，可以从 jz.chat.targets() 拿）');
          return host.sendChat(b);
        },
        async text(key, text) {
          return api.chat.send({ key, kind: 'text', text });
        },
        async image(key, src) {
          return api.chat.send({ key, kind: 'image', src });
        },
      },
      async fetch(url, opts) {
        self.need('http', '访问外部网络');
        const u = String(url || '');
        if (!/^https?:\/\//i.test(u)) throw new Error('jz.fetch 只支持 http/https');
        const o = Object.assign({}, opts || {});
        const ms = Math.max(1000, Math.min(Number(o.timeout) || 15000, 60000));
        delete o.timeout;
        const ctrl = new AbortController();
        self.aborts.add(ctrl);
        const timer = setTimeout(() => ctrl.abort(), ms);
        if (timer.unref) timer.unref();
        try {
          return await fetch(u, Object.assign({}, o, { signal: ctrl.signal }));
        } finally {
          clearTimeout(timer);
          self.aborts.delete(ctrl);
        }
      },
      info() {
        return {
          id: self.id,
          name: self.manifest.name,
          version: self.manifest.version,
          author: self.manifest.author,
          dir: self.dir,
        };
      },
    };

    return api;
  }
}

function sandboxTimer(plugin, kind, fn, ms) {
  const cb = typeof fn === 'function' ? fn : () => {};
  const delay = clampMs(ms);
  const wrapped = () => {
    try { Promise.resolve(cb()).catch((e) => plugin.reportError('定时任务出错', e)); } catch (e) {
      plugin.reportError('定时任务出错', e);
    }
  };
  const t = kind === 'interval' ? setInterval(wrapped, delay) : setTimeout(wrapped, delay);
  plugin.timers.add(t);
  if (t.unref) t.unref();
  return t;
}

function clampMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.max(50, Math.min(n, 24 * 3600 * 1000));
}

const METHOD_RE = /^(get|update|add|delete|set|create|change|agree|migrate|send|check|need|verify|switch|play|nfc|unbind|remove|enable|disable|move|reset)[A-Z][A-Za-z0-9]*$/;

function apiKind(method) {
  if (API_DENY.has(method)) return null;
  if (!METHOD_RE.test(method)) return null;
  if (/^get[A-Z]/.test(method)) return 'read';
  return 'write';
}

async function callPlatform(plugin, method, args, want) {
  const m = String(method || '');
  const kind = apiKind(m);
  if (!kind) throw new Error('接口 ' + m + ' 不允许插件调用（不在可用列表里，或者涉及解绑/删除这类不可逆操作）');
  if (kind !== want) {
    throw new Error('接口 ' + m + ' 属于「' + (kind === 'read' ? '读' : '写') + '」类，请用 jz.watches.'
      + (kind === 'read' ? 'read' : 'write') + '()');
  }
  return plugin.mgr.host.apiCall(m, args || []);
}

function fmtArg(v) {
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}

class PluginManager {
  constructor(opts) {
    const o = opts || {};
    this.host = o.host || {};
    this.cfg = o.cfg || {};
    this.plugins = new Map();
    this.lastError = new Map();
    this.errorSeen = new Map();
    this.errorWindowAt = 0;
    this.errorWindowCount = 0;
    this.errorBursts = new Map();
    this.started = false;
  }

  disabledSet() {
    const p = (this.cfg.plugins && this.cfg.plugins.disabled) || [];
    return new Set(Array.isArray(p) ? p.map(String) : []);
  }

  isDisabled(id) { return this.disabledSet().has(String(id)); }

  setDisabled(id, off) {
    const p = this.cfg.plugins || (this.cfg.plugins = {});
    const list = Array.isArray(p.disabled) ? p.disabled.map(String) : [];
    const i = list.indexOf(String(id));
    if (off && i < 0) list.push(String(id));
    if (!off && i >= 0) list.splice(i, 1);
    p.disabled = list;
  }

  autoDisabledSet() {
    const p = this.cfg.plugins || {};
    return new Set(Array.isArray(p.autoDisabled) ? p.autoDisabled.map(String) : []);
  }

  isAutoDisabled(id) { return this.autoDisabledSet().has(String(id)); }

  setAutoDisabled(id, on) {
    const p = this.cfg.plugins || (this.cfg.plugins = {});
    const list = Array.isArray(p.autoDisabled) ? p.autoDisabled.map(String) : [];
    const i = list.indexOf(String(id));
    if (on && i < 0) list.push(String(id));
    if (!on && i >= 0) list.splice(i, 1);
    p.autoDisabled = list;
  }

  managedSet() {
    const p = this.cfg.plugins || {};
    return new Set(Array.isArray(p.managed) ? p.managed.map(String) : []);
  }

  isManaged(id) { return this.managedSet().has(String(id)); }

  setManaged(id, on) {
    const p = this.cfg.plugins || (this.cfg.plugins = {});
    const list = Array.isArray(p.managed) ? p.managed.map(String) : [];
    const i = list.indexOf(String(id));
    if (on && i < 0) list.push(String(id));
    if (!on && i >= 0) list.splice(i, 1);
    p.managed = list;
  }

  reportError(plugin, message, error) {
    if (!plugin || !plugin.id || plugin.builtin || !this.isManaged(plugin.id)) return;
    const now = Date.now();
    if (!this.errorWindowAt || now - this.errorWindowAt > 60000) {
      this.errorWindowAt = now;
      this.errorWindowCount = 0;
    }
    if (this.errorWindowCount >= 30) return;
    const fingerprint = String(plugin.id) + '|' + String(message || '').slice(0, 240);
    const last = this.errorSeen.get(fingerprint);
    if (last && now - last < 60000) return;
    this.errorSeen.set(fingerprint, now);
    if (this.errorSeen.size > 120) {
      for (const [key, at] of this.errorSeen) if (now - at > 5 * 60000) this.errorSeen.delete(key);
    }
    this.errorWindowCount += 1;
    const detail = error && (error.stack || error.message || String(error));
    const payload = {
      at: now,
      pluginId: String(plugin.id),
      pluginName: String((plugin.manifest && plugin.manifest.name) || plugin.id),
      version: String((plugin.manifest && plugin.manifest.version) || ''),
      event: 'runtime',
      message: String(message || '插件运行出错').slice(0, 1200),
      stack: String(detail || '').slice(0, 5000),
    };
    if (typeof this.host.reportPluginError !== 'function') return;
    try {
      const pending = this.host.reportPluginError(payload);
      if (pending && typeof pending.catch === 'function') {
        pending.catch((e) => log.warn('plugin', '错误回传失败: ' + (e && e.message ? e.message : e)));
      }
    } catch (e) {
      log.warn('plugin', '错误回传失败: ' + (e && e.message ? e.message : e));
    }

    const key = String(plugin.id);
    const burst = this.errorBursts.get(key) || { count: 0, since: now };
    if (now - burst.since > 5 * 60000) {
      burst.count = 0;
      burst.since = now;
    }
    burst.count += 1;
    this.errorBursts.set(key, burst);
    if (burst.count >= 20 && !this.isDisabled(key)) {
      log.warn('plugin', `插件 ${key} 5 分钟内报错 ${burst.count} 次，自动停用`);
      this.disable(key, { auto: true }).catch((e) => log.warn('plugin', '自动停用失败: ' + (e && e.message ? e.message : e)));
    }
  }

  // 扫描两个目录。同名 id 时用户目录优先（用户装的版本覆盖内置的）
  scan() {
    const found = new Map();
    for (const [dir, builtin] of [[BUILTIN_DIR, true], [USER_DIR, false]]) {
      let names = [];
      try { names = fs.readdirSync(dir); } catch (e) { continue; }
      for (const nm of names) {
        if (nm.charAt(0) === '.' || nm === 'node_modules') continue;
        const full = path.join(dir, nm);
        let st;
        try { st = fs.statSync(full); } catch (e) { continue; }
        if (!st.isDirectory()) continue;

        let manifest = null;
        let manifestFile = '';
        for (const mf of MANIFEST_NAMES) {
          const f = path.join(full, mf);
          if (fs.existsSync(f)) { manifestFile = f; break; }
        }
        if (!manifestFile) continue;
        try {
          const raw = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
          manifest = normalizeManifest(raw, nm);
        } catch (e) {
          this.lastError.set(nm, '声明文件有问题: ' + (e && e.message ? e.message : e));
          continue;
        }
        // 用户目录优先：先扫内置再扫用户，后扫到的覆盖前面的
        found.set(manifest.id, { dir: full, manifest, builtin });
      }
    }
    return found;
  }

  async init() {
    const found = this.scan();
    for (const [id, info] of found) {
      const p = new Plugin(this, info.dir, info.manifest, info.builtin);
      this.plugins.set(id, p);
      if (this.isDisabled(id)) {
        p.error = '';
        continue;
      }
      try {
        await p.load();
        p.info('已加载 v' + p.manifest.version + (info.builtin ? '（内置）' : ''));
      } catch (e) {
        p.error = e && e.message ? e.message : String(e);
        this.lastError.set(id, p.error);
        p.reportError('加载失败: ' + p.error);
      }
    }
    this.started = true;
    log.info('plugin', `插件目录 ${USER_DIR}`);
    log.info('plugin', `已加载 ${this.activeCount()}/${this.plugins.size} 个插件`);
    return this.list();
  }

  activeCount() {
    let n = 0;
    for (const p of this.plugins.values()) if (p.loaded) n++;
    return n;
  }

  get(id) { return this.plugins.get(String(id)) || null; }

  list() {
    const out = [];
    for (const p of this.plugins.values()) {
      out.push({
        id: p.id,
        name: p.manifest.name,
        version: p.manifest.version,
        author: p.manifest.author,
        description: p.manifest.description,
        homepage: p.manifest.homepage,
        icon: p.manifest.icon,
        builtin: p.builtin,
        hasCover: !!p.manifest.cover,
        hasUi: !!p.manifest.ui,
        uiTitle: p.manifest.ui ? p.manifest.ui.title : '',
        permissions: p.manifest.permissions,
        config: p.manifest.config,
        configValues: p.manifest.config.length ? p.configAll(p) : {},
        loaded: p.loaded,
        disabled: this.isDisabled(p.id),
        autoDisabled: this.isAutoDisabled(p.id),
        managed: this.isManaged(p.id),
        error: p.error || this.lastError.get(p.id) || '',
        loadedAt: p.loadedAt || 0,
      });
    }
    out.sort((a, b) => (a.builtin === b.builtin ? a.name.localeCompare(b.name) : (a.builtin ? 1 : -1)));
    return out;
  }

  configAll(p) {
    try { return p.configAll(); } catch (e) { return {}; }
  }

  async enable(id) {
    const p = this.get(id);
    if (!p) throw new Error('插件不存在');
    this.setDisabled(p.id, false);
    this.setAutoDisabled(p.id, false);
    this.saveCfg();
    this.errorBursts.delete(String(p.id));
    if (!p.loaded) await this.reload(p.id);
    return this.list();
  }

  async disable(id, options) {
    const p = this.get(id);
    if (!p) throw new Error('插件不存在');
    const auto = !!(options && options.auto);
    this.setDisabled(p.id, true);
    this.setAutoDisabled(p.id, auto);
    this.saveCfg();
    p.unload();
    if (auto && typeof this.host.notifySystem === 'function') {
      try {
        this.host.notifySystem({
          type: 'plugin-auto-disable',
          title: '插件已自动停用',
          body: String(p.manifest && p.manifest.name || p.id) + ' 短时间内报错过多，已自动停用；更新版本或手动启用后解除。',
          pluginId: String(p.id),
        });
      } catch (e) {
      }
    }
    return this.list();
  }

  async reload(id) {
    const p = this.get(id);
    if (!p) throw new Error('插件不存在');
    p.unload();
    p.error = '';
    this.lastError.delete(p.id);
    try {
      await p.load();
      p.info('已重新加载 v' + p.manifest.version);
    } catch (e) {
      p.error = e && e.message ? e.message : String(e);
      this.lastError.set(p.id, p.error);
      p.reportError('重新加载失败: ' + p.error);
      throw e;
    }
    return this.list();
  }

  saveCfg() {
    if (typeof this.host.saveConfig === 'function') {
      try { this.host.saveConfig(); } catch (e) { log.warn('plugin', '保存配置失败: ' + (e && e.message ? e.message : e)); }
    }
  }

  // 审核员需要知道入口/权限和可疑写法，但不能因为“看一眼”就把陌生代码跑起来。
  inspect(buf, filename) {
    if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('没收到文件内容');
    if (buf.length > 20 * 1024 * 1024) throw new Error('压缩包太大了（超过 20MB）');
    fs.mkdirSync(USER_DIR, { recursive: true });
    const tmp = path.join(USER_DIR, '.inspect-' + crypto.randomBytes(6).toString('hex'));
    try {
      zip.extract(buf, tmp, {
        skip: (rel) => /^__MACOSX\//i.test(rel) || /(^|\/)\._/.test(rel) || /(^|\/)\.DS_Store$/i.test(rel),
      });
      let root = tmp;
      let manifestFile = findManifest(root);
      if (!manifestFile) {
        const subs = fs.readdirSync(tmp).filter((n) => {
          try { return fs.statSync(path.join(tmp, n)).isDirectory(); } catch (e) { return false; }
        });
        if (subs.length === 1) {
          const inner = path.join(tmp, subs[0]);
          if (findManifest(inner)) { root = inner; manifestFile = findManifest(inner); }
        }
      }
      if (!manifestFile) throw new Error('压缩包里找不到 plugin.json（声明文件要和入口 js 放在一起）');
      let raw;
      try { raw = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch (e) {
        throw new Error('plugin.json 不是合法 JSON: ' + (e && e.message ? e.message : e));
      }
      const manifest = normalizeManifest(raw, path.basename(root));
      if (!fs.existsSync(path.join(root, manifest.main))) throw new Error('压缩包里找不到入口文件 ' + manifest.main);

      const warnings = [];
      const permText = {
        'chat.send': '能代发聊天消息',
        'chat.read': '能读取聊天记录',
        'watch.read': '能读取手表信息',
        'watch.write': '能修改手表设置',
        'http': '能访问外部网络',
      };
      manifest.permissions.forEach((p) => {
        if (permText[p]) warnings.push('权限 ' + p + '：' + permText[p]);
      });
      let files = 0;
      let totalBytes = 0;
      const walk = (dir) => {
        for (const name of fs.readdirSync(dir)) {
          const full = path.join(dir, name);
          const st = fs.statSync(full);
          if (st.isDirectory()) { if (name !== 'data' && name !== '__MACOSX') walk(full); continue; }
          files += 1;
          totalBytes += st.size;
          if (files > 600) break;
          if (!/\.(js|cjs|mjs|html?|css)$/i.test(name) || st.size > 2 * 1024 * 1024) continue;
          let text = '';
          try { text = fs.readFileSync(full, 'utf8'); } catch (e) { continue; }
          const rel = path.relative(root, full).replace(/\\/g, '/');
          if (/\b(?:child_process|execSync|spawnSync|require\s*\(\s*['"]fs['"]\s*\))/.test(text)) {
            warnings.push(rel + '：出现进程/文件系统调用');
          }
          if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(text)) warnings.push(rel + '：出现 eval / new Function');
          if (/\bwhile\s*\(\s*true\s*\)/.test(text)) warnings.push(rel + '：出现 while(true) 死循环写法');
          if (/\bprocess\s*\.\s*env\b/.test(text)) warnings.push(rel + '：读取进程环境变量');
          if (/[A-Za-z0-9+/]{1200,}={0,2}/.test(text)) warnings.push(rel + '：含有超长 Base64 字符串，可能被混淆');
        }
      };
      walk(root);
      if (files > 600) warnings.push('文件数超过 600，请重点检查');
      if (totalBytes > 64 * 1024 * 1024) warnings.push('解压后总体积超过 64MB');
      return { manifest, warnings: Array.from(new Set(warnings)), files, totalBytes, filename: str(filename, 80) };
    } finally {
      try { if (fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {  }
    }
  }

  async install(buf, filename, opts) {
    if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('没收到文件内容');
    if (buf.length > 20 * 1024 * 1024) throw new Error('压缩包太大了（超过 20MB）');

    const by = (opts && opts.by) || 'user';
    if (PLUGIN_MODE === 'managed' && by !== 'platform') throw new Error(MANAGED_HINT);

    fs.mkdirSync(USER_DIR, { recursive: true });
    const tmp = path.join(USER_DIR, '.staging-' + crypto.randomBytes(6).toString('hex'));
    try {
      zip.extract(buf, tmp, {
        skip: (rel) => /^__MACOSX\//i.test(rel) || /(^|\/)\._/.test(rel) || /(^|\/)\.DS_Store$/i.test(rel),
      });

      let root = tmp;
      let manifestFile = findManifest(root);
      if (!manifestFile) {
        const subs = fs.readdirSync(tmp).filter((n) => {
          try { return fs.statSync(path.join(tmp, n)).isDirectory(); } catch (e) { return false; }
        });
        if (subs.length === 1) {
          const inner = path.join(tmp, subs[0]);
          if (findManifest(inner)) { root = inner; manifestFile = findManifest(inner); }
        }
      }
      if (!manifestFile) {
        throw new Error('压缩包里找不到 plugin.json（声明文件要和入口 js 放在一起）');
      }

      let raw;
      try {
        raw = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      } catch (e) {
        throw new Error('plugin.json 不是合法 JSON: ' + (e && e.message ? e.message : e));
      }
      const manifest = normalizeManifest(raw, path.basename(root));

      const mainFile = path.join(root, manifest.main);
      if (!fs.existsSync(mainFile)) throw new Error('压缩包里找不到入口文件 ' + manifest.main);

      const target = path.join(USER_DIR, manifest.id);
      const backup = target + '.bak-' + now();

      // 覆盖安装：先把旧的挪开，新的到位后再删。中途出错还能挪回来
      const had = fs.existsSync(target);
      if (had) fs.renameSync(target, backup);
      try {
        fs.renameSync(root, target);
      } catch (e) {
        if (had) { try { fs.renameSync(backup, target); } catch (e2) {  } }
        throw e;
      }

      const old = this.plugins.get(manifest.id);
      if (old) { old.unload(); this.plugins.delete(manifest.id); }

      // 覆盖安装时把旧插件的运行数据（配置 + 存储）搬到新目录。
      if (had) {
        const moved = moveData(path.join(backup, 'data'), path.join(target, 'data'));
        if (moved) log.info('plugin', `升级 ${manifest.id} 时保留了 ${moved} 个数据文件`);
      }

      const p = new Plugin(this, target, manifest, false);
      this.plugins.set(manifest.id, p);
      // 覆盖安装默认当成「用户想用它」，把禁用标记和自动停用标记一起清掉
      this.setDisabled(manifest.id, false);
      this.setAutoDisabled(manifest.id, false);
      this.errorBursts.delete(String(manifest.id));
      this.setManaged(manifest.id, by === 'platform');
      this.saveCfg();

      if (had) {
        try { fs.rmSync(backup, { recursive: true, force: true }); } catch (e) {  }
      }

      try {
        await p.load();
        p.info('已安装 v' + manifest.version + '（来自 ' + str(filename, 80) + '）');
      } catch (e) {
        p.error = e && e.message ? e.message : String(e);
        this.lastError.set(manifest.id, p.error);
        p.reportError('安装成功但加载失败: ' + p.error);
      }

      const shadowed = !!this.builtinOf(manifest.id);
      if (shadowed) log.warn('plugin', `插件 ${manifest.id} 盖住了内置的同名插件（卸载后内置版会自动接回来）`);

      return {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        loaded: p.loaded,
        error: p.error,
        shadowed,
      };
    } finally {
      try {
        if (fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
      } catch (e) {  }
    }
  }

  async uninstall(id) {
    const p = this.get(id);
    if (!p) throw new Error('插件不存在');
    if (p.builtin) throw new Error('内置插件不能卸载，只能禁用');
    p.unload();
    this.plugins.delete(p.id);
    this.lastError.delete(p.id);
    // 数据目录跟着插件目录一起删。要留档的话用户得自己先备份
    fs.rmSync(p.dir, { recursive: true, force: true });
    this.setDisabled(p.id, false);
    this.setAutoDisabled(p.id, false);
    this.errorBursts.delete(String(p.id));
    this.setManaged(p.id, false);
    this.saveCfg();
    log.info('plugin', `已卸载插件 ${p.id}`);

    const back = this.builtinOf(p.id);
    if (back) {
      this.plugins.set(back.manifest.id, back);
      try {
        await back.load();
        back.info('已接回内置版 v' + back.manifest.version);
      } catch (e) {
        back.error = e && e.message ? e.message : String(e);
        this.lastError.set(back.id, back.error);
        back.logError('接回内置版失败: ' + back.error);
      }
    }
    return this.list();
  }

  builtinOf(id) {
    for (const nm of fs.existsSync(BUILTIN_DIR) ? fs.readdirSync(BUILTIN_DIR) : []) {
      const dir = path.join(BUILTIN_DIR, nm);
      let manifestFile = '';
      for (const mf of MANIFEST_NAMES) {
        const f = path.join(dir, mf);
        if (fs.existsSync(f)) { manifestFile = f; break; }
      }
      if (!manifestFile) continue;
      try {
        const manifest = normalizeManifest(JSON.parse(fs.readFileSync(manifestFile, 'utf8')), nm);
        if (manifest.id === String(id)) return new Plugin(this, dir, manifest, true);
      } catch (e) {  }
    }
    return null;
  }

  async dispatchMessage(msg) {
    const jobs = [];
    for (const p of this.plugins.values()) {
      if (!p.loaded || !p.handlers.message.length) continue;
      for (const fn of p.handlers.message) {
        jobs.push(withTimeout(Promise.resolve().then(() => fn(p.api, msg)), T.message, 'onMessage')
          .catch((e) => p.reportError('onMessage 出错', e)));
      }
    }
    if (jobs.length) await Promise.allSettled(jobs);
  }

  async handleRequest(id, req) {
    const p = this.get(id);
    if (!p) throw new Error('插件不存在');
    if (!p.loaded) throw new Error('插件没有正常运行' + (p.error ? '：' + p.error : ''));
    if (!p.exports || typeof p.exports.onRequest !== 'function') {
      throw new Error('这个插件没有提供 HTTP 接口（没导出 onRequest）');
    }
    try {
      const ret = await withTimeout(
        Promise.resolve().then(() => p.exports.onRequest(p.api, req)),
        T.request,
        '插件接口',
      );
      return normalizeHttpResponse(ret);
    } catch (e) {
      p.reportError('HTTP 接口出错', e);
      throw e;
    }
  }

  // 外部界面的静态文件。只能读插件目录里 ui.entry 那一层以内的东西，
  uiFile(id, relPath) {
    const p = this.get(id);
    if (!p) throw new Error('插件不存在');
    if (!p.manifest.ui) throw new Error('这个插件没有外部界面');
    const root = path.dirname(path.join(p.dir, p.manifest.ui.entry));
    const rel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '') || path.basename(p.manifest.ui.entry);
    const full = path.join(root, rel);
    if (!isInside(root, full)) throw new Error('路径越界');
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw new Error('文件不存在: ' + rel);
    return { file: full, root };
  }

  coverFile(id) {
    const p = this.get(id);
    if (!p) throw new Error('插件不存在');
    const c = p.manifest.cover;
    if (!c) throw new Error('没有封面');
    if (/^https?:\/\//i.test(c)) return { url: c };
    const full = path.join(p.dir, c);
    if (!isInside(p.dir, full) || !fs.existsSync(full)) throw new Error('封面文件不存在');
    return { file: full };
  }

  closeAll() {
    for (const p of this.plugins.values()) {
      try { p.unload(); } catch (e) {  }
    }
  }
}

function findManifest(dir) {
  for (const mf of MANIFEST_NAMES) {
    const f = path.join(dir, mf);
    if (fs.existsSync(f)) return f;
  }
  return '';
}

function moveData(from, to) {
  if (!fs.existsSync(from)) return 0;
  let n = 0;
  try {
    fs.mkdirSync(to, { recursive: true });
    for (const nm of fs.readdirSync(from)) {
      const src = path.join(from, nm);
      const dst = path.join(to, nm);
      if (fs.existsSync(dst)) continue;
      try { fs.renameSync(src, dst); n += 1; } catch (e) {
        log.warn('plugin', '升级时搬数据失败 ' + nm + ': ' + (e && e.message ? e.message : e));
      }
    }
  } catch (e) {
    log.warn('plugin', '升级时搬数据目录失败: ' + (e && e.message ? e.message : e));
  }
  return n;
}

function normalizeHttpResponse(ret) {
  if (ret === undefined || ret === null) return { status: 200, type: 'application/json', body: { ok: true } };
  if (Buffer.isBuffer(ret)) return { status: 200, type: 'application/octet-stream', body: ret };
  if (typeof ret === 'string') return { status: 200, type: 'text/plain; charset=utf-8', body: ret };
  if (typeof ret === 'object') {
    if (ret.body !== undefined && (ret.status || ret.type)) {
      return {
        status: Number(ret.status) || 200,
        type: ret.type || (typeof ret.body === 'string' ? 'text/plain; charset=utf-8' : 'application/json'),
        body: ret.body,
      };
    }
    return { status: 200, type: 'application/json', body: ret };
  }
  return { status: 200, type: 'text/plain; charset=utf-8', body: String(ret) };
}

module.exports = {
  PluginManager, normalizeManifest, USER_DIR, BUILTIN_DIR, PERMISSIONS, ICONS,
  PLUGIN_MODE, MANAGED_HINT,
};
