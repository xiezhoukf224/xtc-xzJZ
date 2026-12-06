import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowDownUp, Box, CheckCircle2, Clock3, Download,
  Package, Palette, Plus, RefreshCw, Search, ShieldCheck,
  Trash2, Type, Upload, UserRound, XCircle,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api } from '../lib/api';
import { useResource } from '../lib/hooks';
import { normalizeCustomTheme, type CustomTheme, type Theme } from '../lib/customThemes';
import {
  Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState,
  Modal, PageHeader, Select, Tabs, Textarea, toast,
} from '../components/ui';
import './store.css';

type Kind = 'plugin' | 'theme' | 'font';
type StoreItem = any;
type Submission = any;

const KIND_LABEL: Record<Kind, string> = { plugin: '插件', theme: '主题', font: '字体' };
const STATUS: Record<string, { label: string; tone: 'neutral' | 'success' | 'warning' | 'danger' | 'info' }> = {
  pending: { label: '待审核', tone: 'warning' },
  approved: { label: '已通过', tone: 'success' },
  rejected: { label: '未通过', tone: 'danger' },
  hidden: { label: '已下架', tone: 'neutral' },
  superseded: { label: '已被新版本替换', tone: 'neutral' },
};

function fmtSize(size: number) {
  const n = Number(size || 0);
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1) + ' MB';
  if (n >= 1024) return Math.round(n / 1024) + ' KB';
  return n + ' B';
}
function fmtDate(value: number) {
  if (!value) return '—';
  try { return new Date(value).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }); } catch { return '—'; }
}
function initials(name: string) {
  return (String(name || '?').trim().slice(0, 1) || '?').toUpperCase();
}
function roleLabel(role: string) {
  return role === 'super' ? '超管' : role === 'admin' ? '管理员' : '';
}
function encodeMeta(value: any) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}
function ownSubmissions(submissions: Submission[], currentUser: any) {
  const userId = String(currentUser?.id || '');
  if (!userId) return [];
  return (submissions || []).filter((submission) => String(submission.author?.id || '') === userId);
}

type InstalledState = {
  installed: boolean;
  update: boolean;
  version: string;
  canUninstall: boolean;
};

function installedState(plugins: any[], themes: CustomTheme[], font: any, item: StoreItem): InstalledState {
  if (item.kind === 'plugin') {
    const plugin = (plugins || []).find((entry) => String(entry.id) === String(item.itemId));
    const version = String(plugin?.version || '');
    return {
      installed: !!plugin,
      update: !!plugin && !!version && !!item.version && version !== String(item.version),
      version,
      canUninstall: !!plugin && !plugin.builtin,
    };
  }
  if (item.kind === 'theme') {
    const theme = (themes || []).find((entry) => String(entry.id) === String(item.itemId));
    const version = String(theme?.version || '');
    return {
      installed: !!theme,
      update: !!theme && !!version && !!item.version && version !== String(item.version),
      version,
      canUninstall: !!theme,
    };
  }
  const version = String(font?.storeVersion || '');
  const installed = !!font?.storeId && String(font.storeId) === String(item.itemId);
  return {
    installed,
    update: installed && !!version && !!item.version && version !== String(item.version),
    version,
    canUninstall: installed,
  };
}

function installLabel(state: InstalledState, item: StoreItem) {
  if (state.update) return item.kind === 'theme' ? '更新主题' : item.kind === 'font' ? '更新字体' : '更新插件';
  if (!state.installed) return '安装';
  return item.kind === 'theme' ? '应用' : item.kind === 'font' ? '使用' : '已安装';
}

type SubmissionGroup = {
  key: string;
  latest: Submission;
  versions: Submission[];
};

function groupSubmissions(submissions: Submission[]) {
  const map = new Map<string, Submission[]>();
  (submissions || []).forEach((submission) => {
    const key = `${submission.kind}:${submission.itemId || submission.name}`;
    const list = map.get(key) || [];
    list.push(submission);
    map.set(key, list);
  });
  return Array.from(map.entries()).map(([key, list]): SubmissionGroup => {
    const versions = list.slice().sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
    return { key, latest: versions[0], versions };
  }).sort((a, b) => Number(b.latest.createdAt) - Number(a.latest.createdAt));
}

