import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Activity, ArrowLeft, ArrowRight, Bell, CheckCheck, ChevronUp, Grid2X2, Home, List, LogOut, MapPin, MessageCircle, Moon, Puzzle, RefreshCw, Settings2, ShieldCheck, Store, Sun, UserRound, X } from 'lucide-react';
import { AppProvider, useApp } from './context/AppContext';
import { layoutRect, layoutViewport } from './lib/displayScale';
import { api, post } from './lib/api';
import { Button, EmptyState, ErrorState, Field, Input, LoadingState, Modal, ToastHost, toast } from './components/ui';
import CloudUpdate from './components/CloudUpdate';
import AdminWelcome from './components/AdminWelcome';
import { useSlidingIndicator } from './components/useSlidingIndicator';
import HomePage from './pages/HomePage';
import AccountPage from './pages/AccountPage';
import OverviewPage from './pages/OverviewPage';
import AnnouncementsPage from './pages/AnnouncementsPage';
import ChatPage from './pages/ChatPage';
import LocationPage from './pages/LocationPage';
import GuardPage from './pages/GuardPage';
import FeaturesPage from './pages/FeaturesPage';
import DevicePage from './pages/DevicePage';
import IntegrationsPage from './pages/IntegrationsPage';
import AiPage from './pages/AiPage';
import PluginsPage from './pages/PluginsPage';
import PluginPage from './pages/PluginPage';
import StorePage from './pages/StorePage';
import BindPage from './pages/BindPage';
import LogsPage from './pages/LogsPage';
import './route-motion.css';
import './pages/home-shell.css';
import './notification-center.css';

const navigation = [{ page: 'home', title: '主页', icon: Home }, { page: 'chat', title: '聊天', icon: MessageCircle }, { page: 'location', title: '定位', icon: MapPin }, { page: 'store', title: '商店', icon: Store }, { page: 'more', title: '功能', icon: Grid2X2 }, { page: 'me', title: '我的', icon: UserRound }, { page: 'plugins', title: '插件', icon: Puzzle }];
const devicePages = ['overview', 'location', 'guard', 'profile', 'friends', 'contacts', 'health', 'apps', 'wifi', 'alarms', 'settings', 'hidden'];
const pageNames: Record<string, string> = { home: '主页', chat: '聊天', location: '定位', store: '商店', more: '全部功能', me: '我的', account: '账号', overview: '设备概览', announcements: '公告', guard: '安全区域', profile: '宝贝资料', friends: '手表好友', contacts: '通讯录', health: '健康数据', apps: '应用管理', wifi: 'Wi-Fi', alarms: '闹钟', settings: '设备设置', hidden: '高级信息', ai: 'AI 助手', plugins: '插件管理', plugin: '插件应用', bind: '绑定手表', logs: '实时日志' };
type NavigationEntry = { key: string; page: string; title: string; icon: typeof Home; pluginId?: string };

