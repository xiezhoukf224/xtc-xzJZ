'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const KINDS = ['plugin', 'theme', 'font'];
const STATUSES = ['pending', 'approved', 'rejected', 'hidden', 'superseded'];
const SUPER_EMAIL = '3276987565@qq.com';
const DEFAULT_CATEGORIES = {
  plugin: ['消息与机器人', '位置与安全', '健康与运动', '学习与工具', '系统增强', '其他'],
  theme: ['深色', '浅色', '彩色', '极简', '其他'],
  font: ['黑体', '宋体', '圆体', '手写', '艺术', '其他'],
};
const REJECT_REASONS = [
  '功能不完整', '权限申请过高', '代码混淆或可疑行为', '重复或抄袭',
  '描述与功能不符', '主题影响正常使用', '字体文件损坏或不可用', '版权或授权不明', '其他',
];
const FONT_TYPES = {
  '.ttf': { mime: 'font/ttf', format: 'truetype' },
  '.otf': { mime: 'font/otf', format: 'opentype' },
  '.woff': { mime: 'font/woff', format: 'woff' },
  '.woff2': { mime: 'font/woff2', format: 'woff2' },
};
const LIMITS = {
  plugin: 20 * 1024 * 1024,
  theme: 1024 * 1024,
  font: 12 * 1024 * 1024,
  screenshot: 2 * 1024 * 1024,
  css: 512 * 1024,
  pending: 5,
  daily: 10,
  accountAge: 24 * 3600 * 1000,
};
const DEFAULT_PROXIES = [
  'https://gh-proxy.com/',
  'https://ghproxy.net/',
  'https://ghfast.top/',
  'https://ghproxy.link/',
];

function now() { return Date.now(); }
function clean(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 1000); }
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function safeName(name) {
  return clean(name, 120).replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || 'file';
}
function safeId(id) { return /^[a-z0-9][a-z0-9._-]{1,47}$/.test(String(id || '')); }
function isInside(root, full) {
  const r = path.resolve(root) + path.sep;
  const f = path.resolve(full);
  return f === path.resolve(root) || f.indexOf(r) === 0;
}
function readJson(file, fallback) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' ? v : fallback;
  } catch (e) { return fallback; }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch (e2) {  } throw e; }
}
function imageKind(buf) {
  if (!buf || buf.length < 4) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  return '';
}

function fontTypeOf(buf) {
  if (!buf || buf.length < 4) return null;
  const sig = buf.toString('latin1', 0, 4);
  if (sig === 'wOFF') return FONT_TYPES['.woff'];
  if (sig === 'wOF2') return FONT_TYPES['.woff2'];
  if (sig === 'OTTO') return FONT_TYPES['.otf'];
  if (buf.readUInt32BE(0) === 0x00010000 || sig === 'true' || sig === 'typ1') return FONT_TYPES['.ttf'];
  return null;
}

function fontIdFrom(meta, name, filename) {
  const explicit = clean(meta && meta.id, 48).toLowerCase();
  if (explicit && safeId(explicit)) return explicit;
  const base = path.basename(String(filename || ''), path.extname(String(filename || '')))
    .toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (safeId(base)) return base;
  return 'font-' + crypto.createHash('sha1').update(name + '|' + filename).digest('hex').slice(0, 12);
}

class Store {
  constructor(opts) {
    this.opts = opts || {};
    this.root = path.resolve(process.env.JZ_STORE_HOME
      || path.join(os.homedir(), '.watch-parent-cli', 'store'));
    this.dataFile = path.join(this.root, 'store.json');
    this.secretFile = path.join(this.root, 'secrets.json');
    this.packagesDir = path.join(this.root, 'packages');
    this.themesDir = path.join(this.root, 'themes');
    this.shotsDir = path.join(this.root, 'screenshots');
    this.catalogFile = path.join(this.root, 'catalog.json');
    this.data = null;
    this.remoteCatalog = null;
    this.remoteAt = 0;
    this.remoteBlockedUntil = 0;
  }

  init() {
    fs.mkdirSync(this.packagesDir, { recursive: true });
    fs.mkdirSync(this.themesDir, { recursive: true });
    fs.mkdirSync(this.shotsDir, { recursive: true });
    this.data = readJson(this.dataFile, {});
    this.migrate();
    this.save();
    this.opts.log && this.opts.log.info('store', '商店数据目录 ' + this.root);
    return this;
  }

