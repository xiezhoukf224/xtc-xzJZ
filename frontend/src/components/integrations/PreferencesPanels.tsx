import React, { useEffect, useRef, useState } from 'react';
import { Download, Image, Link2, Moon, Palette, Pencil, Plus, RefreshCw, Sun, Trash2, Type, Upload, X } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { api, post } from '../../lib/api';
import { useResource } from '../../lib/hooks';
import { normalizeCustomTheme, THEME_DOC_URL, type CustomTheme } from '../../lib/customThemes';
import { getLocalFontBlob, type LocalFontMeta } from '../../lib/localFonts';
import { Badge, Button, Card, ErrorState, Field, Input, LoadingState, Textarea, Toggle, toast } from '../ui';
import { CopyValue, StatusRow, timeLabel } from './shared';

function formatFontSize(size: number) {
  if (size >= 1024 * 1024) return (size / 1024 / 1024).toFixed(1) + ' MB';
  return Math.max(1, Math.round(size / 1024)) + ' KB';
}

const SYSTEM_FONT_STACK = '"PingFang SC","Microsoft YaHei","Segoe UI",system-ui,-apple-system,"Noto Sans SC",sans-serif';

function FontPreview({ variant, serverFont, localFont }: { variant: 'system' | 'server' | 'local'; serverFont?: any; localFont?: LocalFontMeta }) {
  const [family] = useState(() => 'JZPreview' + Math.random().toString(36).slice(2, 8));
  const [ready, setReady] = useState(variant === 'system');
  useEffect(() => {
    if (variant === 'system') { setReady(true); return; }
    let objectUrl = '';
    let cancelled = false;
    const styleId = 'jz-font-preview-' + family;
    const apply = (url: string) => {
      if (cancelled || !url) return;
      let style = document.getElementById(styleId) as HTMLStyleElement | null;
      if (!style) {
        style = document.createElement('style');
        style.id = styleId;
        document.head.appendChild(style);
      }
      style.textContent = `@font-face{font-family:'${family}';src:url(${JSON.stringify(url)});font-display:swap}`;
      setReady(true);
    };
    if (variant === 'server' && serverFont?.url) apply(String(serverFont.url));
    if (variant === 'local' && localFont?.id) {
      getLocalFontBlob(localFont.id).then((blob) => {
        if (!blob || cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        apply(objectUrl);
      }).catch(() => {});
    }
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      document.getElementById(styleId)?.remove();
    };
  }, [family, variant, localFont?.id, serverFont?.url]);
  return <span className="local-font-preview" style={variant === 'system' ? { fontFamily: SYSTEM_FONT_STACK } : ready ? { fontFamily: `'${family}', var(--jz-font, sans-serif)` } : undefined} aria-hidden="true">字体预览 Aa 123</span>;
}

export function LinksPanel() {
  const resource = useResource(() => api('/api/links'));
  const [busy, setBusy] = useState(false);
  const data: any = resource.data;
  const synchronize = async () => {
    const result: any = await post('/api/links/refresh');
    await resource.reload();
    toast(result.notModified ? '链接库没有变化' : `已同步 ${result.count || 0} 条链接`, 'success');
  };
  const sync = async () => {
    setBusy(true);
    try { await synchronize(); }
    catch (error: any) { toast(error.message || '同步失败', 'error'); await resource.reload(); }
    finally { setBusy(false); }
  };
  if (resource.loading && !data) return <LoadingState />;
  if (resource.error) return <ErrorState error={resource.error} onRetry={resource.reload} />;
  if (!data) return null;
  return <Card title={<span className="integration-title"><Link2 size={25} aria-hidden="true" />链接库</span>} className="integration-links-card" description="发送链接卡片时可按关键词查找预设链接。" action={<Badge>{(data.count || 0).toLocaleString()} 条链接</Badge>}>
    <div className="integration-links-layout"><div><StatusRow label="数据来源">{data.source === 'remote' ? '远端下发' : data.source === 'user' ? '本地缓存' : '程序内置'}</StatusRow><CopyValue label="同步地址" value={data.remoteUrl} /><StatusRow label="上次同步">{timeLabel(data.lastSyncAt)}</StatusRow></div>
    <section className="integration-section"><h3>同步管理</h3><Toggle label="每 6 小时自动同步" checked={data.auto !== false} disabled={busy} onChange={async (enabled) => {
      setBusy(true);
      try { await post('/api/links/auto', { auto: enabled }); await resource.reload(); toast(enabled ? '已开启自动同步' : '已关闭自动同步', 'success'); if (enabled) await synchronize(); }
      catch (error: any) { toast(error.message || '更新失败', 'error'); await resource.reload(); }
      finally { setBusy(false); }
    }} /><p className="muted integration-note">关闭自动同步后，仍可随时手动更新。</p><div className="action-row integration-card-actions"><Button loading={busy} onClick={sync}><RefreshCw size={19} className={busy ? 'spin' : ''} />{busy ? '同步中…' : '立即同步'}</Button></div></section></div>
    {data.lastError && <p className="integration-error" role="alert">最近同步失败：{data.lastError}</p>}
    {data.manualHold && <p className="muted integration-note">本地缓存已手动修改，立即同步会使用远端内容覆盖。</p>}
    <p className="muted integration-note">列表由{data.remoteFromEnv ? '云端平台' : '官方链接库'}统一维护，数据地址只读。关闭自动同步后仍可手动同步。</p>
  </Card>;
}