function AuthorLine({ item, compact = false }: { item: StoreItem; compact?: boolean }) {
  const author = item.author || {};
  const role = roleLabel(author.role);
  return <div className={'store-author' + (compact ? ' compact' : '')}>
    <span className="store-avatar">{author.avatarUrl ? <img src={author.avatarUrl} alt="" /> : initials(author.nickname)}</span>
    <span className="store-author-name">{author.nickname || '匿名作者'}</span>
    {role && <Badge tone={author.role === 'super' ? 'warning' : 'info'}>{role}</Badge>}
    {item.official && <Badge tone="warning">官方</Badge>}
  </div>;
}

function ItemCard({ item, onOpen, onInstall, installed }: { item: StoreItem; onOpen: () => void; onInstall: () => void; installed: InstalledState }) {
  const shot = item.screenshots?.find(Boolean);
  return <article className="store-card">
    <button type="button" className="store-cover" onClick={onOpen} aria-label={`查看 ${item.name}`}>
      {shot ? <img src={shot} alt="" loading="lazy" /> : <span className="store-cover-fallback">{item.kind === 'theme' ? <Palette size={38} /> : item.kind === 'font' ? <Type size={38} /> : <Package size={38} />}</span>}
      <span className="store-kind-chip">{KIND_LABEL[item.kind as Kind] || '插件'}</span>
      <span className="store-reviewed-chip"><ShieldCheck size={12} />已审核</span>
      {installed.installed && <span className={'store-installed-chip' + (installed.update ? ' is-update' : '')}>{installed.update ? '可更新' : '已安装'}</span>}
      {item.official && <span className="store-official-chip">官方</span>}
    </button>
    <div className="store-card-body">
      <div className="store-card-title-row">
        <button type="button" className="store-card-title" onClick={onOpen}>{item.name}</button>
        <span className="store-version">v{item.version}</span>
      </div>
      <p className="store-desc">{item.description || '作者还没有填写简介。'}</p>
      <div className="store-meta-row">
        <AuthorLine item={item} compact />
        <span className="store-category">{item.category || '其他'}</span>
      </div>
      <div className="store-card-footer">
        <span className="store-size">{fmtSize(item.size)} · {fmtDate(item.publishedAt)}</span>
        <div className="action-row">
          <Button variant="ghost" size="sm" onClick={onOpen}>详情</Button>
          <Button size="sm" variant={installed.update ? 'secondary' : 'primary'} disabled={installed.installed && !installed.update && item.kind === 'plugin'} onClick={onInstall}>{installLabel(installed, item)}</Button>
        </div>
      </div>
    </div>
  </article>;
}