  migrate() {
    const d = this.data || (this.data = {});
    if (!d.categories || typeof d.categories !== 'object') d.categories = {};
    KINDS.forEach((kind) => {
      if (!Array.isArray(d.categories[kind]) || !d.categories[kind].length) {
        d.categories[kind] = DEFAULT_CATEGORIES[kind].slice();
      } else {
        d.categories[kind] = d.categories[kind].map((x) => clean(x, 30)).filter(Boolean).slice(0, 50);
      }
    });
    if (!Array.isArray(d.submissions)) d.submissions = [];
    if (!Array.isArray(d.audit)) d.audit = [];
    if (!d.settings || typeof d.settings !== 'object') d.settings = {};
    if (!Array.isArray(d.settings.proxies) || !d.settings.proxies.length) {
      d.settings.proxies = DEFAULT_PROXIES.slice();
    }
    d.settings.proxies = d.settings.proxies.map((x) => clean(x, 200)).filter((x) => /^https?:\/\//i.test(x)).slice(0, 10);
    if (!d.settings.github || typeof d.settings.github !== 'object') {
      d.settings.github = {
        owner: clean(process.env.JZ_STORE_GITHUB_OWNER || 'xiezhoukf224', 60),
        repo: clean(process.env.JZ_STORE_GITHUB_REPO || 'jz-store', 80),
        branch: 'main',
      };
    }
    if (!d.settings.github.owner) d.settings.github.owner = 'xiezhoukf224';
    if (!d.settings.github.repo) d.settings.github.repo = 'jz-store';
    if (!d.settings.github.branch) d.settings.github.branch = 'main';
    d.submissions.forEach((s) => {
      if (!s.status || STATUSES.indexOf(s.status) < 0) s.status = 'pending';
      if (!Array.isArray(s.screenshots)) s.screenshots = [];
      if (s.kind === 'font') {
        const ext = path.extname(String(s.filename || '')).toLowerCase();
        if (FONT_TYPES[ext]) {
          s.fontExt = s.fontExt || ext;
          s.fontFormat = s.fontFormat || FONT_TYPES[ext].format;
          s.contentType = s.contentType || FONT_TYPES[ext].mime;
        }
      }
    });
  }

  save() { writeJson(this.dataFile, this.data); }
  audit(actor, action, detail) {
    const item = {
      id: crypto.randomBytes(6).toString('hex'),
      at: now(),
      actorId: actor ? String(actor.id || '') : '',
      actorEmail: actor ? String(actor.email || '') : '',
      action: clean(action, 80),
      detail: detail == null ? '' : clean(typeof detail === 'string' ? detail : JSON.stringify(detail), 2000),
    };
    this.data.audit.unshift(item);
    this.data.audit = this.data.audit.slice(0, 2000);
  }

  roleOf(user) {
    if (!user) return 'user';
    if (String(user.email || '').toLowerCase() === SUPER_EMAIL) return 'super';
    if (user.role === 'super' || user.role === 'admin' || user.owner) return user.role === 'super' ? 'super' : 'admin';
    return 'user';
  }

  isStaff(user) { return this.roleOf(user) !== 'user'; }
  isSuper(user) { return this.roleOf(user) === 'super'; }

  categories(kind) {
    if (kind && KINDS.indexOf(kind) >= 0) return this.data.categories[kind].slice();
    const out = {};
    KINDS.forEach((k) => { out[k] = this.data.categories[k].slice(); });
    return out;
  }

  setCategories(actor, kind, list) {
    if (!this.isSuper(actor)) throw new Error('只有超级管理员能修改分类');
    if (KINDS.indexOf(kind) < 0) throw new Error('分类类型不对');
    const values = (Array.isArray(list) ? list : []).map((x) => clean(x, 30)).filter(Boolean);
    if (!values.length) throw new Error('至少保留一个分类');
    if (values.length > 50) throw new Error('分类最多 50 个');
    this.data.categories[kind] = Array.from(new Set(values));
    this.invalidateCatalog();
    this.audit(actor, 'categories.update', { kind, values: this.data.categories[kind] });
    this.save();
    if (this.githubToken()) this.publishCatalog().catch(() => {});
    return this.categories(kind);
  }

  settings(actor) {
    if (!this.isSuper(actor)) throw new Error('只有超级管理员能查看商店发布设置');
    const g = this.data.settings.github;
    return {
      proxies: this.data.settings.proxies.slice(),
      github: { owner: g.owner, repo: g.repo, branch: g.branch || 'main' },
      hasToken: !!this.githubToken(),
      root: this.root,
    };
  }

  updateSettings(actor, body) {
    if (!this.isSuper(actor)) throw new Error('只有超级管理员能修改商店发布设置');
    const b = body || {};
    if (Array.isArray(b.proxies)) {
      const list = b.proxies.map((x) => clean(x, 200)).filter((x) => /^https?:\/\//i.test(x));
      if (!list.length) throw new Error('至少保留一条下载线路');
      this.data.settings.proxies = Array.from(new Set(list)).slice(0, 10);
    }
    if (b.github && typeof b.github === 'object') {
      const g = this.data.settings.github;
      if (b.github.owner != null) g.owner = clean(b.github.owner, 60);
      if (b.github.repo != null) g.repo = clean(b.github.repo, 80);
      if (b.github.branch != null) g.branch = clean(b.github.branch, 40) || 'main';
      if (b.github.token != null) {
        const token = String(b.github.token || '').trim();
        const secrets = readJson(this.secretFile, {});
        if (token) secrets.githubToken = token;
        else delete secrets.githubToken;
        writeJson(this.secretFile, secrets);
      }
    }
    this.audit(actor, 'store.settings', {
      proxies: this.data.settings.proxies,
      github: this.data.settings.github,
      tokenChanged: !!(b.github && b.github.token != null),
    });
    this.save();
    return this.settings(actor);
  }

  summary(actor) {
    if (!this.isStaff(actor)) throw new Error('仅管理员可用');
    const counts = { pending: 0, approved: 0, rejected: 0, hidden: 0, superseded: 0 };
    this.data.submissions.forEach((s) => { if (counts[s.status] != null) counts[s.status] += 1; });
    return {
      counts,
      total: this.data.submissions.length,
      github: this.data.settings.github.owner + '/' + this.data.settings.github.repo,
      hasToken: !!this.githubToken(),
      categories: this.categories(),
    };
  }

  submit(user, kind, buf, meta, inspectPlugin) {
    if (!user) throw new Error('请先登录');
    if (KINDS.indexOf(kind) < 0) throw new Error('类型不对');
    const role = this.roleOf(user);
    if (role === 'user') {
      if (user.banned) throw new Error('账号已被封禁');
      if (!user.createdAt || now() - Number(user.createdAt) < LIMITS.accountAge) {
        throw new Error('账号注册满 24 小时后才能投稿');
      }
    }
    if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('没有收到文件');
    if (buf.length > LIMITS[kind]) {
      const message = kind === 'plugin' ? '插件 ZIP 不能超过 20MB'
        : kind === 'theme' ? '主题 JSON 不能超过 1MB' : '字体文件不能超过 12MB';
      throw new Error(message);
    }
    const m = meta && typeof meta === 'object' ? meta : {};
    const name = clean(m.name, 60);
    const description = clean(m.description, 600);
    if (!name || name.length < 2) throw new Error('请填写 2–60 字的名称');
    if (!description || description.length < 10) throw new Error('请填写至少 10 字的简介');

    let id = clean(m.id, 48).toLowerCase();
    let version = clean(m.version, 24);
    let manifest = null;
    let warnings = [];
    let fontExt = '';
    let fontFormat = '';
    let contentType = '';
    if (kind === 'plugin') {
      if (typeof inspectPlugin !== 'function') throw new Error('插件检查器未就绪');
      const inspected = inspectPlugin(buf, m.filename || 'plugin.zip');
      manifest = inspected.manifest;
      warnings = inspected.warnings || [];
      id = manifest.id;
      version = manifest.version;
      contentType = 'application/zip';
    } else if (kind === 'theme') {
      const parsed = this.validateThemeBuffer(buf);
      id = parsed.id;
      version = parsed.version;
      warnings = parsed.warnings;
      contentType = 'application/json';
    } else {
      const font = fontTypeOf(buf);
      if (!font) throw new Error('这不是有效的 TTF / OTF / WOFF / WOFF2 字体文件');
      fontExt = Object.keys(FONT_TYPES).find((ext) => FONT_TYPES[ext] === font) || '.ttf';
      fontFormat = font.format;
      contentType = font.mime;
      id = fontIdFrom(m, name, m.filename || 'font' + fontExt);
    }
    if (!safeId(id)) throw new Error('id 不合法：只能用小写字母、数字、点、下划线、连字符');
    if (!version) version = '1.0.0';
    if (!/^[0-9A-Za-z][0-9A-Za-z._+-]{0,23}$/.test(version)) throw new Error('版本号格式不对');

    if (role === 'user') {
      const pending = this.data.submissions.filter((s) => s.authorId === String(user.id) && s.status === 'pending').length;
      if (pending >= LIMITS.pending) throw new Error('你最多同时有 5 个待审投稿，请等审核完成后再传');
      const since = now() - 24 * 3600 * 1000;
      const today = this.data.submissions.filter((s) => s.authorId === String(user.id) && Number(s.createdAt) >= since).length;
      if (today >= LIMITS.daily) throw new Error('每天最多上传 10 次，请明天再试');
    }

    const same = this.data.submissions.filter((s) => s.kind === kind && s.itemId === id && ['pending', 'approved', 'hidden'].indexOf(s.status) >= 0);
    if (same.some((s) => s.status === 'pending')) throw new Error('这个 id 已经有一个待审版本了，请等审核完成');
    const current = same.find((s) => s.status === 'approved' || s.status === 'hidden');
    if (current && String(current.authorId) !== String(user.id) && role !== 'super') {
      throw new Error('这个 id 已被其他作者占用（id 全局唯一，先到先得）');
    }
    if (current && current.version === version) throw new Error('版本号没有变化，请先修改版本号再提交更新');

    const categoryList = this.data.categories[kind];
    let category = clean(m.category, 30);
    if (!category || categoryList.indexOf(category) < 0) category = categoryList[categoryList.length - 1] || '其他';

    const sid = crypto.randomBytes(8).toString('hex');
    const dir = path.join(this.root, 'submissions', sid);
    fs.mkdirSync(dir, { recursive: true });
    const ext = kind === 'plugin' ? '.zip' : kind === 'theme' ? '.json' : fontExt;
    const filename = safeName(name) + '-' + safeName(version) + ext;
    const file = path.join(dir, 'package' + ext);
    fs.writeFileSync(file, buf);
    const sub = {
      id: sid,
      kind,
      itemId: id,
      name,
      description,
      version,
      category,
      authorId: String(user.id),
      authorEmail: String(user.email || ''),
      authorNickname: clean(user.nickname, 20),
      status: 'pending',
      filename,
      contentType,
      fontExt: fontExt || '',
      fontFormat: fontFormat || '',
      size: buf.length,
      sha256: sha256(buf),
      manifest: manifest || null,
      warnings,
      screenshots: [],
      official: false,
      createdAt: now(),
      updatedAt: now(),
    };
    this.data.submissions.unshift(sub);
    this.audit(user, 'submission.create', { id: sid, kind, itemId: id, version });
    this.save();
    return this.publicSubmission(sub, { includeEmail: true });
  }

  validateThemeBuffer(buf) {
    if (buf.length > LIMITS.theme) throw new Error('主题 JSON 不能超过 1MB');
    let raw;
    try { raw = JSON.parse(buf.toString('utf8')); } catch (e) { throw new Error('主题文件不是合法 JSON'); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('主题文件必须是一个 JSON 对象');
    const id = clean(raw.id, 48).toLowerCase();
    if (!safeId(id)) throw new Error('主题 id 只能包含字母、数字、点、下划线、短横线，长度 2–48');
    const name = clean(raw.name, 60);
    if (!name) throw new Error('主题缺少 name');
    const base = raw.base === 'light' ? 'light' : raw.base === 'dark' ? 'dark' : '';
    if (!base) throw new Error('主题 base 必须是 light 或 dark');
    if (raw.variables != null) {
      if (!raw.variables || typeof raw.variables !== 'object' || Array.isArray(raw.variables)) throw new Error('variables 必须是对象');
      const entries = Object.entries(raw.variables);
      if (entries.length > 100) throw new Error('variables 最多 100 项');
      entries.forEach(([key, value]) => {
        if (!/^--[a-z0-9_-]+$/i.test(key)) throw new Error('CSS 变量名不合法：' + key);
        if (!clean(value, 500)) throw new Error('CSS 变量 ' + key + ' 的值不能为空');
      });
    }
    const css = raw.css == null ? '' : String(raw.css);
    if (css.length > LIMITS.css) throw new Error('CSS 不能超过 512KB');
    this.checkCss(css);
    if (!css.trim() && !(raw.variables && Object.keys(raw.variables).length)) throw new Error('至少提供 variables 或 css 其中一项');
    const warnings = [];
    if (/expression\s*\(/i.test(css)) warnings.push('CSS 含有 expression()，可能执行脚本');
    if (css.length > 200 * 1024) warnings.push('CSS 较大，可能影响加载速度');
    return {
      id,
      version: clean(raw.version, 24) || '1.0.0',
      name,
      warnings,
      json: raw,
    };
  }

  checkCss(css) {
    const text = String(css || '');
    if (/@import\b/i.test(text)) throw new Error('主题 CSS 禁止使用 @import');
  }

  addScreenshot(user, id, buf, filename) {
    const sub = this.data.submissions.find((s) => s.id === String(id));
    if (!sub) throw new Error('投稿不存在');
    if (String(sub.authorId) !== String(user.id) && !this.isStaff(user)) throw new Error('无权修改这个投稿');
    if (!this.isStaff(user) && sub.status !== 'pending') throw new Error('只有待审投稿可以补图');
    if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('没有收到图片');
    if (buf.length > LIMITS.screenshot) throw new Error('图片不能超过 2MB');
    const kind = imageKind(buf);
    if (!kind) throw new Error('只支持 JPG / PNG 图片');
    if (sub.screenshots.length >= 3) throw new Error('最多上传 3 张截图');
    const name = crypto.randomBytes(6).toString('hex') + '.' + kind;
    const dir = path.join(this.shotsDir, sub.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), buf);
    sub.screenshots.push({ name, kind, size: buf.length, sha256: sha256(buf) });
    sub.updatedAt = now();
    this.audit(user, 'submission.screenshot', { id: sub.id, name });
    this.save();
    return sub.screenshots.map((x) => ({ url: '/api/store/shot/' + sub.id + '/' + x.name, name: x.name }));
  }

  screenshotFile(id, name) {
    const sub = this.data.submissions.find((s) => s.id === String(id));
    if (!sub) return null;
    const shot = sub.screenshots.find((x) => x.name === String(name));
    if (!shot) return null;
    const file = path.join(this.shotsDir, sub.id, shot.name);
    if (!fs.existsSync(file)) return null;
    return { file, contentType: shot.kind === 'png' ? 'image/png' : 'image/jpeg' };
  }

  publicSubmission(sub, opts) {
    const o = opts || {};
    const role = this.authorRole(sub);
    const author = this.authorInfo(sub);
    return {
      id: sub.id,
      kind: sub.kind,
      itemId: sub.itemId,
      name: sub.name,
      description: sub.description,
      version: sub.version,
      category: sub.category,
      status: sub.status,
      official: !!sub.official,
      author,
      authorRole: role,
      size: sub.size,
      sha256: sub.sha256,
      filename: sub.filename || '',
      contentType: sub.contentType || '',
      font: sub.kind === 'font' ? {
        format: sub.fontFormat || '',
        ext: this.packageExtension(sub),
      } : null,
      warnings: sub.warnings || [],
      permissions: sub.manifest && Array.isArray(sub.manifest.permissions) ? sub.manifest.permissions : [],
      manifest: sub.manifest || null,
      screenshots: (sub.screenshots || []).map((x) => ({ url: '/api/store/shot/' + sub.id + '/' + x.name, name: x.name })),
      reviewedBy: sub.reviewedBy || '',
      reviewedByName: sub.reviewedByName || '',
      reviewedAt: sub.reviewedAt || 0,
      rejectReason: sub.rejectReason || '',
      selfReview: !!sub.selfReview,
      officialReview: !!sub.officialReview,
      createdAt: sub.createdAt,
      updatedAt: sub.updatedAt,
      publishedAt: sub.publishedAt || 0,
      published: !!sub.published,
      publishError: sub.publishError || '',
      supersededBy: sub.supersededBy || '',
      ...(o.includeEmail ? { authorEmail: sub.authorEmail } : {}),
    };
  }

  authorRole(sub) {
    const u = this.opts.accounts && this.opts.accounts.findById(sub.authorId);
    return u ? this.roleOf(u) : 'user';
  }

  authorInfo(sub) {
    const u = this.opts.accounts && this.opts.accounts.findById(sub.authorId);
    const nickname = u ? clean(u.nickname, 20) : clean(sub.authorNickname, 20);
    const base = this.publicBaseUrl();
    let avatarUrl = '';
    if (u && u.avatar) avatarUrl = base + '/api/user/avatar/' + encodeURIComponent(u.id) + '?v=' + encodeURIComponent(u.avatarVersion || u.avatar);
    return {
      id: String(sub.authorId),
      nickname: nickname || '匿名作者',
      avatarUrl,
      role: u ? this.roleOf(u) : 'user',
    };
  }

  publicBaseUrl() {
    return clean(process.env.JZ_PUBLIC_BASE_URL || this.opts.publicBaseUrl || '', 300).replace(/\/+$/, '');
  }

  mySubmissions(user) {
    const userId = String(user.id);
    return this.data.submissions
      .filter((s) => String(s.authorId) === userId)
      .sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
      .map((s) => this.publicSubmission(s, { includeEmail: true }));
  }

  adminList(actor, filter) {
    if (!this.isStaff(actor)) throw new Error('仅管理员可用');
    const f = filter || {};
    let list = this.data.submissions.slice();
    if (f.status && f.status !== 'all') list = list.filter((s) => s.status === f.status);
    if (f.kind && KINDS.indexOf(f.kind) >= 0) list = list.filter((s) => s.kind === f.kind);
    if (f.q) {
      const q = String(f.q).toLowerCase();
      list = list.filter((s) => (s.name + ' ' + s.itemId + ' ' + s.authorEmail).toLowerCase().indexOf(q) >= 0);
    }
    return list.sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
      .map((s) => this.publicSubmission(s, { includeEmail: true }));
  }

  adminDetail(actor, id) {
    if (!this.isStaff(actor)) throw new Error('仅管理员可用');
    const sub = this.data.submissions.find((s) => s.id === String(id));
    if (!sub) throw new Error('投稿不存在');
    return Object.assign(this.publicSubmission(sub, { includeEmail: true }), {
      downloadUrl: '/api/admin/store/submissions/' + sub.id + '/file',
      audit: this.data.audit.filter((a) => a.detail && a.detail.indexOf(sub.id) >= 0).slice(0, 30),
    });
  }

  review(actor, id, action, opts) {
    if (!this.isStaff(actor)) throw new Error('仅管理员可用');
    const sub = this.data.submissions.find((s) => s.id === String(id));
    if (!sub) throw new Error('投稿不存在');
    if (sub.status !== 'pending') throw new Error('这个投稿已经审核过了');
    const role = this.roleOf(actor);
    const own = String(sub.authorId) === String(actor.id);
    if (own && role !== 'super') throw new Error('不能审核自己的投稿');
    const act = String(action || '');
    if (act !== 'approve' && act !== 'reject') throw new Error('审核动作不对');
    let reason = clean(opts && opts.reason, 500);
    if (act === 'reject' && !reason) throw new Error('拒绝必须填写原因');
    const official = !!(opts && opts.official);
    if (official && role !== 'super') throw new Error('只有超级管理员能设置官方标识');
    const willOfficial = official || sub.official;
    if (act === 'approve' && own && role === 'super' && !willOfficial) {
      throw new Error('不能审核自己的投稿；官方包请先标记为官方再自审');
    }
    sub.official = willOfficial;
    sub.reviewedBy = String(actor.id);
    sub.reviewedByName = clean(actor.nickname, 20) || clean(actor.email, 60) || '管理员';
    sub.reviewedAt = now();
    sub.reviewNote = reason;
    sub.selfReview = own && act === 'approve';
    sub.officialReview = sub.selfReview && sub.official;
    if (act === 'reject') {
      sub.status = 'rejected';
      sub.rejectReason = reason;
      this.invalidateCatalog();
      this.audit(actor, 'submission.reject', { id: sub.id, reason });
      this.save();
      return this.publicSubmission(sub, { includeEmail: true });
    }

    sub.status = 'approved';
    sub.approvedAt = now();
    sub.published = false;
    sub.publishError = '';
    this.data.submissions.forEach((other) => {
      if (other.id !== sub.id && other.kind === sub.kind && other.itemId === sub.itemId
        && ['approved', 'hidden'].indexOf(other.status) >= 0) {
        other.status = 'superseded';
        other.supersededBy = sub.id;
        other.updatedAt = now();
      }
    });
    this.audit(actor, 'submission.approve', {
      id: sub.id, official: sub.official, selfReview: sub.selfReview,
    });
    this.invalidateCatalog();
    this.save();
    try {
      this.publish(sub).catch((e) => {
        sub.publishError = e && e.message ? e.message : String(e);
        this.save();
        this.opts.log && this.opts.log.warn('store', '发布失败 ' + sub.itemId + ': ' + sub.publishError);
      });
    } catch (e) {
      sub.publishError = e && e.message ? e.message : String(e);
      this.save();
    }
    return this.publicSubmission(sub, { includeEmail: true });
  }

  hide(actor, id, hidden) {
    if (!this.isStaff(actor)) throw new Error('仅管理员可用');
    const sub = this.data.submissions.find((s) => s.id === String(id));
    if (!sub) throw new Error('投稿不存在');
    if (sub.status !== 'approved' && sub.status !== 'hidden') throw new Error('只有已上架的条目能下架');
    sub.status = hidden ? 'hidden' : 'approved';
    sub.hiddenAt = hidden ? now() : 0;
    sub.hiddenBy = hidden ? String(actor.id) : '';
    this.invalidateCatalog();
    this.audit(actor, hidden ? 'submission.hide' : 'submission.unhide', { id: sub.id });
    this.save();
    this.publishCatalog().catch((e) => {
      sub.publishError = e && e.message ? e.message : String(e);
      this.save();
    });
    return this.publicSubmission(sub, { includeEmail: true });
  }

  setOfficial(actor, id, official) {
    if (!this.isSuper(actor)) throw new Error('只有超级管理员能设置官方标识');
    const sub = this.data.submissions.find((s) => s.id === String(id));
    if (!sub) throw new Error('投稿不存在');
    sub.official = !!official;
    this.invalidateCatalog();
    this.audit(actor, 'submission.official', { id: sub.id, official: sub.official });
    this.save();
    if (sub.status === 'approved' || sub.status === 'hidden') this.publishCatalog().catch(() => {});
    return this.publicSubmission(sub, { includeEmail: true });
  }

  retryPublish(actor, id) {
    if (!this.isStaff(actor)) throw new Error('仅管理员可用');
    const sub = this.data.submissions.find((s) => s.id === String(id));
    if (!sub) throw new Error('投稿不存在');
    if (sub.status !== 'approved') throw new Error('只有已通过且已上架的条目能重试发布');
    this.publish(sub).catch(() => {});
    return { queued: true };
  }

  currentItems() {
    return this.data.submissions
      .filter((s) => s.status === 'approved')
      .sort((a, b) => Number(b.publishedAt || b.approvedAt || b.createdAt) - Number(a.publishedAt || a.approvedAt || a.createdAt));
  }

  buildCatalog() {
    const items = this.currentItems().map((s) => this.catalogItem(s));
    return {
      schema: 1,
      name: 'JZ 商店',
      generatedAt: now(),
      repository: this.repoSlug(),
      categories: this.categories(),
      items,
    };
  }

  catalogItem(s) {
    const author = this.authorInfo(s);
    const assetUrl = s.githubAssetUrl || '';
    return {
      id: s.id,
      itemId: s.itemId,
      kind: s.kind,
      name: s.name,
      description: s.description,
      version: s.version,
      category: s.category,
      official: !!s.official,
      reviewed: true,
      reviewedBy: s.reviewedByName || '',
      reviewedAt: s.reviewedAt || 0,
      selfReview: !!s.selfReview,
      author: {
        id: author.id,
        nickname: author.nickname,
        avatarUrl: author.avatarUrl,
        role: author.role,
      },
      permissions: s.manifest && Array.isArray(s.manifest.permissions) ? s.manifest.permissions : [],
      manifest: s.manifest || null,
      sha256: s.sha256,
      size: s.size,
      filename: s.filename,
      contentType: s.contentType || '',
      font: s.kind === 'font' ? {
        format: s.fontFormat || '',
        ext: this.packageExtension(s),
      } : null,
      assetUrl,
      downloadUrls: this.downloadUrls(assetUrl),
      screenshots: (s.screenshots || []).map((x) => x.githubUrl || ''),
      publishedAt: s.publishedAt || s.approvedAt || s.createdAt,
      localFile: '/api/store/file/' + s.id,
    };
  }

  repoSlug() {
    const g = this.data.settings.github;
    return g.owner + '/' + g.repo;
  }

  downloadUrls(assetUrl) {
    if (!assetUrl) return [];
    const list = [];
    this.data.settings.proxies.forEach((p) => {
      if (p && /^https?:\/\//i.test(p)) list.push(p.replace(/\/+$/, '') + '/' + assetUrl);
    });
    list.push(assetUrl);
    return Array.from(new Set(list));
  }

  catalog() {
    // 不能在本机有条目时回退到远端：远端可能被测试环境/旧实例发布过，会把正式条目覆盖掉。
    const local = this.buildCatalog();
    if (local.items.length) return Promise.resolve(local);
    return this.refreshRemoteCatalog()
      .then((remote) => (remote && Array.isArray(remote.items) && remote.items.length ? this.withLiveAuthors(remote) : local))
      .catch(() => local);
  }

  authorChanged(user) {
    this.invalidateCatalog();
    const affected = this.data.submissions.some((s) => String(s.authorId) === String(user && user.id)
      && (s.status === 'approved' || s.status === 'hidden'));
    if (affected && this.githubToken()) {
      this.publishCatalog().catch((e) => {
        this.opts.log && this.opts.log.warn('store', '作者资料变更后重发目录失败: ' + (e && e.message ? e.message : e));
      });
    }
  }

  invalidateCatalog() {
    this.remoteCatalog = null;
    this.remoteAt = 0;
    this.remoteBlockedUntil = now() + 30000;
  }

  withLiveAuthors(catalog) {
    const out = JSON.parse(JSON.stringify(catalog));
    const items = Array.isArray(out.items) ? out.items : [];
    items.forEach((it) => {
      const id = it && it.author && it.author.id;
      if (!id) return;
      const u = this.opts.accounts && this.opts.accounts.findById(id);
      if (!u) return;
      it.author = this.authorInfo({ authorId: id, authorNickname: it.author.nickname || '' });
    });
    return out;
  }

  async refreshRemoteCatalog() {
    if (now() < this.remoteBlockedUntil) return null;
    if (this.remoteCatalog && now() - this.remoteAt < 60000) return this.remoteCatalog;
    const g = this.data.settings.github;
    if (!g || !g.owner || !g.repo) return null;
    const raw = 'https://raw.githubusercontent.com/' + encodeURIComponent(g.owner) + '/' + encodeURIComponent(g.repo)
      + '/' + encodeURIComponent(g.branch || 'main') + '/catalog.json';
    const urls = this.data.settings.proxies.map((p) => p.replace(/\/+$/, '') + '/' + raw).concat([raw]);
    for (const u of urls) {
      try {
        const r = await this.fetchUrl(u, 8000);
        if (!r.ok) continue;
        const j = JSON.parse(r.buf.toString('utf8'));
        if (j && Array.isArray(j.items)) {
          this.remoteCatalog = j;
          this.remoteAt = now();
          return j;
        }
      } catch (e) {  }
    }
    return null;
  }

  async fetchUrl(url, timeoutMs) {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), timeoutMs || 15000);
    try {
      const r = await fetch(url, { signal: c.signal, redirect: 'follow', headers: { 'User-Agent': 'JZClient-Store/1.0' } });
      const buf = Buffer.from(await r.arrayBuffer());
      return { ok: r.ok, status: r.status, buf, headers: r.headers };
    } finally { clearTimeout(t); }
  }

  findItem(id) {
    return this.data.submissions.find((s) => s.id === String(id)) || null;
  }

  packageExtension(sub) {
    if (!sub) return '.zip';
    if (sub.kind === 'plugin') return '.zip';
    if (sub.kind === 'theme') return '.json';
    return FONT_TYPES[sub.fontExt] ? sub.fontExt : '.ttf';
  }

  packageFile(sub) {
    return path.join(this.root, 'submissions', sub.id, 'package' + this.packageExtension(sub));
  }

  async fetchPackage(sub, opts) {
    if (!sub || sub.status !== 'approved') throw new Error('这个条目不在商店里');
    const max = LIMITS[sub.kind] || LIMITS.plugin;
    const local = this.packageFile(sub);
    if (fs.existsSync(local)) {
      const buf = fs.readFileSync(local);
      if (buf.length > max) throw new Error('文件超过大小限制');
      if (sha256(buf) !== sub.sha256) throw new Error('本地包校验失败');
      return { buf, filename: sub.filename, contentType: sub.contentType, source: 'local' };
    }
    const urls = this.downloadUrls(sub.githubAssetUrl);
    if (!urls.length) throw new Error('这个条目没有可用的下载地址');
    let last = '';
    for (const u of urls) {
      try {
        const r = await this.fetchUrl(u, 30000);
        if (!r.ok) { last = 'HTTP ' + r.status; continue; }
        if (r.buf.length > max) { last = '文件超过大小限制'; continue; }
        if (sha256(r.buf) !== sub.sha256) { last = 'SHA-256 校验失败'; continue; }
        return { buf: r.buf, filename: sub.filename, contentType: sub.contentType, source: u };
      } catch (e) { last = e && e.message ? e.message : String(e); }
    }
    throw new Error('所有下载线路都失败了' + (last ? '（' + last + '）' : ''));
  }

  async install(user, id, pushPlugin) {
    if (!user) throw new Error('请先登录');
    const sub = this.findItem(id);
    if (!sub) throw new Error('条目不存在');
    if (sub.status !== 'approved') throw new Error('这个条目当前不可安装');
    const pkg = await this.fetchPackage(sub);
    if (sub.kind === 'theme') {
      let theme;
      try { theme = JSON.parse(pkg.buf.toString('utf8')); } catch (e) { throw new Error('主题 JSON 损坏'); }
      return { kind: 'theme', theme, filename: pkg.filename, sha256: sub.sha256, source: pkg.source };
    }
    if (sub.kind === 'font') {
      return {
        kind: 'font',
        font: {
          itemId: sub.itemId,
          name: sub.name,
          version: sub.version,
          mime: sub.contentType || 'font/ttf',
          ext: this.packageExtension(sub),
          data: pkg.buf.toString('base64'),
        },
        filename: pkg.filename,
        sha256: sub.sha256,
        source: pkg.source,
      };
    }
    if (typeof pushPlugin !== 'function') throw new Error('插件安装器未就绪');
    const result = await pushPlugin(user, pkg.buf, pkg.filename, sub);
    return { kind: 'plugin', result, filename: pkg.filename, sha256: sub.sha256, source: pkg.source };
  }

  githubToken() {
    if (process.env.JZ_GITHUB_TOKEN) return String(process.env.JZ_GITHUB_TOKEN).trim();
    const s = readJson(this.secretFile, {});
    return String(s.githubToken || '').trim();
  }

  ghHeaders(extra) {
    const h = Object.assign({
      'Accept': 'application/vnd.github+json',
      'Authorization': 'Bearer ' + this.githubToken(),
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'JZClient-Store/1.0',
    }, extra || {});
    return h;
  }

  async gh(method, apiPath, body, opts) {
    if (!this.githubToken()) throw new Error('未配置 JZ_GITHUB_TOKEN，暂时不能发布到 GitHub');
    const url = /^https?:\/\//i.test(apiPath) ? apiPath : 'https://api.github.com' + apiPath;
    const headers = this.ghHeaders((opts && opts.headers) || {});
    let payload = body;
    if (body != null && !Buffer.isBuffer(body) && typeof body !== 'string') {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const r = await fetch(url, { method, headers, body: payload });
    const text = await r.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) {  }
    if (!r.ok) {
      const msg = (json && (json.message || json.error)) || text.slice(0, 300) || ('HTTP ' + r.status);
      const err = new Error('GitHub ' + r.status + ': ' + msg);
      err.status = r.status;
      err.body = json;
      throw err;
    }
    return json;
  }

  async ensureRepo() {
    const g = this.data.settings.github;
    try {
      return await this.gh('GET', '/repos/' + encodeURIComponent(g.owner) + '/' + encodeURIComponent(g.repo));
    } catch (e) {
      if (e.status !== 404) throw e;
    }
    // 用当前 token 的用户建仓库；owner 配的是别人时 GitHub 会返回 403。
    const created = await this.gh('POST', '/user/repos', {
      name: g.repo,
      private: false,
      auto_init: true,
      description: 'JZClient 插件 / 主题商店目录与发布资产',
    });
    g.owner = String((created.owner && created.owner.login) || g.owner);
    this.save();
    return created;
  }

  async publish(sub) {
    if (!this.githubToken()) throw new Error('未配置 JZ_GITHUB_TOKEN');
    await this.ensureRepo();
    const g = this.data.settings.github;
    const tag = safeName('store-' + sub.kind + '-' + sub.itemId + '-v' + sub.version).toLowerCase();
    let release = null;
    try {
      release = await this.gh('GET', '/repos/' + encodeURIComponent(g.owner) + '/' + encodeURIComponent(g.repo) + '/releases/tags/' + encodeURIComponent(tag));
    } catch (e) {
      if (e.status !== 404) throw e;
    }
    if (!release) {
      release = await this.gh('POST', '/repos/' + encodeURIComponent(g.owner) + '/' + encodeURIComponent(g.repo) + '/releases', {
        tag_name: tag,
        target_commitish: g.branch || 'main',
        name: sub.name + ' v' + sub.version,
        body: sub.description + '\n\n由 JZ 商店审核通过后自动发布。',
        draft: false,
        prerelease: false,
      });
    }
    const assets = await this.gh('GET', '/repos/' + encodeURIComponent(g.owner) + '/' + encodeURIComponent(g.repo) + '/releases/' + release.id + '/assets');
    const assetName = safeName(sub.kind + '-' + sub.itemId + '-' + sub.version + this.packageExtension(sub));
    let asset = (assets || []).find((a) => a.name === assetName);
    if (!asset) {
      const local = this.packageFile(sub);
      if (!fs.existsSync(local)) throw new Error('本地包不存在，无法发布');
      const buf = fs.readFileSync(local);
      const r = await fetch('https://uploads.github.com/repos/' + encodeURIComponent(g.owner) + '/' + encodeURIComponent(g.repo)
        + '/releases/' + release.id + '/assets?name=' + encodeURIComponent(assetName), {
        method: 'POST',
        headers: this.ghHeaders({ 'Content-Type': 'application/octet-stream', 'Content-Length': String(buf.length) }),
        body: buf,
      });
      const text = await r.text();
      try { asset = text ? JSON.parse(text) : null; } catch (e) { asset = null; }
      if (!r.ok || !asset) throw new Error('上传 Release 资产失败：HTTP ' + r.status + ' ' + text.slice(0, 200));
    }
    sub.githubAssetUrl = asset.browser_download_url;
    sub.githubRelease = release.html_url || '';
    sub.githubTag = tag;
    sub.published = true;
    sub.publishedAt = sub.publishedAt || now();
    sub.publishError = '';

    for (let i = 0; i < (sub.screenshots || []).length; i += 1) {
      const shot = sub.screenshots[i];
      if (shot.githubUrl) continue;
      const file = path.join(this.shotsDir, sub.id, shot.name);
      if (!fs.existsSync(file)) continue;
      const shotName = safeName('shot-' + sub.itemId + '-' + sub.version + '-' + (i + 1) + '.' + shot.kind);
      let found = (await this.gh('GET', '/repos/' + encodeURIComponent(g.owner) + '/' + encodeURIComponent(g.repo)
        + '/releases/' + release.id + '/assets')).find((a) => a.name === shotName);
      if (!found) {
        const buf = fs.readFileSync(file);
        const r = await fetch('https://uploads.github.com/repos/' + encodeURIComponent(g.owner) + '/' + encodeURIComponent(g.repo)
          + '/releases/' + release.id + '/assets?name=' + encodeURIComponent(shotName), {
          method: 'POST',
          headers: this.ghHeaders({ 'Content-Type': shot.kind === 'png' ? 'image/png' : 'image/jpeg', 'Content-Length': String(buf.length) }),
          body: buf,
        });
        const text = await r.text();
        try { found = text ? JSON.parse(text) : null; } catch (e) { found = null; }
        if (!r.ok || !found) continue;
      }
      shot.githubUrl = found.browser_download_url;
    }
    this.save();
    await this.publishCatalog();
    this.opts.log && this.opts.log.info('store', '已发布 ' + sub.kind + ' ' + sub.itemId + ' v' + sub.version);
    return sub;
  }

  async publishCatalog() {
    if (!this.githubToken()) throw new Error('未配置 JZ_GITHUB_TOKEN');
    await this.ensureRepo();
    const g = this.data.settings.github;
    const catalog = this.buildCatalog();
    writeJson(this.catalogFile, catalog);
    const body = Buffer.from(JSON.stringify(catalog, null, 2) + '\n', 'utf8').toString('base64');
    let sha = null;
    try {
      const cur = await this.gh('GET', '/repos/' + encodeURIComponent(g.owner) + '/' + encodeURIComponent(g.repo)
        + '/contents/catalog.json?ref=' + encodeURIComponent(g.branch || 'main'));
      sha = cur && cur.sha;
    } catch (e) {
      if (e.status !== 404) throw e;
    }
    const payload = {
      message: 'chore(store): update catalog',
      content: body,
      branch: g.branch || 'main',
    };
    if (sha) payload.sha = sha;
    await this.gh('PUT', '/repos/' + encodeURIComponent(g.owner) + '/' + encodeURIComponent(g.repo) + '/contents/catalog.json', payload);
    this.remoteCatalog = catalog;
    this.remoteAt = now();
    this.remoteBlockedUntil = 0;
    return catalog;
  }

  publicItem(id) {
    const sub = this.findItem(id);
    if (!sub || sub.status !== 'approved') return null;
    return this.catalogItem(sub);
  }
}

module.exports = { Store, LIMITS, DEFAULT_CATEGORIES, REJECT_REASONS, SUPER_EMAIL };