class PageBoundary extends React.Component<{ children: React.ReactNode }, { error: any }> {
  state = { error: null };
  static getDerivedStateFromError(error: any) { return { error }; }
  render() { return this.state.error ? <ErrorState error={this.state.error} onRetry={() => this.setState({ error: null })} /> : this.props.children; }
}
function RouteView() {
  const { page, watchId, account, loading, watchError, tokenInvalid, navigate, refreshWatches } = useApp();
  if (loading && devicePages.includes(page)) return <LoadingState />;
  if (devicePages.includes(page) && !watchId) {
    if (watchError && account.loggedIn) return <ErrorState error={watchError} onRetry={refreshWatches} />;
    const needLogin = !account.loggedIn || tokenInvalid;
    return <EmptyState title={tokenInvalid ? '家长账号登录已过期' : needLogin ? '登录后，连接孩子的手表' : '添加你的第一块手表'} description={needLogin ? '使用家长端账号登录，即可查看和管理已绑定的手表。' : '绑定后，位置、健康和设备设置会出现在这里。'} action={<Button onClick={() => navigate(needLogin ? 'account' : 'bind')}>{needLogin ? '登录家长账号' : '绑定手表'}<ArrowRight size={16} /></Button>} />;
  }
  const pages: Record<string, React.ComponentType> = { home: HomePage, account: AccountPage, overview: OverviewPage, announcements: AnnouncementsPage, chat: ChatPage, location: LocationPage, guard: GuardPage, more: FeaturesPage, me: IntegrationsPage, ai: AiPage, plugins: PluginsPage, plugin: PluginPage, store: StorePage, bind: BindPage, logs: LogsPage };
  const Component = pages[page] || (devicePages.includes(page) ? DevicePage : FeaturesPage);
  return <Component />;
}
function Signature() {
  return <span className="powered-by"><img className="footer-mascot" src="/assets/node-mascot.svg" alt="Node.js" width="21" height="24" /><span className="signature-text">{'BY:'}<a href="https://blog.laolibuhuifei.com/" target="_blank" rel="noopener noreferrer">laolibuhuifei</a><span className="signature-sep">-</span><a href="https://xiezhoubk.top/" target="_blank" rel="noopener noreferrer">xiezhou</a></span></span>;
}
function NotificationBell() {
  const { panelUser } = useApp();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<any[]>([]);
  const [unread, setUnread] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [onebotKey, setOnebotKey] = useState('');
  const [targets, setTargets] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);
  const load = async () => {
    try {
      const result = await api('/api/user/notifications', { silent401: true, timeoutMs: 8000 });
      setItems(Array.isArray(result?.items) ? result.items : []);
      setUnread(Number(result?.unread || 0));
    } catch {}
  };
  useEffect(() => {
    if (!panelUser) { setItems([]); setUnread(0); return; }
    void load();
    const timer = setInterval(() => { void load(); }, 30000);
    return () => clearInterval(timer);
  }, [panelUser?.id]);
  const openCenter = async () => {
    setOpen((current) => !current);
    if (!open) void load();
  };
  const markAll = async () => {
    await api('/api/user/notifications/read', { method: 'POST', body: { all: true }, silent401: true }).catch(() => {});
    setItems((current) => current.map((item) => ({ ...item, readAt: item.readAt || Date.now() })));
    setUnread(0);
  };
  const openItem = async (item: any) => {
    if (!item.readAt) {
      await api('/api/user/notifications/read', { method: 'POST', body: { id: item.id }, silent401: true }).catch(() => {});
      setItems((current) => current.map((row) => row.id === item.id ? { ...row, readAt: Date.now() } : row));
      setUnread((value) => Math.max(0, value - 1));
    }
    if (item.url) {
      const hash = String(item.url).includes('#') ? String(item.url).slice(String(item.url).indexOf('#')) : '#/' + String(item.url).replace(/^\/+/, '');
      window.location.hash = hash.replace(/^#/, '');
      setOpen(false);
    }
  };
  const openSettings = async () => {
    setSettingsOpen(true);
    try {
      const [settings, chat] = await Promise.all([
        api('/api/user/notification-settings', { silent401: true }),
        api('/api/chats/targets', { silent401: true }).catch(() => ({ targets: [] })),
      ]);
      setWebhookUrl(settings?.webhookUrl || '');
      setOnebotKey(settings?.onebotKey || '');
      setTargets(Array.isArray(chat?.targets) ? chat.targets : []);
    } catch {}
  };
  const saveSettings = async () => {
    setSaving(true);
    try {
      await api('/api/user/notification-settings', { method: 'POST', body: { webhookUrl, onebotKey } });
      toast('通知设置已保存', 'success');
      setSettingsOpen(false);
    } catch (error: any) {
      toast(error?.message || '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };
  if (!panelUser) return null;
  return <div className="notification-center">
    <Button variant="ghost" size="icon" aria-label={unread ? `通知中心，${unread} 条未读` : '通知中心'} title="通知中心" onClick={openCenter}>
      <span className="notification-bell"><Bell size={19} />{unread > 0 && <i>{unread > 99 ? '99+' : unread}</i>}</span>
    </Button>
    {open && createPortal(
      <dialog
        className="notification-panel"
        aria-label="通知中心"
        ref={(node) => { if (node && !node.open) node.showModal(); }}
        onCancel={(event) => { event.preventDefault(); setOpen(false); }}
        onClick={(event) => { if (event.target === event.currentTarget) setOpen(false); }}
      >
        <header><div><strong>通知中心</strong><span>{unread ? unread + ' 条未读' : '全部已读'}</span></div><div className="action-row"><Button variant="ghost" size="icon" title="通知设置" aria-label="通知设置" onClick={openSettings}><Settings2 size={17} /></Button><Button variant="ghost" size="icon" title="全部标为已读" aria-label="全部标为已读" onClick={markAll}><CheckCheck size={17} /></Button></div></header>
        {settingsOpen ? <div className="notification-settings">
          <Field label="Webhook 地址"><Input value={webhookUrl} placeholder="https://example.com/jz-hook" onChange={(event) => setWebhookUrl(event.target.value)} /></Field>
          <Field label="OneBot 会话"><select className="input" value={onebotKey} onChange={(event) => setOnebotKey(event.target.value)}><option value="">不推送</option>{targets.map((target) => <option key={target.key} value={target.key}>{target.type === 'group' ? '群聊' : '单聊'} · {target.name || target.key}</option>)}</select></Field>
          <div className="action-row"><Button variant="secondary" onClick={() => setSettingsOpen(false)}>返回</Button><Button loading={saving} onClick={saveSettings}>保存设置</Button></div>
        </div> : items.length ? <div className="notification-list">{items.map((item) => <button type="button" key={item.id} className={`notification-item ${item.readAt ? '' : 'unread'}`} onClick={() => openItem(item)}><span className="notification-dot" /><span><strong>{item.title}</strong><p>{item.body}</p><small>{new Date(item.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</small></span></button>)}</div> : <p className="notification-empty">暂时没有通知。审核结果、插件报错和商店状态会出现在这里。</p>}
      </dialog>, document.body)}
  </div>;
}

function Shell() {
  const { page, params, navigate, watches, watchId, account, panelUser, refreshAll, plugins, pluginsEnabled, themeBase, themeName, setTheme, tokenInvalid, watchError } = useApp();
  const [refreshing, setRefreshing] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [mobile, setMobile] = useState(() => window.innerWidth < 768);
  const chatThreadRoute = page === 'chat' && !!params.key && account.loggedIn && !tokenInvalid;
  const [expanded, setExpanded] = useState(false);
  const dock = useRef<HTMLElement>(null);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const morePanel = useRef<HTMLDivElement>(null);
  const moreId = useId();
  const moreHeadingId = useId();
  const active = ['chat', 'location', 'home', 'plugins', 'store'].includes(page) ? page : page === 'announcements' ? 'home' : ['me', 'account', 'logs'].includes(page) ? 'me' : page === 'plugin' ? 'plugins' : 'more';
  const pluginEntries: NavigationEntry[] = (pluginsEnabled === false ? [] : plugins).filter(item => item.hasUi && item.loaded && !item.disabled).map(item => ({
    key: `plugin:${item.id}`, page: 'plugin', pluginId: String(item.id), title: item.uiTitle || item.name || String(item.id), icon: Puzzle,
  }));
  const entries: NavigationEntry[] = [...navigation.map(item => ({ ...item, key: item.page })), ...pluginEntries];
  const selected = page === 'plugin' && pluginEntries.some(item => item.pluginId === String(params.id)) ? `plugin:${params.id}` : active;
  const mobileOverflow = mobile && entries.length > 5;
  const visibleEntries = mobileOverflow ? entries.slice(0, 4) : entries;
  const overflowEntries = mobileOverflow ? entries.slice(4) : [];
  const overflowSelected = mobileOverflow && overflowEntries.some(item => item.key === selected);
  const selectedTitle = entries.find(item => item.key === selected)?.title || '我的';
  const headerName = panelUser?.nickname || '我的账号';
  const dockIndicator = useSlidingIndicator(dock, overflowSelected ? 'overflow' : selected, 'navigation', visibleEntries.map(item => item.key).join('|') + `/${mobileOverflow}`);
  const subpage = !navigation.some(item => item.page === page);
  const nextTheme = themeBase === 'light' ? 'dark' : 'light';
  const ThemeIcon = themeBase === 'light' ? Moon : Sun;
  const pageIdentity = `${page}/${params.id || ''}`;
  const boundaryIdentity = `${pageIdentity}/${['home', 'chat'].includes(page) ? '' : watchId}`;
  useEffect(() => { document.title = `${pageNames[page] || '全部功能'} · JZClientForNode`; }, [page]);
  useEffect(() => {
    const openLogout = () => setLogoutOpen(true);
    window.addEventListener('jz:logout', openLogout);
    return () => window.removeEventListener('jz:logout', openLogout);
  }, []);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)');
    const update = () => setMobile(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useLayoutEffect(() => {
    if (!mobile || !chatThreadRoute) return;
    const scrollTop = window.scrollY;
    document.documentElement.classList.add('chat-mobile-open');
    return () => {
      document.documentElement.classList.remove('chat-mobile-open');
      window.scrollTo({ top: scrollTop, behavior: 'instant' });
    };
  }, [mobile, chatThreadRoute]);
  useEffect(() => {
    if (morePanel.current?.matches(':popover-open')) morePanel.current.hidePopover();
    setExpanded(false);
  }, [pageIdentity, mobileOverflow]);
  useEffect(() => {
    if (!expanded) return;
    let frame = 0;
    const update = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(positionMore); };
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('resize', update); window.removeEventListener('scroll', update, true); };
  }, [expanded]);
  function positionMore() {
    if (!dock.current || !moreTrigger.current || !morePanel.current) return;
    const anchor = layoutRect(moreTrigger.current);
    const dockBounds = layoutRect(dock.current);
    const header = document.querySelector('.app-header');
    const headerBottom = header ? layoutRect(header).bottom : 76;
    const viewport = layoutViewport();
    const width = Math.min(360, viewport.width - 32);
    const left = Math.max(16, Math.min(anchor.right - width, viewport.width - width - 16));
    const availableHeight = Math.max(64, dockBounds.top - headerBottom - 24);
    morePanel.current.style.setProperty('--nav-more-left', `${left}px`);
    morePanel.current.style.setProperty('--nav-more-bottom', `${viewport.height - dockBounds.top + 8}px`);
    morePanel.current.style.setProperty('--nav-more-width', `${width}px`);
    morePanel.current.style.setProperty('--nav-more-height', `${Math.min(440, availableHeight)}px`);
  }
  function closeMore() {
    morePanel.current?.hidePopover?.();
    moreTrigger.current?.focus({ preventScroll: true });
  }
  function openEntry(item: NavigationEntry) {
    closeMore();
    navigate(item.page, item.pluginId ? { id: item.pluginId } : undefined);
  }
  async function refresh() { setRefreshing(true); try { await refreshAll(); toast('已刷新'); } finally { setRefreshing(false); } }
  async function logout() {
    setLoggingOut(true);
    try { await post('/api/user/logout'); } catch {}
    try { await post('/api/auth/logout'); } catch {}
    try { sessionStorage.removeItem('jz_admin_welcome_shown'); } catch {}
    location.href = '/';
  }
  return <div className={`app-shell page-${page}${chatThreadRoute ? ' chat-thread-route' : ''}`}>
    <a className="skip-link" href="#main-content">跳到主要内容</a>
    <header className="app-header"><div className="header-inner"><button className="brand" type="button" onClick={() => navigate('home')} aria-label="JZClientForNode 主页"><img className="home-brand-image" src="/assets/icon.png" alt="" width="48" height="48" /><span>JZClientForNode<span className="brand-caption">手表家长端</span></span></button>
      <div className="header-actions"><span className="header-connection"><i className="status-dot online" />本地服务已连接</span><NotificationBell /><Button variant="ghost" size="icon" aria-label={`切换为${nextTheme === 'light' ? '浅色' : '深色'}主题，当前${themeName}`} title={`切换为${nextTheme === 'light' ? '浅色' : '深色'}主题（当前：${themeName}）`} onClick={() => setTheme(nextTheme)}><ThemeIcon size={19} /></Button><Button variant="ghost" size="icon" aria-label="实时日志" title="实时日志" onClick={() => navigate('logs')}><List size={19} /></Button>{page !== 'home' && <Button variant="ghost" size="icon" aria-label="刷新页面数据" title="刷新" disabled={refreshing} onClick={refresh}><RefreshCw size={18} className={refreshing ? 'spin' : ''} /></Button>}<button type="button" className="account-chip" onClick={() => navigate('me')} aria-label={`打开我的个人中心：${headerName}`} title={headerName}><span className="account-avatar">{panelUser?.avatarUrl ? <img src={panelUser.avatarUrl} alt="" /> : <UserRound size={16} />}</span><span>{headerName}</span></button><Button variant="ghost" size="icon" className="header-logout" aria-label="退出前台登录" title="退出前台登录" onClick={() => setLogoutOpen(true)}><LogOut size={19} aria-hidden="true" /></Button></div>
    </div></header>
    <main id="main-content" className="main-content" tabIndex={-1}>
      {page !== 'home' && <div className="shell-page-tools">{subpage && <button type="button" className="back-link" onClick={() => navigate(active === 'home' ? 'home' : active === 'me' ? 'me' : 'more')}><ArrowLeft size={16} />{active === 'home' ? '返回主页' : active === 'me' ? '返回我的' : '返回全部功能'}</button>}<Button className="shell-mobile-refresh" variant="ghost" loading={refreshing} onClick={refresh} aria-label="刷新页面数据">{!refreshing && <RefreshCw size={18} aria-hidden="true" />}刷新数据</Button></div>}
      {tokenInvalid && page !== 'account' && <div className="inline-notice" role="alert"><ShieldCheck size={18} /><span>家长账号登录已失效，请重新登录。</span><Button variant="secondary" size="sm" onClick={() => navigate('account')}>重新登录</Button></div>}
      {watchError && account.loggedIn && !tokenInvalid && <div className="inline-notice"><Activity size={18} /><span>手表列表暂未更新：{watchError}</span><Button variant="ghost" size="sm" onClick={refresh}>重试</Button></div>}
      <div className="route-transition" key={pageIdentity}><PageBoundary key={boundaryIdentity}><RouteView /></PageBoundary></div>
      <footer className="app-footer"><Signature /></footer>
    </main>
    <nav ref={dock} className="floating-dock" aria-label="主导航"><span className="selection-indicator" ref={dockIndicator} aria-hidden="true" />{visibleEntries.map(item => <button type="button" className={`dock-item ${item.pluginId ? 'dock-plugin-app' : ''} ${selected === item.key ? 'active' : ''}`} data-nav-value={item.key} key={item.key} aria-current={selected === item.key ? 'page' : undefined} title={item.title} onClick={() => navigate(item.page, item.pluginId ? { id: item.pluginId } : undefined)}><item.icon size={21} strokeWidth={1.7} /><span className="navigation-entry-label"><span className="navigation-entry-title">{item.title}</span>{item.pluginId && <span className="navigation-plugin-badge">插件</span>}</span></button>)}{mobileOverflow && <Button ref={moreTrigger} variant="ghost" className={`dock-item dock-more ${overflowSelected ? 'active' : ''}`} data-nav-value="overflow" popoverTarget={moreId} aria-label={overflowSelected ? `更多板块，当前${selectedTitle}` : '展开更多板块'} aria-haspopup="dialog" aria-controls={moreId} aria-expanded={expanded} aria-current={overflowSelected ? 'true' : undefined}><ChevronUp size={21} strokeWidth={1.7} aria-hidden="true" /><span>更多</span></Button>}</nav>
    {mobileOverflow && <div ref={morePanel} id={moreId} popover="auto" className="nav-more-popover" role="dialog" aria-modal="false" aria-labelledby={moreHeadingId} tabIndex={-1}
      onBeforeToggle={event => { if ((event.nativeEvent as ToggleEvent).newState === 'open') positionMore(); }}
      onToggle={event => {
        const open = (event.nativeEvent as ToggleEvent).newState === 'open';
        setExpanded(open);
        if (open) {
          const items = morePanel.current?.querySelector<HTMLElement>('.nav-more-items');
          if (items) items.scrollTop = 0;
          const target = morePanel.current?.querySelector<HTMLButtonElement>('[aria-current="page"]') || morePanel.current?.querySelector<HTMLButtonElement>('.nav-more-entry');
          target?.focus({ preventScroll: true });
          target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
        else if (morePanel.current?.contains(document.activeElement)) moreTrigger.current?.focus({ preventScroll: true });
      }}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMore(); } }}>
      <div className="nav-more-heading"><h2 id={moreHeadingId}>更多板块</h2><Button variant="ghost" size="icon" aria-label="关闭更多板块" onClick={closeMore}><X size={19} aria-hidden="true" /></Button></div>
      <nav className="nav-more-items" aria-label="其他板块"><ul className="nav-more-list">{overflowEntries.map(item => <li key={item.key}><button type="button" className={`nav-more-entry ${selected === item.key ? 'active' : ''}`} data-nav-value={item.key} aria-current={selected === item.key ? 'page' : undefined} onClick={() => openEntry(item)}><item.icon size={23} strokeWidth={1.7} aria-hidden="true" /><span className="navigation-entry-label"><span className="navigation-entry-title">{item.title}</span>{item.pluginId && <span className="navigation-plugin-badge">插件</span>}</span></button></li>)}</ul></nav>
    </div>}
    <CloudUpdate />
    <AdminWelcome />
    <Modal open={logoutOpen} onClose={() => { if (!loggingOut) setLogoutOpen(false); }} size="sm" title="退出前台登录" description="退出网页面板登录，回到登录页；小天才家长账号不会被退出。"
      footer={<><Button variant="ghost" onClick={() => setLogoutOpen(false)} disabled={loggingOut}>取消</Button><Button variant="danger" onClick={logout} loading={loggingOut}>确认退出</Button></>}>
      <p className="muted">退出后需要重新输入邮箱密码或面板令牌才能进入面板。</p>
    </Modal>
  </div>;
}
export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [mode, setMode] = useState<'login' | 'register' | 'token' | 'panel'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [qq, setQq] = useState('');
  const [code, setCode] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState(location.search.includes('auth=fail') ? '访问链接已失效，请重新登录。' : '');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [gateDark, setGateDark] = useState(document.documentElement.dataset.theme !== 'light');
  useEffect(() => {
    const ac = new AbortController();
    api('/api/auth/status', { signal: ac.signal, timeoutMs: 8000 })
      .then(data => { if (!ac.signal.aborted) setAuthed(!!data.authed); })
      .catch(e => { if (!ac.signal.aborted) { setError(e.message); setAuthed(false); } });
    const unauthorized = () => { setAuthed(false); setError('登录已失效，请重新登录。'); };
    window.addEventListener('jz:unauthorized', unauthorized);
    return () => { ac.abort(); window.removeEventListener('jz:unauthorized', unauthorized); };
  }, []);
  useEffect(() => { if (!authed) document.title = (authed === null ? '正在连接' : '登录') + ' · JZClientForNode'; }, [authed]);
  useEffect(() => { if (authed === false) { try { sessionStorage.removeItem('jz_admin_welcome_shown'); } catch {} } }, [authed]);
  useEffect(() => { if (!countdown) return; const timer = setTimeout(() => setCountdown(value => value - 1), 1000); return () => clearTimeout(timer); }, [countdown]);

  const isEmail = (value: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value.trim());

  async function sendCode() {
    if (!isEmail(email)) { setError('请输入正确的邮箱地址'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const result: any = await post('/api/user/send-code', { email: email.trim() });
      setCountdown(60);
      setNotice(result?.sent ? '验证码已发送到你的邮箱' : '邮箱服务尚未配置，验证码已写入服务端日志');
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function fetchLocalToken() {
    setError(''); setNotice(''); setBusy(true);
    try {
      const result: any = await post('/api/auth/local-token', {});
      const value = String(result?.token || '').trim();
      if (!value) throw new Error('服务端没有返回令牌');
      setToken(value);
      try { await navigator.clipboard?.writeText(value); } catch {}
      setNotice('已获取本机令牌并填入，点击「进入面板」即可。');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(''); setNotice(''); setBusy(true);
    try {
      if (mode === 'login') {
        if (!isEmail(email) || !password) throw new Error('请输入邮箱和密码');
        await post('/api/user/login', { email: email.trim(), password });
      } else if (mode === 'token') {
        if (!isEmail(email) || !token.trim()) throw new Error('请输入邮箱和你的令牌');
        await post('/api/user/login-token', { email: email.trim(), token: token.trim() });
      } else if (mode === 'panel') {
        if (!token.trim()) throw new Error('请输入面板访问令牌');
        await post('/api/auth/login', { token: token.trim() });
      } else {
        if (!isEmail(email)) throw new Error('请输入正确的邮箱地址');
        if (!code.trim()) throw new Error('请输入邮箱验证码');
        if (password.length < 6) throw new Error('密码至少 6 位');
        await post('/api/user/register', { email: email.trim(), code: code.trim(), password, qq: qq.trim() });
      }
      setPassword(''); setToken(''); setCode('');
      setAuthed(true);
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }

  const heading = mode === 'register' ? '注册账号' : mode === 'panel' ? '面板令牌' : '登录账号';
  const tip = mode === 'register' ? '邮箱注册后即可用邮箱 + 密码登录面板。'
    : mode === 'panel' ? '用部署时生成的面板访问令牌进入。'
      : '用邮箱和密码登录，也可以改用你自己设置的令牌。';

  return <><ToastHost />{authed === null ? <div className="boot-screen"><img className="boot-brand-image" src="/assets/icon.png" alt="" width="56" height="56" /><LoadingState text="正在连接本地服务…" /></div> : authed ? <AppProvider><Shell /></AppProvider> : <div className="auth-page">
    <button type="button" className="auth-theme button button-ghost button-icon" aria-label={`切换为${gateDark ? '浅色' : '深色'}主题`} onClick={() => { const dark = !gateDark; setGateDark(dark); document.documentElement.dataset.theme = dark ? 'dark' : 'light'; document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#050507' : '#f4f4f6'); window.dispatchEvent(new CustomEvent('jz:theme', { detail: dark ? 'dark' : 'light' })); try { localStorage.setItem('jz_theme', dark ? 'dark' : 'light'); } catch {} }}>{gateDark ? <Sun size={20} /> : <Moon size={20} />}</button>
    <div className="auth-brand"><img className="auth-brand-image" src="/assets/icon.png" alt="" width="48" height="48" /><span>JZClientForNode</span></div>
    <section className="auth-card" aria-labelledby="auth-heading">
      <div className="auth-card-heading"><span className="auth-access-icon"><ShieldCheck size={27} aria-hidden="true" /></span><h1 id="auth-heading">{heading}</h1><p>{tip}</p></div>
      {mode !== 'panel' && <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        <Button type="button" variant={mode === 'login' || mode === 'token' ? 'secondary' : 'ghost'} size="sm" onClick={() => { setMode('login'); setError(''); setNotice(''); }}>登录</Button>
        <Button type="button" variant={mode === 'register' ? 'secondary' : 'ghost'} size="sm" onClick={() => { setMode('register'); setError(''); setNotice(''); }}>注册</Button>
      </div>}
      <form onSubmit={submit} noValidate>
        {mode !== 'panel' && <Field label="邮箱"><Input type="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" autoComplete="email" autoFocus required disabled={busy} /></Field>}
        {mode === 'register' && <>
          <div className="field"><label className="field-label">邮箱验证码</label><div style={{ display: 'flex', gap: 8 }}><Input value={code} onChange={event => setCode(event.target.value)} placeholder="6 位验证码" inputMode="numeric" disabled={busy} /><Button type="button" variant="secondary" onClick={sendCode} disabled={busy || countdown > 0}>{countdown > 0 ? `${countdown}s` : '发送验证码'}</Button></div></div>
          <Field label="QQ 号（可选）"><Input value={qq} onChange={event => setQq(event.target.value)} placeholder="例如 10001" inputMode="numeric" disabled={busy} /></Field>
        </>}
        {(mode === 'login' || mode === 'register') && <Field label={mode === 'register' ? '设置密码（至少 6 位）' : '密码'}><Input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} placeholder="密码" required disabled={busy} /></Field>}
        {(mode === 'token' || mode === 'panel') && <Field label={mode === 'panel' ? '面板访问令牌' : '你的令牌'}>
          <div className="auth-token-row">
            <Input type="password" value={token} onChange={event => setToken(event.target.value)} placeholder={mode === 'panel' ? 'jz_...' : '你自己设置的令牌'} autoComplete="off" disabled={busy} />
            {mode === 'panel' && <Button type="button" variant="secondary" onClick={fetchLocalToken} disabled={busy}>{busy ? '获取中…' : '一键获取令牌'}</Button>}
          </div>
          {mode === 'panel' && <span className="field-hint">仅在本机直接打开时可获取；通过域名或反向代理访问请手动输入。</span>}
        </Field>}
        {notice && <p className="muted" role="status">{notice}</p>}
        {error && <p id="auth-error" className="field-error" role="alert">{error}</p>}
        <Button type="submit" loading={busy} disabled={busy}>{mode === 'register' ? '注册并进入' : '进入面板'} <ArrowRight size={17} aria-hidden="true" /></Button>
      </form>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
        {mode !== 'token' && mode !== 'panel' && <button type="button" className="button button-ghost" onClick={() => { setMode('token'); setError(''); setNotice(''); }}>用邮箱 + 令牌登录</button>}
        {mode === 'token' && <button type="button" className="button button-ghost" onClick={() => { setMode('login'); setError(''); setNotice(''); }}>改用密码登录</button>}
        {mode !== 'panel' && <button type="button" className="button button-ghost" onClick={() => { setMode('panel'); setError(''); setNotice(''); }}>用面板令牌进入</button>}
        {mode === 'panel' && <button type="button" className="button button-ghost" onClick={() => { setMode('login'); setError(''); setNotice(''); }}>返回账号登录</button>}
      </div>
    </section>
    <footer className="app-footer auth-footer"><Signature /></footer>
  </div>}</>;
}