export default function StorePage() {
  const { plugins, customThemes, font, fontChoice, addCustomTheme, setTheme, removeCustomTheme, refreshAll, navigate, params, selectFont } = useApp();
  const [kind, setKind] = useState<Kind>(params?.kind === 'font' ? 'font' : 'plugin');
  const [category, setCategory] = useState('全部');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('latest');
  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitInitial, setSubmitInitial] = useState<any>(null);
  const [mineOpen, setMineOpen] = useState(false);
  const [detail, setDetail] = useState<StoreItem | null>(null);
  const [installItem, setInstallItem] = useState<StoreItem | null>(null);
  const [uninstallItem, setUninstallItem] = useState<StoreItem | null>(null);
  const [installing, setInstalling] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);

  const me = useResource(() => api('/api/user/me', { silent401: true }).catch(() => null), []);
  const cats = useResource(() => api('/api/store/categories'), []);
  const catalog = useResource(() => api('/api/store/catalog'), []);
  const mine = useResource(() => api('/api/store/my', { silent401: true }).catch(() => ({ submissions: [] })), []);
  const user = me.data?.user;
  const canSubmit = !!user;

  const items: StoreItem[] = catalog.data?.catalog?.items || [];
  const categories = cats.data?.categories?.[kind] || [];
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = items.filter((item) => {
      if (item.kind !== kind) return false;
      if (category !== '全部' && item.category !== category) return false;
      if (q && ![item.name, item.description, item.author?.nickname, item.itemId].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });
    return list.slice().sort((a, b) => {
      if (sort === 'name') return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
      if (sort === 'size') return Number(b.size || 0) - Number(a.size || 0);
      return Number(b.publishedAt || 0) - Number(a.publishedAt || 0);
    });
  }, [items, kind, category, query, sort]);

  useEffect(() => { setCategory('全部'); }, [kind]);
  useEffect(() => {
    if (params?.kind === 'font') setKind('font');
  }, [params?.kind]);
  useEffect(() => {
    if (!detail) return;
    const next = items.find((item) => item.id === detail.id);
    if (next && next !== detail) setDetail(next);
  }, [items, detail]);

  const openSubmit = (initial?: any) => {
    if (!canSubmit) { toast('请先用邮箱账号登录后投稿', 'danger'); return; }
    if (initial?.kind && initial.kind !== kind) setKind(initial.kind as Kind);
    setSubmitInitial(initial || null);
    setSubmitOpen(true);
  };
  const refreshLists = async () => { await Promise.allSettled([catalog.reload(), mine.reload(), refreshAll()]); };

  async function doInstall(item: StoreItem) {
    setInstalling(true);
    try {
      const result: any = await api('/api/store/install/' + encodeURIComponent(item.id), { method: 'POST', timeoutMs: 180000 });
      if (result.kind === 'font') {
        await api('/api/ui/font', {
          method: 'POST',
          body: {
            name: result.font?.name || item.name,
            data: 'data:' + (result.font?.mime || 'font/ttf') + ';base64,' + (result.font?.data || ''),
            storeId: result.font?.itemId || item.itemId,
            storeVersion: result.font?.version || item.version,
          },
          timeoutMs: 180000,
        });
        selectFont({ type: 'server' });
        toast('字体已安装：' + (result.font?.name || item.name));
      } else if (result.kind === 'theme') {
        const theme = normalizeCustomTheme(result.theme);
        addCustomTheme(theme);
        setTheme(('custom:' + theme.id) as Theme);
        toast('主题已应用：' + theme.name);
      } else {
        toast('插件已安装：' + (result.result?.name || item.name));
      }
      setInstallItem(null);
      setDetail(null);
      await refreshLists();
    } catch (error: any) {
      toast(error?.message || '安装失败', 'danger');
    } finally { setInstalling(false); }
  }

  function requestInstall(item: StoreItem) {
    const state = installedState(plugins, customThemes, font, item);
    if (state.installed && !state.update) {
      if (item.kind === 'theme') {
        setTheme(('custom:' + item.itemId) as Theme);
        setDetail(null);
        toast('已应用主题：' + item.name);
      } else if (item.kind === 'font') {
        selectFont({ type: 'server' });
        setDetail(null);
        toast('已切换字体：' + item.name);
      } else {
        toast('插件已安装');
      }
      return;
    }
    setInstallItem(item);
  }

  async function doUninstall() {
    if (!uninstallItem) return;
    const item = uninstallItem;
    const state = installedState(plugins, customThemes, font, item);
    if (!state.canUninstall) { setUninstallItem(null); return; }
    setUninstalling(true);
    try {
      if (item.kind === 'plugin') {
        await api('/api/plugins/' + encodeURIComponent(item.itemId) + '/uninstall', {
          method: 'POST',
          body: { confirm: item.itemId },
          timeoutMs: 60000,
        });
      } else if (item.kind === 'theme') {
        removeCustomTheme(item.itemId);
      } else {
        await api('/api/ui/font', { method: 'DELETE' });
        if (fontChoice?.type === 'server') selectFont({ type: 'system' });
      }
      toast(item.kind === 'theme' ? '主题已移除' : item.kind === 'font' ? '字体已卸载' : '插件已卸载');
      setUninstallItem(null);
      setDetail(null);
      await refreshLists();
    } catch (error: any) {
      toast(error?.message || '卸载失败', 'danger');
    } finally { setUninstalling(false); }
  }

  const installedFor = (item: StoreItem) => installedState(plugins, customThemes, font, item);
  const mySubmissions = ownSubmissions(mine.data?.submissions || [], user);
  const pendingCount = mySubmissions.filter((s: Submission) => s.status === 'pending').length;

  return <div className="stack store-page">
    <PageHeader
      title="商店"
      description="社区插件、主题与字体，审核后上架。"
      actions={<>
        {user && <Button variant="secondary" onClick={() => setMineOpen(true)}><Clock3 size={18} />投稿记录{pendingCount ? `（${pendingCount}）` : ''}</Button>}
        <Button onClick={() => openSubmit()}><Plus size={18} />投稿</Button>
        <Button variant="ghost" size="icon" aria-label="刷新商店" title="刷新商店" onClick={() => { catalog.reload(); mine.reload(); }}><RefreshCw size={19} className={catalog.loading ? 'spin' : ''} /></Button>
      </>}
    />
    {!user && <div className="inline-notice store-login-notice"><UserRound size={19} /><span>当前是面板令牌登录。用邮箱账号登录后才能投稿、查看投稿记录和安装插件/主题/字体。</span><Button variant="secondary" size="sm" onClick={() => navigate('account')}>去登录</Button></div>}

    <div className="store-toolbar">
      <Tabs value={kind} onChange={(value) => setKind(value as Kind)} items={[
        { value: 'plugin', label: <><Package size={18} />插件</> },
        { value: 'theme', label: <><Palette size={18} />主题</> },
        { value: 'font', label: <><Type size={18} />字体</> },
      ]} />
      <div className="store-toolbar-tools">
        <label className="store-search"><Search size={18} aria-hidden="true" /><Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索名称、作者或简介" aria-label="搜索商店" /></label>
        <label className="store-sort"><ArrowDownUp size={17} aria-hidden="true" /><Select value={sort} onChange={(event) => setSort(event.target.value)} aria-label="排序">
          <option value="latest">最近发布</option>
          <option value="name">名称</option>
          <option value="size">大小</option>
        </Select></label>
      </div>
    </div>

    <div className="store-categories" role="group" aria-label="分类">
      {['全部', ...categories].map((name) => <button type="button" key={name} className={'store-category-chip' + (category === name ? ' active' : '')} onClick={() => setCategory(name)}>{name}</button>)}
    </div>

    {catalog.loading && !catalog.data ? <LoadingState text="正在读取商店目录…" /> : catalog.error ? <ErrorState error={catalog.error} onRetry={catalog.reload} /> : visible.length ? <div className="store-grid">{visible.map((item) => <ItemCard key={item.id} item={item} installed={installedFor(item)} onOpen={() => setDetail(item)} onInstall={() => requestInstall(item)} />)}</div> : <Card className="store-empty-card"><EmptyState icon={kind === 'theme' ? <Palette size={30} /> : kind === 'font' ? <Type size={30} /> : <Box size={30} />} title={query ? '没有匹配的条目' : `还没有${KIND_LABEL[kind]}上架`} description={query ? '换个关键词或分类试试。' : '成为第一个投稿的人，审核通过后会出现在这里。'} action={<Button onClick={() => openSubmit()} disabled={!canSubmit}><Upload size={18} />投稿{KIND_LABEL[kind]}</Button>} /></Card>}

    <SubmitModal
      open={submitOpen}
      kind={kind}
      categories={categories}
      initial={submitInitial}
      onClose={() => { setSubmitOpen(false); setSubmitInitial(null); }}
      onDone={async (submission) => {
        setSubmitOpen(false);
        setSubmitInitial(null);
        toast('已提交审核，通过后会出现在商店里');
        await refreshLists();
        setMineOpen(true);
      }}
    />

    <Modal open={mineOpen} onClose={() => setMineOpen(false)} size="lg" title="投稿记录" description="仅显示自己的投稿。">
      <MySubmissions submissions={mySubmissions} currentUser={user} loading={mine.loading} error={mine.error} onReload={mine.reload} onUpdate={(submission) => { setMineOpen(false); openSubmit(submission); }} />
    </Modal>

    <DetailModal
      item={detail}
      installed={detail ? installedFor(detail) : null}
      onClose={() => setDetail(null)}
      onInstall={() => { if (detail) requestInstall(detail); }}
      onUninstall={() => { if (detail) setUninstallItem(detail); }}
      onDownload={detail ? () => { location.href = '/api/store/file/' + encodeURIComponent(detail.id); } : undefined}
    />

    {(() => {
      const state = installItem ? installedFor(installItem) : null;
      return <Modal open={!!installItem} onClose={() => { if (!installing) setInstallItem(null); }} size="sm" title={!installItem ? '' : state?.update ? (installItem.kind === 'theme' ? '更新主题' : installItem.kind === 'font' ? '更新字体' : '更新插件') : (installItem.kind === 'theme' ? '安装主题' : installItem.kind === 'font' ? '安装字体' : '安装插件')} description={installItem ? installItem.name + ' v' + installItem.version : ''}
        footer={<><Button variant="ghost" disabled={installing} onClick={() => setInstallItem(null)}>取消</Button><Button loading={installing} onClick={() => installItem && doInstall(installItem)}>{state?.update ? '确认更新' : '确认安装'}</Button></>}>
        {installItem && <InstallWarning item={installItem} installed={!!state?.installed} />}
      </Modal>;
    })()}

    <Modal open={!!uninstallItem} onClose={() => { if (!uninstalling) setUninstallItem(null); }} size="sm" title={uninstallItem ? `卸载${KIND_LABEL[uninstallItem.kind as Kind] || ''}` : ''} description={uninstallItem?.name || ''}
      footer={<><Button variant="ghost" disabled={uninstalling} onClick={() => setUninstallItem(null)}>取消</Button><Button variant="danger" loading={uninstalling} onClick={doUninstall}>确认卸载</Button></>}>
      {uninstallItem && <div className="store-install-warning">
        <div className="store-warning-title"><AlertTriangle size={20} /><strong>{uninstallItem.kind === 'plugin' ? '插件数据会一起删除' : uninstallItem.kind === 'theme' ? '会移除本机保存的主题' : '会清除当前服务端字体'}</strong></div>
        <p>{uninstallItem.kind === 'plugin' ? '卸载会删除插件文件和它自己的 data/ 数据；需要保留时请先备份。' : uninstallItem.kind === 'theme' ? '卸载后如果正在使用这个主题，会回到深色主题。' : '卸载后所有设备都会回到系统默认字体。'}</p>
      </div>}
    </Modal>
  </div>;
}