type ThemeDraft = {
  id: string;
  name: string;
  author: string;
  version: string;
  description: string;
  base: 'light' | 'dark';
  primary: string;
  onPrimary: string;
  surface: string;
  containerLow: string;
  onSurface: string;
  onSurfaceVariant: string;
  outline: string;
  outlineVariant: string;
  error: string;
  errorContainer: string;
  onErrorContainer: string;
  radius: number;
};

type ThemeColorKey = 'primary' | 'onPrimary' | 'surface' | 'containerLow' | 'onSurface' | 'onSurfaceVariant' | 'outline' | 'outlineVariant' | 'error' | 'errorContainer' | 'onErrorContainer';

const THEME_DEFAULTS: Record<'light' | 'dark', Record<string, string>> = {
  dark: {
    '--md-primary': '#ffffff',
    '--md-on-primary': '#0b0b0d',
    '--md-primary-container': 'rgba(255, 255, 255, .12)',
    '--md-on-primary-container': '#ffffff',
    '--md-surface': '#050507',
    '--md-container': 'rgba(255, 255, 255, .06)',
    '--md-container-low': 'rgba(22, 22, 27, .62)',
    '--md-container-high': 'rgba(255, 255, 255, .10)',
    '--md-on-surface': '#f7f7f9',
    '--md-on-surface-variant': '#a2a2ac',
    '--md-outline': 'rgba(255, 255, 255, .12)',
    '--md-outline-variant': 'rgba(255, 255, 255, .07)',
    '--md-secondary-container': 'rgba(255, 255, 255, .08)',
    '--md-on-secondary-container': '#cfcfd6',
    '--md-warning-container': '#3a2f18',
    '--md-on-warning-container': '#e8c98a',
    '--md-error': '#ff7f8c',
    '--md-error-container': '#3a1d22',
    '--md-on-error-container': '#ffb3bb',
  },
  light: {
    '--md-primary': '#0b0b0d',
    '--md-on-primary': '#ffffff',
    '--md-primary-container': 'rgba(0, 0, 0, .07)',
    '--md-on-primary-container': '#0b0b0d',
    '--md-surface': '#f4f4f6',
    '--md-container': 'rgba(0, 0, 0, .05)',
    '--md-container-low': 'rgba(255, 255, 255, .62)',
    '--md-container-high': 'rgba(0, 0, 0, .08)',
    '--md-on-surface': '#0b0b0d',
    '--md-on-surface-variant': '#6e6e76',
    '--md-outline': 'rgba(0, 0, 0, .10)',
    '--md-outline-variant': 'rgba(0, 0, 0, .06)',
    '--md-secondary-container': 'rgba(0, 0, 0, .06)',
    '--md-on-secondary-container': '#2a2a2e',
    '--md-warning-container': '#f3e6c8',
    '--md-on-warning-container': '#6b4a08',
    '--md-error': '#b3253a',
    '--md-error-container': '#f7dfe2',
    '--md-on-error-container': '#7d1b28',
  },
};

const THEME_COLOR_FIELDS: Array<{ key: ThemeColorKey; variable: string; label: string }> = [
  { key: 'primary', variable: '--md-primary', label: '主色' },
  { key: 'onPrimary', variable: '--md-on-primary', label: '主色上的文字' },
  { key: 'surface', variable: '--md-surface', label: '页面背景' },
  { key: 'containerLow', variable: '--md-container-low', label: '卡片背景' },
  { key: 'onSurface', variable: '--md-on-surface', label: '正文颜色' },
  { key: 'onSurfaceVariant', variable: '--md-on-surface-variant', label: '次要文字' },
  { key: 'outline', variable: '--md-outline', label: '边框' },
  { key: 'outlineVariant', variable: '--md-outline-variant', label: '浅边框' },
  { key: 'error', variable: '--md-error', label: '错误色' },
  { key: 'errorContainer', variable: '--md-error-container', label: '错误底色' },
  { key: 'onErrorContainer', variable: '--md-on-error-container', label: '错误文字' },
];

const RADIUS_SELECTOR = '.button, .card, .modal-card, .custom-theme-item, .local-font-item, .store-card, .store-detail-hero, .panel-account-card, input:not([type="checkbox"]):not([type="radio"]):not([type="color"]), select, textarea';

