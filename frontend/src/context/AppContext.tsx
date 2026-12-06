import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { safeUrl } from '../lib/utils';
import {
  initialTheme, loadCustomThemes, saveCustomThemes, themeStorageKey,
  type CustomTheme, type Theme, type ThemeBase,
} from '../lib/customThemes';
import {
  deleteLocalFont, getLocalFontBlob, listLocalFonts, readFontChoice,
  saveFontChoice, saveLocalFont,
  type FontChoice, type LocalFontMeta,
} from '../lib/localFonts';

type AppState = {
  watches: any[]; watch: any; watchId: string; setWatchId: (id: any) => void;
  account: any; panelUser: any; refreshPanelUser: () => Promise<void>;
  plugins: any[]; pluginsEnabled: boolean; loading: boolean; watchError: string; tokenInvalid: boolean;
  font: any; localFonts: LocalFontMeta[]; fontChoice: FontChoice | null;
  selectFont: (choice: FontChoice) => void;
  importLocalFont: (file: File) => Promise<LocalFontMeta>;
  removeLocalFont: (id: string) => Promise<void>;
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
  const [panelUser, setPanelUser] = useState<any>(null);
  const [plugins, setPlugins] = useState<any[]>([]);
  const [pluginsEnabled, setPluginsEnabled] = useState(true);
  const [font, setFont] = useState<any>(null);
  const [localFonts, setLocalFonts] = useState<LocalFontMeta[]>([]);
  const [fontChoice, setFontChoiceState] = useState<FontChoice | null>(() => readFontChoice(''));
  const [loading, setLoading] = useState(true);
  const [watchError, setWatchError] = useState('');
  const [tokenInvalid, setTokenInvalid] = useState(false);
  const [customThemes, setCustomThemes] = useState<CustomTheme[]>([]);
  const [theme, updateTheme] = useState<Theme>('dark');
  const themeOwner = panelUser?.id ? String(panelUser.id) : '';
  const legacyThemes = !!panelUser && panelUser.role === 'super';
  const generation = useRef(0);
  const mounted = useRef(true);
  const expiredSession = useRef(false);
  const accountRef = useRef(account);
  accountRef.current = account;
  const fontOwner = themeOwner;
  const fontChoiceRef = useRef<FontChoice | null>(fontChoice);
  fontChoiceRef.current = fontChoice;
  const fontUrlRef = useRef('');
  const fontApplyToken = useRef(0);

  const refreshLocalFonts = useCallback(async () => {
    try { setLocalFonts(await listLocalFonts()); }
    catch { setLocalFonts([]); }
  }, []);

  const selectFont = useCallback((choice: FontChoice) => {
    setFontChoiceState(choice);
    saveFontChoice(fontOwner, choice);
  }, [fontOwner]);

  const importLocalFont = useCallback(async (file: File) => {
    const meta = await saveLocalFont(file);
    await refreshLocalFonts();
    return meta;
  }, [refreshLocalFonts]);

  const removeLocalFont = useCallback(async (id: string) => {
    await deleteLocalFont(id);
    await refreshLocalFonts();
    if (fontChoiceRef.current?.type === 'local' && fontChoiceRef.current.id === id) selectFont({ type: 'system' });
  }, [refreshLocalFonts, selectFont]);

  const applyFontChoice = useCallback(async (choice: FontChoice | null, serverFont: any) => {
    const token = ++fontApplyToken.current;
    if (fontUrlRef.current) {
      URL.revokeObjectURL(fontUrlRef.current);
      fontUrlRef.current = '';
    }
    if (choice?.type === 'local') {
      try {
        const blob = await getLocalFontBlob(choice.id);
        if (token !== fontApplyToken.current) return;
        if (blob) {
          const url = URL.createObjectURL(blob);
          fontUrlRef.current = url;
          applyFont({ url });
          return;
        }
      } catch {}
      if (token !== fontApplyToken.current) return;
    }
    applyFont(choice?.type === 'system' ? null : serverFont || null);
  }, []);

  useEffect(() => { void refreshLocalFonts(); }, [refreshLocalFonts]);
  useEffect(() => {
    const saved = readFontChoice(fontOwner);
    setFontChoiceState(saved);
    fontChoiceRef.current = saved;
  }, [fontOwner]);
  useEffect(() => { void applyFontChoice(fontChoice, font); }, [fontChoice, font, applyFontChoice]);
  useEffect(() => () => {
    if (fontUrlRef.current) URL.revokeObjectURL(fontUrlRef.current);
  }, []);

  const setWatchId = useCallback((id: any) => { const value = String(id || ''); updateWatchId(value); save('jz_watch', value); }, []);
  const refreshPanelUser = useCallback(async () => {
    try {
      const result = await api('/api/user/me', { silent401: true, timeoutMs: 8000 });
      setPanelUser(result?.user || null);
    } catch {}
  }, []);
  useEffect(() => { void refreshPanelUser(); }, [refreshPanelUser]);
  useEffect(() => {
    if (!themeOwner) {
      setCustomThemes([]);
      updateTheme('dark');
      return;
    }
    const local = loadCustomThemes(themeOwner, legacyThemes);
    setCustomThemes(local);
    updateTheme(initialTheme(local, themeOwner, legacyThemes));
    let cancelled = false;
    (async () => {
      try {
        const result = await api('/api/user/themes', { silent401: true, timeoutMs: 8000 });
        if (cancelled) return;
        const remote = Array.isArray(result?.themes) ? result.themes : [];
        if (!remote.length && local.length) {
          await api('/api/user/themes/sync', { method: 'POST', body: { themes: local }, silent401: true, timeoutMs: 12000 }).catch(() => {});
          return;
        }
        const merged = new Map(local.map((item) => [item.id, item]));
        remote.forEach((item: CustomTheme) => {
          const old = merged.get(item.id);
          if (!old || Number((item as any).updatedAt || item.createdAt || 0) >= Number(old.createdAt || 0)) merged.set(item.id, item);
        });
        const themes = Array.from(merged.values());
        saveCustomThemes(themes, themeOwner);
        setCustomThemes(themes);
        updateTheme((current) => current.startsWith('custom:') && !themes.some((item) => `custom:${item.id}` === current) ? 'dark' : current);
        if (themes.length !== remote.length) {
          api('/api/user/themes/sync', { method: 'POST', body: { themes }, silent401: true, timeoutMs: 12000 }).catch(() => {});
        }
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [themeOwner, legacyThemes]);
  const addCustomTheme = useCallback((next: CustomTheme) => {
    setCustomThemes((current) => {
      const list = current.some((item) => item.id === next.id)
        ? current.map((item) => item.id === next.id ? next : item)
        : [...current, next];
      if (themeOwner) saveCustomThemes(list, themeOwner);
      return list;
    });
    if (themeOwner) {
      api('/api/user/themes', { method: 'PUT', body: { theme: next }, silent401: true, timeoutMs: 12000 }).catch(() => {});
    }
  }, [themeOwner]);
  const removeCustomTheme = useCallback((id: string) => {
    setCustomThemes((current) => {
      const list = current.filter((item) => item.id !== id);
      if (themeOwner) saveCustomThemes(list, themeOwner);
      return list;
    });
    if (themeOwner) {
      api('/api/user/themes/' + encodeURIComponent(id), { method: 'DELETE', silent401: true, timeoutMs: 8000 }).catch(() => {});
    }
    updateTheme((current) => current === `custom:${id}` ? 'dark' : current);
  }, [themeOwner]);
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
      } catch {}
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
    if (results[2].status === 'fulfilled') setFont(results[2].value?.font || null);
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
    if (themeOwner) save(themeStorageKey(themeOwner), theme);
  }, [theme, customThemes, themeOwner]);
  useEffect(() => { const handler = (event: Event) => applyBackground((event as CustomEvent).detail); window.addEventListener('jz:background', handler); return () => window.removeEventListener('jz:background', handler); }, []);
  useEffect(() => { const handler = (event: Event) => { setFont((event as CustomEvent).detail || null); }; window.addEventListener('jz:font', handler); return () => window.removeEventListener('jz:font', handler); }, []);
  useEffect(() => {
    if (!watchId || !account.loggedIn) return;
    const ac = new AbortController();
    const timer = setInterval(async () => {
      if (document.hidden) return;
      try { const status = await api(`/api/watch/${encodeURIComponent(watchId)}/status`, { signal: ac.signal }); if (!ac.signal.aborted) setWatches(previous => previous.map(item => String(item.watchId) === watchId ? { ...item, ...status } : item)); } catch {}
    }, 30000);
    return () => { clearInterval(timer); ac.abort(); };
  }, [watchId, account.loggedIn]);

  return <AppContext.Provider value={{ watches, watch: watches.find(item => String(item.watchId) === watchId) || null, watchId, setWatchId, account, panelUser, refreshPanelUser, plugins, pluginsEnabled, font, localFonts, fontChoice, selectFont, importLocalFont, removeLocalFont, loading, watchError, tokenInvalid, refreshWatches, refreshAll, navigate, page: route.page, params: route.params, theme, setTheme: updateTheme, themeBase, themeName, customThemes, addCustomTheme, removeCustomTheme }}>{children}</AppContext.Provider>;
}