function InstallWarning({ item, installed }: { item: StoreItem; installed: boolean }) {
  if (item.kind === 'font') {
    return <div className="store-install-warning">
      <div className="store-warning-title"><AlertTriangle size={20} /><strong>字体会替换当前界面文字</strong></div>
      <p>安装后会写入当前服务，并替换你现在的自定义字体。字体由第三方作者提供，审核只检查文件格式和可读性，请确认你信任作者。</p>
      <div className="store-review-line"><ShieldCheck size={16} />已审核 · 审核员 {item.reviewedBy || '—'}</div>
      {installed && <p className="muted">这个字体已经安装过，确认后会替换为最新版本。</p>}
    </div>;
  }
  if (item.kind === 'theme') {
    return <div className="store-install-warning">
      <div className="store-warning-title"><AlertTriangle size={20} /><strong>主题可能改变整个界面</strong></div>
      <p>这个主题会注入自定义 CSS，可能改变颜色、布局和字体。只安装你信任的作者发布的主题。</p>
      <div className="store-review-line"><ShieldCheck size={16} />已审核 · 审核员 {item.reviewedBy || '—'}</div>
      {installed && <p className="muted">这个主题已经在本机保存过，确认后会重新应用最新版本。</p>}
    </div>;
  }
  const permissions: string[] = item.permissions || [];
  return <div className="store-install-warning">
    <div className="store-warning-title"><AlertTriangle size={20} /><strong>{installed ? '更新会保留插件数据' : '第一次安装，请确认权限'}</strong></div>
    <p>插件是由第三方作者提供的代码，审核只做格式和人工检查，不等于绝对安全。请确认你信任作者。</p>
    <div className="store-permissions">
      <span className="muted">申请权限</span>
      {permissions.length ? permissions.map((permission) => <code key={permission}>{permission}</code>) : <span>不申请额外权限</span>}
    </div>
    <div className="store-review-line"><ShieldCheck size={16} />已审核 · 审核员 {item.reviewedBy || '—'}</div>
    {installed && <p className="muted">更新会覆盖程序文件，但会保留插件自己的 data/ 数据。</p>}
  </div>;
}

