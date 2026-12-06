// 自定义主题：只在本机浏览器里生效的 JSON + CSS 包。
export type ThemeBase = 'light' | 'dark';
export type Theme = 'light' | 'dark' | `custom:${string}`;

export type ThemePreview = {
  background?: string;
  surface?: string;
  primary?: string;
  text?: string;
};

export type CustomTheme = {
  id: string;
  name: string;
  author: string;
  version: string;
  description: string;
  base: ThemeBase;
  themeColor?: string;
  preview?: ThemePreview;
  css: string;
  createdAt: number;
};

export const CUSTOM_THEMES_KEY = 'jz_custom_themes';
export const THEME_DOC_URL = 'https://github.com/xiezhoukf224/xtc-xzJZ/blob/webui/docs/themes.md';

const MAX_CSS = 512 * 1024;
const MAX_VARIABLES = 100;
const MAX_VALUE = 500;

function checkCss(css: string) {
  if (/@import\b/i.test(css)) throw new Error('主题 CSS 禁止使用 @import');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, max: number) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function normalizePreview(value: unknown): ThemePreview | undefined {
  if (!isRecord(value)) return undefined;
  const preview: ThemePreview = {};
  (['background', 'surface', 'primary', 'text'] as const).forEach((key) => {
    const item = text(value[key], 100);
    if (item) preview[key] = item;
  });
  return Object.keys(preview).length ? preview : undefined;
}

export function normalizeCustomTheme(input: unknown): CustomTheme {
  if (!isRecord(input)) throw new Error('主题文件必须是一个 JSON 对象');
  const id = text(input.id, 48).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{1,47}$/.test(id)) {
    throw new Error('id 只能包含字母、数字、点、下划线、短横线，长度 2–48，且必须以字母或数字开头');
  }
  const name = text(input.name, 60);
  if (!name) throw new Error('缺少主题名称 name');
  const base = input.base === 'light' ? 'light' : input.base === 'dark' ? 'dark' : '';
  if (!base) throw new Error('base 必须是 "light" 或 "dark"');

  const variables: Array<[string, string]> = [];
  if (input.variables != null) {
    if (!isRecord(input.variables)) throw new Error('variables 必须是对象');
    const entries = Object.entries(input.variables);
    if (entries.length > MAX_VARIABLES) throw new Error(`variables 最多 ${MAX_VARIABLES} 项`);
    entries.forEach(([key, value]) => {
      if (!/^--[a-z0-9_-]+$/i.test(key)) throw new Error(`CSS 变量名不合法：${key}`);
      const next = text(value, MAX_VALUE);
      if (!next) throw new Error(`CSS 变量 ${key} 的值不能为空`);
      variables.push([key, next]);
    });
  }

  const rawCss = text(input.css, MAX_CSS);
  if (input.css != null && String(input.css).length > MAX_CSS) {
    throw new Error(`css 不能超过 ${Math.round(MAX_CSS / 1024)} KB`);
  }
  checkCss(rawCss);
  if (!variables.length && !rawCss) throw new Error('至少提供 variables 或 css 其中一项');

  const generated = variables.length
    ? `:root[data-custom-theme="${id}"] {\n${variables.map(([key, value]) => `  ${key}: ${value};`).join('\n')}\n}`
    : '';
  const css = [generated, rawCss].filter(Boolean).join('\n\n');
  checkCss(css);
  const themeColor = text(input.themeColor, 100);
  const preview = normalizePreview(input.preview);
  const createdAt = Number(input.createdAt);

  return {
    id,
    name,
    author: text(input.author, 60) || '未署名',
    version: text(input.version, 20) || '1.0.0',
    description: text(input.description, 200),
    base,
    ...(themeColor ? { themeColor } : {}),
    ...(preview ? { preview } : {}),
    css,
    createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : Date.now(),
  };
}

export function loadCustomThemes(): CustomTheme[] {
  try {
    const raw = localStorage.getItem(CUSTOM_THEMES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => {
        try { return normalizeCustomTheme(item); } catch { return null; }
      })
      .filter((item): item is CustomTheme => !!item);
  } catch {
    return [];
  }
}

export function saveCustomThemes(themes: CustomTheme[]) {
  try { localStorage.setItem(CUSTOM_THEMES_KEY, JSON.stringify(themes)); } catch {  }
}

export function initialTheme(themes: CustomTheme[]): Theme {
  try {
    const stored = localStorage.getItem('jz_theme') || '';
    if (stored === 'light' || stored === 'dark') return stored;
    if (stored.startsWith('custom:') && themes.some((theme) => `custom:${theme.id}` === stored)) {
      return stored as Theme;
    }
  } catch {  }
  return 'dark';
}