function newThemeId() {
  return 'local-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

function pickerColor(value: string, fallback: string) {
  const v = String(value || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v;
  if (/^#[0-9a-f]{3}$/i.test(v)) return '#' + v.slice(1).split('').map((c) => c + c).join('');
  return fallback;
}

function defaultThemeDraft(base: 'light' | 'dark', id = newThemeId(), author = '未署名'): ThemeDraft {
  const v = THEME_DEFAULTS[base];
  return {
    id,
    name: '',
    author,
    version: '1.0.0',
    description: '',
    base,
    primary: v['--md-primary'],
    onPrimary: v['--md-on-primary'],
    surface: v['--md-surface'],
    containerLow: v['--md-container-low'],
    onSurface: v['--md-on-surface'],
    onSurfaceVariant: v['--md-on-surface-variant'],
    outline: v['--md-outline'],
    outlineVariant: v['--md-outline-variant'],
    error: v['--md-error'],
    errorContainer: v['--md-error-container'],
    onErrorContainer: v['--md-on-error-container'],
    radius: 18,
  };
}

function parseThemeCss(theme: CustomTheme) {
  const variables: Record<string, string> = {};
  let rawCss = String(theme.css || '');
  const prefix = `:root[data-custom-theme="${theme.id}"] {`;
  if (rawCss.startsWith(prefix)) {
    const end = rawCss.indexOf('\n}', prefix.length);
    if (end >= 0) {
      const block = rawCss.slice(prefix.length, end);
      block.replace(/(--[a-z0-9_-]+)\s*:\s*([^;]+);/gi, (_match, key, value) => {
        variables[key] = String(value).trim();
        return '';
      });
      rawCss = rawCss.slice(end + 2).trim();
    }
  }
  return { variables, rawCss };
}

function themeDraftFrom(theme: CustomTheme) {
  const defaults = defaultThemeDraft(theme.base, theme.id, theme.author);
  const parsed = parseThemeCss(theme);
  const pick = (variable: string, fallback: string) => parsed.variables[variable] || fallback;
  const draft: ThemeDraft = {
    ...defaults,
    name: theme.name,
    author: theme.author,
    version: theme.version,
    description: theme.description,
    base: theme.base,
    primary: pick('--md-primary', defaults.primary),
    onPrimary: pick('--md-on-primary', defaults.onPrimary),
    surface: pick('--md-surface', defaults.surface),
    containerLow: pick('--md-container-low', defaults.containerLow),
    onSurface: pick('--md-on-surface', defaults.onSurface),
    onSurfaceVariant: pick('--md-on-surface-variant', defaults.onSurfaceVariant),
    outline: pick('--md-outline', defaults.outline),
    outlineVariant: pick('--md-outline-variant', defaults.outlineVariant),
    error: pick('--md-error', defaults.error),
    errorContainer: pick('--md-error-container', defaults.errorContainer),
    onErrorContainer: pick('--md-on-error-container', defaults.onErrorContainer),
    radius: Number(String(parsed.variables['--jz-theme-radius'] || '18').replace(/[^\d.]/g, '')) || 18,
  };
  const extraVariables = Object.fromEntries(
    Object.entries(parsed.variables).filter(([key]) => !THEME_COLOR_FIELDS.some((field) => field.variable === key) && key !== '--jz-theme-radius'),
  );
  return { draft, extraVariables, extraCss: parsed.rawCss };
}

function buildThemeInput(draft: ThemeDraft, extraVariables: Record<string, string>, extraCss: string) {
  const variables: Record<string, string> = { ...THEME_DEFAULTS[draft.base], ...extraVariables };
  THEME_COLOR_FIELDS.forEach((field) => { variables[field.variable] = draft[field.key]; });
  const radiusCss = `:root[data-custom-theme="${draft.id}"] ${RADIUS_SELECTOR} { border-radius: ${Math.max(0, Math.min(30, Math.round(draft.radius)))}px; }`;
  return {
    id: draft.id,
    name: draft.name,
    author: draft.author,
    version: draft.version,
    description: draft.description,
    base: draft.base,
    themeColor: draft.surface,
    preview: {
      background: draft.surface,
      surface: draft.containerLow,
      primary: draft.primary,
      text: draft.onSurface,
    },
    variables,
    css: [extraCss, radiusCss].filter(Boolean).join('\n\n'),
  };
}

function ThemeEditor({ open, draft, editing, onChange, onClose, onSave, onDownload, onPublish, publishing }: {
  open: boolean;
  draft: ThemeDraft;
  editing: boolean;
  onChange: (patch: Partial<ThemeDraft>) => void;
  onClose: () => void;
  onSave: () => void;
  onDownload: () => void;
  onPublish: () => void;
  publishing: boolean;
}) {
  const previewStyle = {
    background: draft.surface,
    color: draft.onSurface,
  } as React.CSSProperties;
  if (!open) return null;
  return <section className="theme-editor-panel" aria-label={editing ? '编辑主题' : '新建主题'}>
    <div className="theme-editor-head">
      <div><h3>{editing ? '编辑主题' : '新建主题'}</h3><p>颜色会实时预览；保存后同步到账号，登录其他设备也能用。</p></div>
      <Button variant="ghost" size="icon" aria-label="关闭主题编辑器" onClick={onClose}><X size={19} /></Button>
    </div>
    <div className="theme-editor-layout">
      <div className="theme-editor-form">
        <div className="theme-editor-grid">
          <Field label="主题名称"><Input value={draft.name} maxLength={60} placeholder="例如：暖橙夜间主题" onChange={(event) => onChange({ name: event.target.value })} /></Field>
          <Field label="版本"><Input value={draft.version} maxLength={20} placeholder="1.0.0" onChange={(event) => onChange({ version: event.target.value })} /></Field>
          <Field label="作者"><Input value={draft.author} maxLength={60} placeholder="未署名" onChange={(event) => onChange({ author: event.target.value })} /></Field>
          <Field label="基础模式"><select className="input" value={draft.base} onChange={(event) => {
            const base = event.target.value as 'light' | 'dark';
            const next = defaultThemeDraft(base, draft.id, draft.author);
            onChange({ ...next, name: draft.name, version: draft.version, description: draft.description });
          }}><option value="dark">深色底</option><option value="light">浅色底</option></select></Field>
        </div>
        <Field label="描述"><Textarea rows={2} value={draft.description} maxLength={200} placeholder="一句话介绍这个主题" onChange={(event) => onChange({ description: event.target.value })} /></Field>
        <div className="theme-color-grid">
          {THEME_COLOR_FIELDS.map((field) => <label className="theme-color-field" key={field.key}>
            <span>{field.label}</span>
            <div className="theme-color-input">
              <input type="color" value={pickerColor(String(draft[field.key]), '#000000')} aria-label={field.label} onChange={(event) => onChange({ [field.key]: event.target.value })} />
              <Input value={String(draft[field.key])} maxLength={100} aria-label={field.label + '值'} onChange={(event) => onChange({ [field.key]: event.target.value })} />
            </div>
          </label>)}
        </div>
        <div className="theme-radius-row">
          <label htmlFor="theme-radius">界面圆角</label>
          <input id="theme-radius" type="range" min="0" max="30" step="1" value={draft.radius} onChange={(event) => onChange({ radius: Number(event.target.value) })} />
          <span>{draft.radius}px</span>
        </div>
      </div>
      <aside className="theme-preview-panel" aria-label="主题预览">
        <div className="theme-preview-window" style={previewStyle}>
          <div className="theme-preview-top"><i style={{ background: draft.primary }} /><span style={{ background: draft.outlineVariant }} /><span style={{ background: draft.outlineVariant }} /></div>
          <div className="theme-preview-card" style={{ background: draft.containerLow, borderColor: draft.outline, borderRadius: draft.radius }}>
            <strong>预览</strong>
            <p style={{ color: draft.onSurfaceVariant }}>这是正文和次要文字的对比效果。</p>
            <div className="theme-preview-actions">
              <span style={{ background: draft.primary, color: draft.onPrimary, borderRadius: Math.max(0, draft.radius - 4) }}>主按钮</span>
              <span style={{ borderColor: draft.outline, color: draft.onSurface, borderRadius: Math.max(0, draft.radius - 4) }}>次按钮</span>
            </div>
            <small style={{ color: draft.error }}>错误提示示例</small>
          </div>
        </div>
        <p className="muted">预览只展示主要颜色。保存后可在「外观 → 自定义主题」里随时切换或继续编辑。</p>
      </aside>
    </div>
    <div className="theme-editor-footer">
      <Button variant="ghost" onClick={onDownload}><Download size={17} />下载 JSON</Button>
      <Button variant="secondary" onClick={onPublish} disabled={publishing}><Upload size={17} />{publishing ? '投稿中…' : '投稿到商店'}</Button>
      <Button variant="ghost" onClick={onClose}>取消</Button>
      <Button onClick={onSave}><Palette size={17} />保存并应用</Button>
    </div>
  </section>;
}

export function AppearancePanel() {
  const { theme, themeBase, themeName, setTheme, customThemes, addCustomTheme, removeCustomTheme, navigate, panelUser, fontChoice, selectFont, localFonts, importLocalFont, removeLocalFont } = useApp();
  const resource = useResource(() => api('/api/ui/background'));
  const fontResource = useResource(() => api('/api/ui/font'));
  const data: any = resource.data;
  const fontData: any = fontResource.data;
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [fontBusy, setFontBusy] = useState(false);
  const [themeBusy, setThemeBusy] = useState(false);
  const [themePublishing, setThemePublishing] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const fontInput = useRef<HTMLInputElement>(null);
  const localFontInput = useRef<HTMLInputElement>(null);
  const themeInput = useRef<HTMLInputElement>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ThemeDraft>(() => defaultThemeDraft('dark', newThemeId(), panelUser?.nickname || '未署名'));
  const [extraVariables, setExtraVariables] = useState<Record<string, string>>({});
  const [extraCss, setExtraCss] = useState('');

  const updateDraft = (patch: Partial<ThemeDraft>) => {
    if (patch.base) setExtraVariables({});
    setDraft((current) => ({ ...current, ...patch }));
  };

  const openNewTheme = () => {
    setEditingId(null);
    setExtraVariables({});
    setExtraCss('');
    setDraft(defaultThemeDraft(themeBase, newThemeId(), panelUser?.nickname || '未署名'));
    setEditorOpen(true);
  };

  const openEditTheme = (item: CustomTheme) => {
    const parsed = themeDraftFrom(item);
    setEditingId(item.id);
    setDraft(parsed.draft);
    setExtraVariables(parsed.extraVariables);
    setExtraCss(parsed.extraCss);
    setEditorOpen(true);
  };

  const saveEditorTheme = () => {
    try {
      const next = normalizeCustomTheme(buildThemeInput(draft, extraVariables, extraCss));
      addCustomTheme(next);
      setTheme(`custom:${next.id}`);
      setEditorOpen(false);
      setEditingId(null);
      toast(editingId ? `已更新并应用主题「${next.name}」` : `已创建并应用主题「${next.name}」`, 'success');
    } catch (error: any) {
      toast(error?.message || '主题保存失败', 'error');
    }
  };

  const downloadEditorTheme = () => {
    const payload = buildThemeInput(draft, extraVariables, extraCss);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = (draft.id || 'jz-theme') + '.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(objectUrl);
  };

  const publishEditorTheme = async () => {
    if (themePublishing) return;
    setThemePublishing(true);
    try {
      const next = normalizeCustomTheme(buildThemeInput(draft, extraVariables, extraCss));
      if (String(next.description || '').trim().length < 10) throw new Error('投稿简介至少 10 个字');
      const payload = buildThemeInput(draft, extraVariables, extraCss);
      const meta = {
        type: 'theme',
        name: payload.name,
        description: payload.description,
        version: payload.version,
        category: '其他',
      };
      const bytes = new TextEncoder().encode(JSON.stringify(meta));
      let binary = '';
      bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
      const result = await api('/api/store/submissions?type=theme&filename=' + encodeURIComponent(next.id + '.json'), {
        method: 'POST',
        body: JSON.stringify(payload),
        headers: {
          'Content-Type': 'application/json',
          'x-jz-meta': btoa(binary),
        },
        timeoutMs: 30000,
      });
      const submission = result?.submission || result;
      const shot = document.createElement('canvas');
      shot.width = 800;
      shot.height = 450;
      const ctx = shot.getContext('2d');
      if (ctx) {
        ctx.fillStyle = draft.surface;
        ctx.fillRect(0, 0, 800, 450);
        ctx.fillStyle = draft.containerLow;
        ctx.fillRect(70, 90, 660, 270);
        ctx.fillStyle = draft.primary;
        ctx.fillRect(70, 90, 8, 270);
        ctx.fillStyle = draft.onSurface;
        ctx.font = 'bold 34px "Microsoft YaHei", sans-serif';
        ctx.fillText(draft.name || next.name, 105, 160);
        ctx.fillStyle = draft.onSurfaceVariant;
        ctx.font = '20px "Microsoft YaHei", sans-serif';
        ctx.fillText(draft.description || 'JZClient 自定义主题', 105, 205);
        ctx.fillStyle = draft.primary;
        ctx.fillRect(105, 260, 150, 44);
        ctx.fillStyle = draft.onPrimary;
        ctx.font = '18px "Microsoft YaHei", sans-serif';
        ctx.fillText('主按钮', 148, 289);
      }
      const blob = await new Promise<Blob | null>((resolve) => shot.toBlob(resolve, 'image/png'));
      if (blob && submission?.id) {
        await api('/api/store/submissions/' + encodeURIComponent(submission.id) + '/screenshots?filename=preview.png', {
          method: 'POST',
          body: blob,
          headers: { 'Content-Type': 'image/png' },
          timeoutMs: 20000,
        }).catch(() => {});
      }
      toast('主题已投稿，等待审核', 'success');
      setEditorOpen(false);
      navigate('store');
    } catch (error: any) {
      toast(error?.message || '投稿失败', 'error');
    } finally {
      setThemePublishing(false);
    }
  };

  const importTheme = async (file?: File) => {
    if (!file) return;
    if (file.size > 1024 * 1024) { toast('主题 JSON 请控制在 1 MB 以内', 'error'); return; }
    setThemeBusy(true);
    try {
      const parsed = JSON.parse(await file.text());
      const next = normalizeCustomTheme(parsed);
      const exists = customThemes.some((item) => item.id === next.id);
      addCustomTheme(next);
      setTheme(`custom:${next.id}`);
      toast(exists ? `已更新并启用主题「${next.name}」` : `已导入并启用主题「${next.name}」`, 'success');
    } catch (error: any) {
      toast(error?.message || '主题导入失败，请检查 JSON 格式', 'error');
    } finally {
      setThemeBusy(false);
      if (themeInput.current) themeInput.current.value = '';
    }
  };

  const downloadSampleTheme = () => {
    const sample = {
      id: 'my-theme',
      name: '我的主题',
      author: '你的名字',
      version: '1.0.0',
      description: '从示例开始修改颜色，导入后立即生效。',
      base: 'dark',
      themeColor: '#071018',
      preview: { background: '#071018', surface: '#0d1b28', primary: '#7cc4ff', text: '#eaf6ff' },
      variables: {
        '--md-primary': '#7cc4ff',
        '--md-on-primary': '#04131f',
        '--md-primary-container': 'rgba(124, 196, 255, .16)',
        '--md-on-primary-container': '#d9f0ff',
        '--md-surface': '#071018',
        '--md-container': 'rgba(124, 196, 255, .08)',
        '--md-container-low': 'rgba(13, 27, 40, .72)',
        '--md-container-high': 'rgba(124, 196, 255, .14)',
        '--md-on-surface': '#eaf6ff',
        '--md-on-surface-variant': '#9db8cc',
        '--md-outline': 'rgba(124, 196, 255, .22)',
        '--md-outline-variant': 'rgba(124, 196, 255, .12)',
        '--md-secondary-container': 'rgba(124, 196, 255, .10)',
        '--md-on-secondary-container': '#cfeaff',
        '--md-error': '#ff8f9b',
        '--md-error-container': '#3a1d22',
        '--md-on-error-container': '#ffb3bb',
      },
      css: '',
    };
    const blob = new Blob([JSON.stringify(sample, null, 2)], { type: 'application/json' });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = 'jz-theme-example.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(objectUrl);
  };

  const deleteTheme = (id: string, name: string) => {
    if (!window.confirm(`删除主题「${name}」？删除后主题文件仍保留在你自己的电脑上。`)) return;
    removeCustomTheme(id);
    toast('主题已删除', 'success');
  };

  const save = async (background: string | null) => {
    setBusy(true);
    try {
      const result: any = await post('/api/ui/background', { background });
      window.dispatchEvent(new CustomEvent('jz:background', { detail: result.background || null }));
      await resource.reload(); toast(background ? '背景已更新' : '背景已清除', 'success');
    } catch (error: any) { toast(error.message || '更新背景失败', 'error'); }
    finally { setBusy(false); }
  };
  const upload = async (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast('请选择图片文件', 'error'); return; }
    if (file.size > 5 * 1024 * 1024) { toast('图片请控制在 5 MB 以内', 'error'); return; }
    setBusy(true);
    try {
      const result = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('无法读取图片')); reader.readAsDataURL(file); });
      await save(result);
    } catch (error: any) { toast(error.message || '上传失败', 'error'); }
    finally { setBusy(false); if (fileInput.current) fileInput.current.value = ''; }
  };
  const clearFont = async () => {
    setFontBusy(true);
    try {
      await api('/api/ui/font', { method: 'DELETE' });
      window.dispatchEvent(new CustomEvent('jz:font', { detail: null }));
      if (fontChoice?.type !== 'local') selectFont({ type: 'system' });
      await fontResource.reload();
      toast('已清除服务端字体', 'success');
    } catch (error: any) { toast(error.message || '操作失败', 'error'); }
    finally { setFontBusy(false); }
  };

  const uploadFont = async (file?: File) => {
    if (!file) return;
    if (!/\.(ttf|otf|woff2?)$/i.test(file.name)) { toast('请选择 ttf / otf / woff / woff2 字体文件', 'error'); return; }
    if (file.size > 12 * 1024 * 1024) { toast('字体文件请控制在 12 MB 以内', 'error'); return; }
    setFontBusy(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('无法读取字体文件'));
        reader.readAsDataURL(file);
      });
      const result: any = await post('/api/ui/font', { data: dataUrl, name: file.name.replace(/\.[^.]+$/, '') });
      window.dispatchEvent(new CustomEvent('jz:font', { detail: result.font }));
      selectFont({ type: 'server' });
      await fontResource.reload();
      toast('服务端字体已更新，所有设备会同步', 'success');
    } catch (error: any) { toast(error.message || '导入失败', 'error'); }
    finally { setFontBusy(false); if (fontInput.current) fontInput.current.value = ''; }
  };

  const importLocal = async (file?: File) => {
    if (!file) return;
    const nextName = file.name.replace(/\.[^.]+$/, '').trim();
    if (localFonts.some((item) => item.name === nextName) && !window.confirm(`已有同名字体「${nextName}」，仍然导入一份新的吗？`)) return;
    setFontBusy(true);
    try {
      const meta = await importLocalFont(file);
      selectFont({ type: 'local', id: meta.id });
      toast('本地字体已导入并切换：' + meta.name, 'success');
    } catch (error: any) { toast(error?.message || '字体导入失败', 'error'); }
    finally { setFontBusy(false); if (localFontInput.current) localFontInput.current.value = ''; }
  };

  const removeLocal = async (id: string, name: string) => {
    if (!window.confirm(`删除本地字体「${name}」？`)) return;
    setFontBusy(true);
    try {
      await removeLocalFont(id);
      toast('本地字体已删除', 'success');
    } catch (error: any) { toast(error?.message || '删除失败', 'error'); }
    finally { setFontBusy(false); }
  };

  const serverFont = fontData?.font || null;
  const activeLocal = fontChoice?.type === 'local' ? localFonts.find((item) => item.id === fontChoice.id) : null;
  const activeFontName = fontChoice?.type === 'local'
    ? activeLocal?.name || '本地字体'
    : fontChoice?.type === 'system'
      ? '系统默认'
      : serverFont?.name || '系统默认';
  const systemActive = fontChoice?.type === 'system' || (!fontChoice && !serverFont) || (fontChoice?.type === 'server' && !serverFont);
  const serverActive = !!serverFont && (fontChoice?.type === 'server' || !fontChoice);

  return <div className="integration-appearance-layout"><Card title="界面主题" className="integration-theme-card" description="深色、浅色或自定义主题。">
    <div className="integration-theme-options" role="group" aria-label="界面主题">
      <Button variant={theme === 'dark' ? 'secondary' : 'ghost'} aria-label="深色主题" title="深色主题" aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}><Moon size={19} aria-hidden="true" />深色</Button>
      <Button variant={theme === 'light' ? 'secondary' : 'ghost'} aria-label="浅色主题" title="浅色主题" aria-pressed={theme === 'light'} onClick={() => setTheme('light')}><Sun size={19} aria-hidden="true" />浅色</Button>
      <span className="integration-theme-current">当前：{themeName}</span>
    </div>

    <section className="custom-theme-section" aria-labelledby="custom-theme-heading">
      <div className="custom-theme-heading">
        <div><h3 id="custom-theme-heading">自定义主题</h3><p>新建或导入 JSON 主题，仅保存在当前浏览器。</p></div>
        <div className="action-row">
          <Button variant="secondary" onClick={openNewTheme} disabled={themeBusy}><Plus size={17} />新建主题</Button>
          <Button variant="secondary" onClick={() => themeInput.current?.click()} disabled={themeBusy}><Upload size={17} />{themeBusy ? '导入中…' : '导入主题'}</Button>
          <Button variant="ghost" onClick={downloadSampleTheme} disabled={themeBusy}><Download size={17} />下载示例</Button>
        </div>
      </div>
      {!customThemes.length
        ? <p className="muted integration-note">暂无自定义主题。</p>
        : <div className="custom-theme-list">
          {customThemes.map((item) => {
            const active = theme === `custom:${item.id}`;
            return <article key={item.id} className="custom-theme-item" data-active={active}>
              <span className="custom-theme-swatch" style={{ background: item.preview?.background || (item.base === 'dark' ? '#0b0b0d' : '#f4f4f6'), color: item.preview?.text || (item.base === 'dark' ? '#f7f7f9' : '#0b0b0d') }} aria-hidden="true">
                <i style={{ background: item.preview?.primary || (item.base === 'dark' ? '#ffffff' : '#0b0b0d') }} />
              </span>
              <div className="custom-theme-copy">
                <strong>{item.name}</strong>
                <span>{item.author} · v{item.version} · {item.base === 'dark' ? '深色底' : '浅色底'}</span>
                {item.description && <p>{item.description}</p>}
              </div>
              <div className="action-row custom-theme-actions">
                <Button variant={active ? 'secondary' : 'ghost'} disabled={active || themeBusy} onClick={() => setTheme(`custom:${item.id}`)}>{active ? '使用中' : '应用'}</Button>
                <Button variant="ghost" size="icon" aria-label={`编辑主题 ${item.name}`} title="可视化编辑" disabled={themeBusy} onClick={() => openEditTheme(item)}><Pencil size={17} /></Button>
                <Button variant="ghost" size="icon" aria-label={`删除主题 ${item.name}`} title="删除主题" disabled={themeBusy} onClick={() => deleteTheme(item.id, item.name)}><Trash2 size={17} /></Button>
              </div>
            </article>;
          })}
        </div>}
      <input ref={themeInput} type="file" accept=".json,application/json" hidden onChange={(event) => importTheme(event.target.files?.[0])} />
      <ThemeEditor
        open={editorOpen}
        draft={draft}
        editing={!!editingId}
        onChange={updateDraft}
        onClose={() => setEditorOpen(false)}
        onSave={saveEditorTheme}
        onDownload={downloadEditorTheme}
        onPublish={publishEditorTheme}
        publishing={themePublishing}
      />
      <p className="muted integration-note">主题会同步到账号；可直接投稿商店。开发文档：<a href={THEME_DOC_URL} target="_blank" rel="noopener noreferrer">GitHub · 主题开发指南</a></p>
    </section>
  </Card>
    <Card title="字体" className="integration-background-card" action={<span className="integration-card-icon"><Type size={22} aria-hidden="true" /></span>}>
      <StatusRow label="当前字体">{activeFontName}</StatusRow>
      <div className="local-font-list">
        <div className="local-font-item" data-active={systemActive}>
          <div className="local-font-copy"><strong>系统默认</strong><FontPreview variant="system" /></div>
          <Button type="button" size="sm" variant={systemActive ? 'secondary' : 'ghost'} disabled={fontBusy || systemActive} onClick={() => selectFont({ type: 'system' })}>{systemActive ? '使用中' : '切换'}</Button>
        </div>
        {serverFont && <div className="local-font-item" data-active={serverActive}>
          <div className="local-font-copy"><strong>{serverFont.name}</strong><span>服务端字体 · {serverFont.size ? formatFontSize(serverFont.size) : '所有设备同步'}</span><FontPreview variant="server" serverFont={serverFont} /></div>
          <Button type="button" size="sm" variant={serverActive ? 'secondary' : 'ghost'} disabled={fontBusy || serverActive} onClick={() => selectFont({ type: 'server' })}>{serverActive ? '使用中' : '切换'}</Button>
        </div>}
        {localFonts.map((item) => {
          const active = fontChoice?.type === 'local' && fontChoice.id === item.id;
          return <div className="local-font-item" data-active={active} key={item.id}>
            <div className="local-font-copy"><strong>{item.name}</strong><span>本地字体 · {formatFontSize(item.size)}</span><FontPreview variant="local" localFont={item} /></div>
            <div className="local-font-actions">
              <Button type="button" size="sm" variant={active ? 'secondary' : 'ghost'} disabled={fontBusy || active} onClick={() => selectFont({ type: 'local', id: item.id })}>{active ? '使用中' : '切换'}</Button>
              <Button type="button" size="icon" variant="ghost" aria-label={`删除字体 ${item.name}`} title="删除本地字体" disabled={fontBusy} onClick={() => removeLocal(item.id, item.name)}><Trash2 size={17} /></Button>
            </div>
          </div>;
        })}
      </div>
      <div className="action-row">
        <Button type="button" disabled={fontBusy} title="支持 ttf / otf / woff / woff2，最大 12 MB" onClick={() => localFontInput.current?.click()}><Upload size={16} />{fontBusy ? '处理中…' : '导入本地字体'}</Button>
        <Button type="button" variant="secondary" disabled={fontBusy} onClick={() => navigate('store', { kind: 'font' })}><Type size={16} />字体商店</Button>
        <Button type="button" variant="ghost" disabled={fontBusy} onClick={() => fontInput.current?.click()}><Upload size={16} />上传服务端字体</Button>
        {serverFont && <Button type="button" variant="ghost" disabled={fontBusy} onClick={clearFont}>清除服务端字体</Button>}
      </div>
      <input ref={localFontInput} type="file" accept=".ttf,.otf,.woff,.woff2,font/*" hidden onChange={(event) => importLocal(event.target.files?.[0])} />
      <input ref={fontInput} type="file" accept=".ttf,.otf,.woff,.woff2,font/*" hidden onChange={(event) => uploadFont(event.target.files?.[0])} />
      {fontResource.loading && !fontData && <p className="muted integration-note">正在读取服务端字体…</p>}
      {fontResource.error && <p className="integration-error">服务端字体读取失败，本地字体仍可使用。</p>}
    </Card>
    <Card title="自定义背景" className="integration-background-card" description="图片地址或本地上传。" action={<span className="integration-card-icon"><Image size={22} aria-hidden="true" /></span>}>
      {resource.loading && !data ? <LoadingState /> : resource.error ? <ErrorState error={resource.error} onRetry={resource.reload} /> : <>
        <StatusRow label="当前背景">{data?.background ? String(data.background).startsWith('data:') ? '上传的图片' : '图片地址' : '默认背景'}</StatusRow>
        {data?.background && <div className="integration-background-preview"><img src={data.background} alt="当前自定义背景" /></div>}
        <form className="stack" onSubmit={(event) => { event.preventDefault(); const next = url.trim(); if (!next) { toast('请输入图片地址', 'error'); return; } if (!/^https?:\/\//i.test(next)) { toast('图片地址应以 http:// 或 https:// 开头', 'error'); return; } save(next); }}>
          <Field label="图片地址"><Input type="url" disabled={busy} placeholder="https://example.com/background.jpg" value={url} onChange={(event) => setUrl(event.target.value)} /></Field>
          <div className="action-row"><Button type="submit" disabled={busy}>{busy ? '保存中…' : '应用地址'}</Button><Button type="button" variant="secondary" disabled={busy} title="支持常见图片格式，最大 5 MB" onClick={() => fileInput.current?.click()}><Upload size={16} />上传图片</Button><Button type="button" variant="ghost" disabled={busy || !data?.background} onClick={() => save(null)}>恢复默认背景</Button></div>
        </form><input ref={fileInput} type="file" accept="image/*" hidden onChange={(event) => upload(event.target.files?.[0])} />
      </>}
    </Card>
  </div>;
}