function DetailModal({ item, installed, onClose, onInstall, onUninstall, onDownload }: { item: StoreItem | null; installed: InstalledState | null; onClose: () => void; onInstall: () => void; onUninstall: () => void; onDownload?: () => void }) {
  return <Modal open={!!item} onClose={onClose} size="xl" title={item ? <span className="store-detail-title">{item.name}<Badge tone="success">已审核</Badge>{item.official && <Badge tone="warning">官方</Badge>}</span> : ''} description={item ? `${KIND_LABEL[item.kind as Kind]} · v${item.version} · ${item.category || '其他'}` : ''}
    footer={item ? <><Button variant="ghost" onClick={onDownload}><Download size={17} />下载</Button>{installed?.canUninstall && <Button variant="ghost" onClick={onUninstall}><Trash2 size={17} />卸载</Button>}<Button onClick={onInstall}>{installLabel(installed || { installed: false, update: false, version: '', canUninstall: false }, item)}</Button></> : undefined}>
    {item && <div className="store-detail">
      {!!item.screenshots?.filter(Boolean).length && <div className="store-gallery">{item.screenshots.filter(Boolean).slice(0, 3).map((shot: string, index: number) => <img key={shot + index} src={shot} alt={`截图 ${index + 1}`} loading="lazy" />)}</div>}
      <AuthorLine item={item} />
      <p className="store-detail-desc">{item.description}</p>
      <div className="store-detail-grid">
        <div><span>版本</span><strong>v{item.version}</strong></div>
        <div><span>大小</span><strong>{fmtSize(item.size)}</strong></div>
        <div><span>分类</span><strong>{item.category || '其他'}</strong></div>
        <div><span>审核员</span><strong>{item.reviewedBy || '—'}</strong></div>
      </div>
      {installed?.installed && <div className="store-installed-line"><CheckCircle2 size={16} /><span>已安装{installed.version ? ` v${installed.version}` : ''}{installed.update ? ` · 可更新到 v${item.version}` : ''}</span></div>}
      {item.kind === 'plugin' && <div className="store-permissions"><span className="muted">权限</span>{item.permissions?.length ? item.permissions.map((permission: string) => <code key={permission}>{permission}</code>) : <span>不申请额外权限</span>}</div>}
      {item.kind === 'font' && <div className="store-permissions"><span className="muted">字体格式</span><code>{item.font?.format || '未知'}</code><code>{item.font?.ext || ''}</code></div>}
      <div className="store-hash"><span>SHA-256</span><code>{item.sha256 || '—'}</code></div>
      <p className="muted">下载和安装都会校验 SHA-256；云端用户的插件由平台推送到自己的独立实例。</p>
    </div>}
  </Modal>;
}

