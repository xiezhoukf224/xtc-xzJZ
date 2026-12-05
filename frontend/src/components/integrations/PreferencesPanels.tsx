import React, { useRef, useState } from 'react';
import { Download, Image, Link2, Moon, RefreshCw, Sun, Trash2, Type, Upload } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { api, post } from '../../lib/api';
import { useResource } from '../../lib/hooks';
import { normalizeCustomTheme, THEME_DOC_URL } from '../../lib/customThemes';
import { Badge, Button, Card, ErrorState, Field, Input, LoadingState, Toggle, toast } from '../ui';
import { CopyValue, StatusRow, timeLabel } from './shared';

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

export function AppearancePanel() {
  const { theme, themeName, setTheme, customThemes, addCustomTheme, removeCustomTheme } = useApp();
  const resource = useResource(() => api('/api/ui/background'));
  const fontResource = useResource(() => api('/api/ui/font'));
  const data: any = resource.data;
  const fontData: any = fontResource.data;
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [fontBusy, setFontBusy] = useState(false);
  const [themeBusy, setThemeBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const fontInput = useRef<HTMLInputElement>(null);
  const themeInput = useRef<HTMLInputElement>(null);

  const importTheme = async (file?: File) => {
    if (!file) return;
    if (file.size > 256 * 1024) { toast('主题 JSON 请控制在 256 KB 以内', 'error'); return; }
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
      await fontResource.reload();
      toast('已恢复默认字体', 'success');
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
      await fontResource.reload();
      toast('字体已更新', 'success');
    } catch (error: any) { toast(error.message || '导入失败', 'error'); }
    finally { setFontBusy(false); if (fontInput.current) fontInput.current.value = ''; }
  };

  return <div className="integration-appearance-layout"><Card title="界面主题" className="integration-theme-card" description="内置深色 / 浅色，也可以导入自己开发的主题；自定义主题只保存在当前浏览器。">
    <div className="integration-theme-options" role="group" aria-label="界面主题">
      <Button variant={theme === 'dark' ? 'secondary' : 'ghost'} aria-label="深色主题" title="深色主题" aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}><Moon size={19} aria-hidden="true" />深色</Button>
      <Button variant={theme === 'light' ? 'secondary' : 'ghost'} aria-label="浅色主题" title="浅色主题" aria-pressed={theme === 'light'} onClick={() => setTheme('light')}><Sun size={19} aria-hidden="true" />浅色</Button>
      <span className="integration-theme-current">当前：{themeName}</span>
    </div>

    <section className="custom-theme-section" aria-labelledby="custom-theme-heading">
      <div className="custom-theme-heading">
        <div><h3 id="custom-theme-heading">自定义主题</h3><p>导入一个 JSON 文件即可启用；主题由 CSS 变量和可选 CSS 组成，不执行 JavaScript。</p></div>
        <div className="action-row">
          <Button variant="secondary" onClick={() => themeInput.current?.click()} disabled={themeBusy}><Upload size={17} />{themeBusy ? '导入中…' : '导入主题'}</Button>
          <Button variant="ghost" onClick={downloadSampleTheme} disabled={themeBusy}><Download size={17} />下载示例</Button>
        </div>
      </div>
      {!customThemes.length
        ? <p className="muted integration-note">还没有自定义主题。下载示例，改一改颜色和名字，再导入即可。</p>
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
                <Button variant="ghost" size="icon" aria-label={`删除主题 ${item.name}`} title="删除主题" disabled={themeBusy} onClick={() => deleteTheme(item.id, item.name)}><Trash2 size={17} /></Button>
              </div>
            </article>;
          })}
        </div>}
      <input ref={themeInput} type="file" accept=".json,application/json" hidden onChange={(event) => importTheme(event.target.files?.[0])} />
      <p className="muted integration-note">主题不会上传服务器。开发文档：<a href={THEME_DOC_URL} target="_blank" rel="noopener noreferrer">GitHub · 主题开发指南</a></p>
    </section>
  </Card>
    <Card title="自定义字体" className="integration-background-card" description="默认使用系统字体，也可以导入自己的字体包（ttf / otf / woff / woff2）。" action={<span className="integration-card-icon"><Type size={22} aria-hidden="true" /></span>}>
      {fontResource.loading && !fontData ? <LoadingState /> : fontResource.error ? <ErrorState error={fontResource.error} onRetry={fontResource.reload} /> : <>
        <StatusRow label="当前字体">{fontData?.font?.name || '系统默认字体'}</StatusRow>
        <div className="action-row"><Button type="button" disabled={fontBusy} onClick={() => fontInput.current?.click()}><Upload size={16} />{fontBusy ? '导入中…' : '导入字体包'}</Button><Button type="button" variant="ghost" disabled={fontBusy || !fontData?.font} onClick={clearFont}>恢复默认字体</Button></div>
        <input ref={fontInput} type="file" accept=".ttf,.otf,.woff,.woff2,font/*" hidden onChange={(event) => uploadFont(event.target.files?.[0])} />
        <p className="muted integration-note">字体文件保存在当前服务上，所有设备共用；单个文件不超过 12 MB。</p>
      </>}
    </Card>
    <Card title="自定义背景" className="integration-background-card" description="使用图片地址或上传本地图片，设置会保存到当前服务。" action={<span className="integration-card-icon"><Image size={22} aria-hidden="true" /></span>}>
      {resource.loading && !data ? <LoadingState /> : resource.error ? <ErrorState error={resource.error} onRetry={resource.reload} /> : <>
        <StatusRow label="当前背景">{data?.background ? String(data.background).startsWith('data:') ? '上传的图片' : '图片地址' : '默认背景'}</StatusRow>
        {data?.background && <div className="integration-background-preview"><img src={data.background} alt="当前自定义背景" /></div>}
        <form className="stack" onSubmit={(event) => { event.preventDefault(); const next = url.trim(); if (!next) { toast('请输入图片地址', 'error'); return; } if (!/^https?:\/\//i.test(next)) { toast('图片地址应以 http:// 或 https:// 开头', 'error'); return; } save(next); }}>
          <Field label="图片地址"><Input type="url" disabled={busy} placeholder="https://example.com/background.jpg" value={url} onChange={(event) => setUrl(event.target.value)} /></Field>
          <div className="action-row"><Button type="submit" disabled={busy}>{busy ? '保存中…' : '应用地址'}</Button><Button type="button" variant="secondary" disabled={busy} onClick={() => fileInput.current?.click()}><Upload size={16} />上传图片</Button><Button type="button" variant="ghost" disabled={busy || !data?.background} onClick={() => save(null)}>恢复默认背景</Button></div>
        </form><input ref={fileInput} type="file" accept="image/*" hidden onChange={(event) => upload(event.target.files?.[0])} /><p className="muted integration-note">支持常见图片格式，单张不超过 5 MB。</p>
      </>}
    </Card>
  </div>;
}
