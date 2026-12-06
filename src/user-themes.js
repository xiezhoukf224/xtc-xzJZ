const fs = require('fs');
const path = require('path');

const MAX_THEMES = 50;
const MAX_CSS = 512 * 1024;
const MAX_VARIABLES = 100;
const MAX_VALUE = 500;

function text(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function variablesCss(id, variables) {
  if (!variables || typeof variables !== 'object' || Array.isArray(variables)) return '';
  const entries = Object.entries(variables);
  if (entries.length > MAX_VARIABLES) throw new Error('主题变量不能超过 ' + MAX_VARIABLES + ' 项');
  const lines = entries.map(([key, value]) => {
    if (!/^--[a-z0-9_-]+$/i.test(key)) throw new Error('主题变量名不合法: ' + key);
    const v = text(value, MAX_VALUE);
    if (!v) throw new Error('主题变量 ' + key + ' 的值不能为空');
    return '  ' + key + ': ' + v + ';';
  });
  if (!lines.length) return '';
  return ':root[data-custom-theme="' + id + '"] {\n' + lines.join('\n') + '\n}';
}

function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

function normalize(input, touch) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('主题格式不对');
  const id = text(input.id, 48).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{1,47}$/.test(id)) throw new Error('主题 id 不合法');
  const name = text(input.name, 60);
  if (!name) throw new Error('主题缺少名称');
  const base = input.base === 'light' ? 'light' : input.base === 'dark' ? 'dark' : '';
  if (!base) throw new Error('主题 base 必须是 light 或 dark');
  const rawCss = text(input.css, MAX_CSS);
  if (String(input.css || '').length > MAX_CSS) throw new Error('主题 CSS 不能超过 512KB');
  const generated = variablesCss(id, input.variables);
  const css = [generated, rawCss].filter(Boolean).join('\n\n');
  if (!css) throw new Error('主题至少提供 variables 或 css 其中一项');
  if (css.length > MAX_CSS) throw new Error('主题 CSS 不能超过 512KB');
  if (/@import\b/i.test(css)) throw new Error('主题 CSS 禁止使用 @import');
  return {
    id,
    name,
    author: text(input.author, 60) || '未署名',
    version: text(input.version, 20) || '1.0.0',
    description: text(input.description, 200),
    base,
    themeColor: text(input.themeColor, 100),
    preview: input.preview && typeof input.preview === 'object' ? input.preview : null,
    css,
    createdAt: Number(input.createdAt) > 0 ? Number(input.createdAt) : Date.now(),
    updatedAt: Number(input.updatedAt) > 0
      ? Number(input.updatedAt)
      : (touch ? Date.now() : (Number(input.createdAt) > 0 ? Number(input.createdAt) : Date.now())),
  };
}

class UserThemeLibrary {
  constructor(file) {
    this.file = path.resolve(file);
    this.data = readJson(this.file);
    if (!this.data.themes || typeof this.data.themes !== 'object') this.data.themes = {};
  }

  list(userId) {
    const key = String(userId || '');
    const list = Array.isArray(this.data.themes[key]) ? this.data.themes[key] : [];
    return list.slice().sort((a, b) => Number(b.updatedAt || b.createdAt) - Number(a.updatedAt || a.createdAt));
  }

  save(userId, input) {
    const key = String(userId || '');
    if (!key) throw new Error('未登录');
    const theme = normalize(input, true);
    const list = this.list(key).filter((item) => item.id !== theme.id);
    if (list.length >= MAX_THEMES) throw new Error('每个账号最多保存 ' + MAX_THEMES + ' 个主题');
    list.unshift(theme);
    this.data.themes[key] = list;
    this.persist();
    return theme;
  }

  sync(userId, themes) {
    const key = String(userId || '');
    if (!key) throw new Error('未登录');
    const incoming = Array.isArray(themes) ? themes : [];
    const merged = new Map(this.list(key).map((item) => [item.id, item]));
    incoming.slice(0, MAX_THEMES).forEach((raw) => {
      try {
        const theme = normalize(raw, false);
        const old = merged.get(theme.id);
        if (!old || Number(theme.updatedAt) >= Number(old.updatedAt || 0)) merged.set(theme.id, theme);
      } catch (e) {
      }
    });
    const list = Array.from(merged.values())
      .sort((a, b) => Number(b.updatedAt || b.createdAt) - Number(a.updatedAt || a.createdAt))
      .slice(0, MAX_THEMES);
    this.data.themes[key] = list;
    this.persist();
    return list;
  }

  remove(userId, id) {
    const key = String(userId || '');
    const before = this.list(key);
    const list = before.filter((item) => item.id !== String(id));
    if (list.length === before.length) throw new Error('主题不存在');
    this.data.themes[key] = list;
    this.persist();
    return true;
  }

  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { UserThemeLibrary, MAX_THEMES };