function MySubmissions({ submissions, currentUser, loading, error, onReload, onUpdate }: { submissions: Submission[]; currentUser: any; loading: boolean; error: any; onReload: () => void; onUpdate: (submission: Submission) => void }) {
  const groups = useMemo(() => groupSubmissions(submissions), [submissions]);
  if (loading && !submissions.length) return <LoadingState text="正在读取投稿记录…" />;
  if (error) return <ErrorState error={error} onRetry={onReload} />;
  if (!submissions.length) return <EmptyState title="还没有投稿记录" description="上传插件、主题或字体，审核通过后上架。" />;
  return <div className="store-my-list">{groups.map((group) => {
    const submission = group.latest;
    const older = group.versions.slice(1);
    const meta = STATUS[submission.status] || STATUS.pending;
    const canEdit = String(submission.author?.id || '') === String(currentUser?.id || '');
    return <div className="store-my-item" key={group.key}>
      <div className="store-my-main">
        <div className="store-card-title-row"><strong>{submission.name}</strong><Badge tone={meta.tone}>{meta.label}</Badge>{submission.official && <Badge tone="warning">官方</Badge>}</div>
        <p>{KIND_LABEL[submission.kind as Kind]} · v{submission.version} · {submission.category || '其他'} · {fmtDate(submission.createdAt)}</p>
        {submission.status === 'rejected' && <div className="store-reject"><XCircle size={16} /><span>审核意见：{submission.rejectReason || '未填写原因'}</span>{submission.reviewedByName && <small>审核员 {submission.reviewedByName}</small>}</div>}
        {submission.status === 'approved' && <div className="store-approved-line"><CheckCircle2 size={16} /><span>已通过{submission.reviewedByName ? ` · 审核员 ${submission.reviewedByName}` : ''}{submission.selfReview ? ' · 官方自审' : ''}</span></div>}
        {submission.status === 'pending' && <div className="store-pending-line"><Clock3 size={16} /><span>等待审核。</span></div>}
        {older.length > 0 && <details className="store-history">
          <summary>版本历史 · {older.length} 个旧版本</summary>
          <div className="store-history-list">{older.map((version) => {
            const versionMeta = STATUS[version.status] || STATUS.pending;
            return <div className="store-history-item" key={version.id}>
              <span>v{version.version}</span>
              <Badge tone={versionMeta.tone}>{versionMeta.label}</Badge>
              <small>{fmtDate(version.createdAt)}</small>
            </div>;
          })}</div>
        </details>}
      </div>
      <div className="action-row">
        {canEdit && (submission.status === 'approved' || submission.status === 'rejected') && <Button variant="secondary" size="sm" onClick={() => onUpdate(submission)}>{submission.status === 'rejected' ? '修改后重提' : '发新版本'}</Button>}
      </div>
    </div>;
  })}</div>;
}

