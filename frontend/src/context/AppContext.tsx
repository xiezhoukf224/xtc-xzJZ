import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { safeUrl } from '../lib/utils';
import {
  initialTheme, loadCustomThemes, saveCustomThemes,
  type CustomTheme, type Theme, type ThemeBase,
} from '../lib/customThemes';

type AppState = {
  watches: any[]; watch: any; watchId: string; setWatchId: (id: any) => void;
  account: any; plugins: any[]; pluginsEnabled: boolean; loading: boolean; watchError: string; tokenInvalid: boolean;
  refreshWatches: () => Promise<void>; refreshAll: () => Promise<void>;
  navigate: (page: string, params?: Record<string, any>) => void; page: string; params: Record<string, any>;
  theme: Theme; setTheme: (theme: Theme) => void;
  themeBase: ThemeBase; themeName: string;
  customThemes: CustomTheme[];
  addCustomTheme: (theme: CustomTheme) => void;
  removeCustomTheme: (id: string) => void;
};
const AppContext = createContext<AppState | null>(null);
export function useOptionalApp() { return useContext(AppContext); }
export function useApp() { const context = useContext(AppContext); if (!context) throw new Error('AppContext is unavailable'); return context; }

function readRoute() {
  const [rawPage, query] = location.hash.replace(/^#\/?/, '').split('?');
  if (rawPage?.startsWith('plugin:')) return { page: 'plugin', params: { id: rawPage.slice(7) } };
  return { page: /^[a-z]+$/.test(rawPage || '') ? rawPage : 'home', params: Object.fromEntries(new URLSearchParams(query || '')) };
}
function stored(key: string) { try { return localStorage.getItem(key) || ''; } catch { return ''; } }
function save(key: string, value: string) { try { localStorage.setItem(key, value); } catch {} }
function applyBackground(value: any) {
  const background = safeUrl(typeof value === 'string' ? value : value?.background, true);
  document.body.style.backgroundImage = background ? `url(${JSON.stringify(background)})` : '';
  document.body.classList.toggle('custom-background', !!background);
}

// 用户自己导入的字体：注入 @font-face，并把 --jz-font 指向它。
// 没导入时就用系统默认字体（PingFang SC / 微软雅黑 / Segoe UI），
// 项目自带的猫书字体已经从这个版本里去掉了。
const SYSTEM_FONT = '"PingFang SC","Microsoft YaHei","Segoe UI",system-ui,-apple-system,"Noto Sans SC",sans-serif';
function applyFont(value: any) {
  const url = typeof value === 'string' ? value : value?.url;
  let style = document.getElementById('jz-user-font') as HTMLStyleElement | null;
  if (!url) {
    if (style) style.remove();
    document.documentElement.style.removeProperty('--jz-font');
    document.body.classList.remove('custom-font');
    return;
  }
  if (!style) {
    style = document.createElement('style');
    style.id = 'jz-user-font';
    document.head.appendChild(style);
  }
  style.textContent = `@font-face{font-family:'JZUserFont';src:url(${JSON.stringify(url)});font-display:swap}`;
  document.documentElement.style.setProperty('--jz-font', `'JZUserFont',${SYSTEM_FONT}`);
  document.body.classList.add('custom-font');
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [route, setRoute] = useState(readRoute);
  const [watches, setWatches] = useState<any[]>([]);
  const [watchId, updateWatchId] = useState(stored('jz_watch'));
  const [account, setAccount] = useState<any>({ loggedIn: false });
  const [plugins, setPlugins] = useState<any[]>([]);
  const [pluginsEnabled, setPluginsEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [watchError, setWatchError] = useState('');
  const [tokenInvalid, setTokenInvalid] = useState(false);
  const [customThemes, setCustomThemes] = useState<CustomTheme[]>(loadCustomThemes);
  const [theme, updateTheme] = useState<Theme>(() => initialTheme(loadCustomThemes()));
  const generation = useRef(0);
  const mounted = useRef(true);
  const expiredSession = useRef(false);
  const accountRef = useRef(account);
  accountRef.current = account;

  const setWatchId = useCallback((id: any) => { const value = String(id || ''); updateWatchId(value); save('jz_watch', value); }, []);
  const addCustomTheme = useCallback((next: CustomTheme) => {
    setCustomThemes((current) => {
      const list = current.some((item) => item.id === next.id)
        ? current.map((item) => item.id === next.id ? next : item)
        : [...current, next];
      saveCustomThemes(list);
      return list;
    });
  }, []);
  const removeCustomTheme = useCallback((id: string) => {
    setCustomThemes((current) => {
      const list = current.filter((item) => item.id !== id);
      saveCustomThemes(list);
      return list;
    });
    updateTheme((current) => current === `custom:${id}` ? 'dark' : current);
  }, []);
  const activeCustomTheme = theme.startsWith('custom:')
    ? customThemes.find((item) => `custom:${item.id}` === theme)
    : undefined;
  const themeBase: ThemeBase = activeCustomTheme?.base || (theme === 'light' ? 'light' : 'dark');
  const themeName = activeCustomTheme?.name || (themeBase === 'light' ? '浅色' : '深色');
  const refreshWatches = useCallback(async () => {
    const current = ++generation.current;
    try {
      const acc = await api('/api/account?check=1', { timeoutMs: 12000 });
      if (!mounted.current || current !== generation.current) return;
      setAccount(acc); setTokenInvalid(!!acc?.sessionExpired); expiredSession.current = !!acc?.sessionExpired;
      if (acc?.sessionExpired) { setWatches([]); setWatchId(''); setWatchError(''); return; }
      if (!acc?.loggedIn) { setWatches([]); setWatchId(''); setWatchError(''); return; }
      try {
        const result = await api('/api/watches?refresh=1', { timeoutMs: 12000 });
        if (!mounted.current || current !== generation.current) return;
        const list = result?.watches || [];
        setWatches(list); setWatchError('');
        updateWatchId(previous => { const next = list.some((item: any) => String(item.watchId) === previous) ? previous : String(list[0]?.watchId || ''); save('jz_watch', next); return next; });
      } catch (error: any) {
        if (!mounted.current || current !== generation.current) return;
        // Session rejection is handled by the structured expiry event above.
        // Other platform errors must retain the current account and devices.
        setWatchError(error.message);
      }
    } catch (error: any) { if (mounted.current && current === generation.current) setWatchError(error.message); }
    finally { if (mounted.current && current === generation.current) setLoading(false); }
  }, [setWatchId]);

  useEffect(() => {
    const expired = () => {
      if (!expiredSession.current) generation.current++;
      expiredSession.current = true;
      setTokenInvalid(true); setWatches([]); setWatchId(''); setWatchError(''); setLoading(false);
    };
    window.addEventListener('jz:parent-session-expired', expired);
    return () => window.removeEventListener('jz:parent-session-expired', expired);
  }, [setWatchId]);

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    const check = async () => {
      if (pending || document.hidden || controller.signal.aborted) return;
      pending = true;
      try {
        const next = await api('/api/account?check=1', { signal: controller.signal, timeoutMs: 12000 });
        if (controller.signal.aborted || next?.sessionExpired) return;
        const previous = accountRef.current;
        if (!!next?.loggedIn !== !!previous?.loggedIn || next?.userName !== previous?.userName || (expiredSession.current && next?.loggedIn)) {
          await refreshWatches();
          if (!controller.signal.aborted) window.dispatchEvent(new CustomEvent('jz:refresh'));
        }
      } catch { /* Network failures do not establish that an account has expired. */ }
      finally { pending = false; }
    };
    const timer = window.setInterval(check, 30000);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => { controller.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', check); window.removeEventListener('focus', check); };
  }, [refreshWatches]);

  const refreshSupportingData = useCallback(async () => {
    const results = await Promise.allSettled([api('/api/plugins'), api('/api/ui/background'), api('/api/ui/font')]);
    if (!mounted.current) return;
    if (results[0].status === 'fulfilled') {
      setPlugins(results[0].value?.list || []);
      setPluginsEnabled(results[0].value?.enabled !== false);
    }
    if (results[1].status === 'fulfilled') applyBackground(results[1].value?.background);
    if (results[2].status === 'fulfilled') applyFont(results[2].value?.font);
  }, []);
  const refreshAll = useCallback(async () => {
    await Promise.allSettled([refreshWatches(), refreshSupportingData()]);
    if (mounted.current) window.dispatchEvent(new CustomEvent('jz:refresh'));
  }, [refreshWatches, refreshSupportingData]);

  useEffect(() => {
    mounted.current = true;
    void refreshWatches(); void refreshSupportingData();
    return () => { mounted.current = false; generation.current++; };
  }, [refreshWatches, refreshSupportingData]);
  useEffect(() => {
    const changed = () => { setRoute(readRoute()); window.scrollTo({ top: 0 }); };
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);
  const navigate = useCallback((page: string, params: Record<string, any> = {}) => {
    if (page.startsWith('plugin:')) { params = { ...params, id: page.slice(7) }; page = 'plugin'; }
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value != null).map(([key, value]) => [key, String(value)])).toString();
    const next = `#/${page}${query ? `?${query}` : ''}`;
    if (location.hash === next) setRoute({ page, params }); else location.hash = next;
    window.scrollTo({ top: 0 });
  }, []);
  useEffect(() => {
    const custom = theme.startsWith('custom:')
      ? customThemes.find((item) => `custom:${item.id}` === theme)
      : undefined;
    if (theme.startsWith('custom:') && !custom) {
      updateTheme('dark');
      return;
    }
    const base: ThemeBase = custom?.base || (theme === 'light' ? 'light' : 'dark');
    document.documentElement.dataset.theme = base;
    if (custom) {
      document.documentElement.setAttribute('data-custom-theme', custom.id);
      let style = document.getElementById('jz-custom-theme') as HTMLStyleElement | null;
      if (!style) {
        style = document.createElement('style');
        style.id = 'jz-custom-theme';
      }
      // 首屏脚本可能已经把样式插在 <head> 前面；应用样式表在后面时会覆盖它。
      // 每次应用都把它移到末尾，保证自定义主题始终最后生效。
      document.head.appendChild(style);
      style.textContent = custom.css;
    } else {
      document.documentElement.removeAttribute('data-custom-theme');
      document.getElementById('jz-custom-theme')?.remove();
    }
    document.querySelector('meta[name="theme-color"]')?.setAttribute(
      'content',
      custom?.themeColor || (base === 'dark' ? '#050507' : '#f4f4f6'),
    );
    window.dispatchEvent(new CustomEvent('jz:theme', { detail: base }));
    save('jz_theme', theme);
  }, [theme, customThemes]);
  useEffect(() => { const handler = (event: Event) => applyBackground((event as CustomEvent).detail); window.addEventListener('jz:background', handler); return () => window.removeEventListener('jz:background', handler); }, []);
  useEffect(() => { const handler = (event: Event) => applyFont((event as CustomEvent).detail); window.addEventListener('jz:font', handler); return () => window.removeEventListener('jz:font', handler); }, []);
  useEffect(() => {
    if (!watchId || !account.loggedIn) return;
    const ac = new AbortController();
    const timer = setInterval(async () => {
      if (document.hidden) return;
      try { const status = await api(`/api/watch/${encodeURIComponent(watchId)}/status`, { signal: ac.signal }); if (!ac.signal.aborted) setWatches(previous => previous.map(item => String(item.watchId) === watchId ? { ...item, ...status } : item)); } catch {}
    }, 30000);
    return () => { clearInterval(timer); ac.abort(); };
  }, [watchId, account.loggedIn]);

  return <AppContext.Provider value={{ watches, watch: watches.find(item => String(item.watchId) === watchId) || null, watchId, setWatchId, account, plugins, pluginsEnabled, loading, watchError, tokenInvalid, refreshWatches, refreshAll, navigate, page: route.page, params: route.params, theme, setTheme: updateTheme, themeBase, themeName, customThemes, addCustomTheme, removeCustomTheme }}>{children}</AppContext.Provider>;
}