function SubmitModal({ open, kind, categories, initial, onClose, onDone }: { open: boolean; kind: Kind; categories: string[]; initial: any; onClose: () => void; onDone: (submission: Submission) => void }) {
  const [name, setName] = useState('');
  const [version, setVersion] = useState('1.0.0');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [shots, setShots] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const shotsRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setName(initial?.name || '');
    setVersion(initial?.version || '1.0.0');
    setDescription(initial?.description || '');
    setCategory(initial?.category || categories[categories.length - 1] || '');
    setFile(null); setShots([]); setError('');
    if (fileRef.current) fileRef.current.value = '';
    if (shotsRef.current) shotsRef.current.value = '';
  }, [open, initial, categories]);

  function pickFile(next: File | null) {
    setError('');
    if (!next) { setFile(null); return; }
    const limit = kind === 'plugin' ? 20 * 1024 * 1024 : kind === 'theme' ? 1024 * 1024 : 12 * 1024 * 1024;
    if (next.size > limit) {
      setError(kind === 'plugin' ? '插件 ZIP 不能超过 20MB' : kind === 'theme' ? '主题 JSON 不能超过 1MB' : '字体文件不能超过 12MB');
      return;
    }
    if (kind === 'plugin' && !/\.zip$/i.test(next.name)) { setError('插件请上传 ZIP 文件'); return; }
    if (kind === 'theme' && !/\.json$/i.test(next.name)) { setError('主题请上传 JSON 文件'); return; }
    if (kind === 'font' && !/\.(ttf|otf|woff2?)$/i.test(next.name)) { setError('字体请上传 TTF / OTF / WOFF / WOFF2 文件'); return; }
    setFile(next);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    if (!name.trim() || name.trim().length < 2) { setError('请填写 2–60 字的名称'); return; }
    if (!description.trim() || description.trim().length < 10) { setError('请填写至少 10 字的简介'); return; }
    if (kind === 'font' && !/^[0-9A-Za-z][0-9A-Za-z._+-]{0,23}$/.test(version.trim())) { setError('版本号格式不对，例如 1.0.0'); return; }
    if (!file) { setError(kind === 'plugin' ? '请选择插件 ZIP' : kind === 'theme' ? '请选择主题 JSON' : '请选择字体文件'); return; }
    setBusy(true);
    try {
      const meta = { type: kind, name: name.trim(), version: version.trim(), description: description.trim(), category, filename: file.name, ...(kind === 'font' && initial?.itemId ? { id: initial.itemId } : {}) };
      const result: any = await api('/api/store/submissions?type=' + kind + '&filename=' + encodeURIComponent(file.name), {
        method: 'POST',
        headers: { 'X-JZ-Meta': encodeMeta(meta) },
        body: file,
        timeoutMs: 180000,
      });
      const submission = result.submission;
      for (const shot of shots.slice(0, 3)) {
        await api('/api/store/submissions/' + encodeURIComponent(submission.id) + '/screenshots?filename=' + encodeURIComponent(shot.name), {
          method: 'POST', body: shot, timeoutMs: 60000,
        });
      }
      onDone(submission);
    } catch (err: any) {
      setError(err?.message || '提交失败');
    } finally { setBusy(false); }
  }

  return <Modal open={open} onClose={() => { if (!busy) onClose(); }} size="lg" title={`投稿${KIND_LABEL[kind]}`} description="名称、简介和分类会公开展示；审核通过后自动发布到 jz-store。"
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>取消</Button><Button type="submit" form="store-submit-form" loading={busy}>提交审核</Button></>}>
    <form id="store-submit-form" className="stack store-submit-form" onSubmit={submit}>
      {initial?.itemId && <div className="inline-notice"><RefreshCw size={18} /><span>正在为「{initial.itemId}」发新版本。{kind === 'font' ? '请修改下面的版本号。' : '请先修改包内版本号，否则会被拒绝。'}</span></div>}
      <Field label="名称"><Input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} placeholder={kind === 'plugin' ? '例如：家庭天气提醒' : kind === 'theme' ? '例如：暖橙夜间主题' : '例如：霞鹜文楷'} disabled={busy} /></Field>
      {kind === 'font' && <Field label="版本" hint="发新版本时必须改版本号。"><Input value={version} onChange={(event) => setVersion(event.target.value)} maxLength={24} placeholder="1.0.0" disabled={busy} /></Field>}
      <Field label="简介" hint="至少 10 字，说明功能和适用场景；字体可以写字形风格、适用字号和授权来源。"><Textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={4} maxLength={600} disabled={busy} placeholder={kind === 'font' ? '这个字体适合什么场景？' : '这个插件/主题能做什么？'} /></Field>
      <Field label="分类"><Select value={category} onChange={(event) => setCategory(event.target.value)} disabled={busy}>{categories.map((item) => <option value={item} key={item}>{item}</option>)}</Select></Field>
      <Field label={kind === 'plugin' ? '插件 ZIP（最大 20MB）' : kind === 'theme' ? '主题 JSON（最大 1MB）' : '字体文件（最大 12MB）'} hint={kind === 'plugin' ? 'ZIP 根目录要有 plugin.json 和入口文件；第一次安装会显示权限确认。' : kind === 'theme' ? 'CSS 最大 512KB；仍禁止 @import，外部图片和字体 URL 可用；安装前会提示主题可能改变界面。' : '支持 .ttf / .otf / .woff / .woff2；安装后会替换当前自定义字体。'}>
        <input ref={fileRef} className="store-file-input" type="file" accept={kind === 'plugin' ? '.zip,application/zip' : kind === 'theme' ? '.json,application/json' : '.ttf,.otf,.woff,.woff2,font/*'} onChange={(event) => pickFile(event.target.files?.[0] || null)} disabled={busy} />
        <div className="store-file-row"><span>{file ? `${file.name} · ${fmtSize(file.size)}` : '选择一个文件'}</span>{file && <Button type="button" variant="ghost" size="sm" onClick={() => { setFile(null); if (fileRef.current) fileRef.current.value = ''; }} disabled={busy}>移除</Button>}</div>
      </Field>
      <Field label="截图（可选，最多 3 张）" hint="JPG/PNG，每张最大 2MB；会展示在商店卡片和详情里。">
        <input ref={shotsRef} className="store-file-input" type="file" accept="image/png,image/jpeg" multiple onChange={(event) => {
          const list = Array.from(event.target.files || []).slice(0, 3);
          const bad = list.find((shot) => shot.size > 2 * 1024 * 1024 || !/^image\/(png|jpeg)$/.test(shot.type));
          if (bad) { setError('截图只支持 JPG/PNG，且每张不超过 2MB'); setShots([]); return; }
          setShots(list);
        }} disabled={busy} />
        <div className="store-file-row"><span>{shots.length ? shots.map((shot) => shot.name).join('、') : '不传截图也可以'}</span></div>
      </Field>
      {error && <div className="inline-notice store-error" role="alert"><AlertTriangle size={18} /><span>{error}</span></div>}
      <div className="store-submit-rules"><ShieldCheck size={17} /><span>每个用户最多 5 个待审、每天最多 10 次投稿；新账号注册满 24 小时才能投稿。管理员和超管不受限制。每次发新版本都要重新审核。</span></div>
    </form>
  </Modal>;
}
