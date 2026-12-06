import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, Copy, KeyRound, ShieldCheck } from 'lucide-react';
import { api, post } from '../lib/api';
import { Button, Input, Modal, toast } from './ui';
import './admin-welcome.css';

const SHOWN_KEY = 'jz_admin_welcome_shown';

type AdminInfo = {
  email?: string;
  nickname?: string;
  role?: string;
  path: string;
  password: string;
  hasCustomPassword?: boolean;
  canManageSettings?: boolean;
};

export default function AdminWelcome() {
  const [info, setInfo] = useState<AdminInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [busy, setBusy] = useState('');
  const [copied, setCopied] = useState('');
  const [resetAsk, setResetAsk] = useState(false);
  const infoRef = useRef<AdminInfo | null>(null);
  infoRef.current = info;

  const load = useCallback(async () => {
    try {
      const data: any = await api('/api/admin/welcome', { timeoutMs: 8000 });
      if (data?.path) {
        setInfo(data);
        return data as AdminInfo;
      }
    } catch {
    }
    return null;
  }, []);

  useEffect(() => {
    let alive = true;
    void load().then(data => {
      if (!alive || !data) return;
      let shown = false;
      try { shown = sessionStorage.getItem(SHOWN_KEY) === '1'; } catch {}
      if (!shown) {
        setOpen(true);
        try { sessionStorage.setItem(SHOWN_KEY, '1'); } catch {}
      }
    });
    const reopen = async () => {
      const data = infoRef.current || await load();
      if (!data) return;
      setOpen(true);
      try { sessionStorage.setItem(SHOWN_KEY, '1'); } catch {}
    };
    window.addEventListener('jz:admin-entry', reopen);
    return () => { alive = false; window.removeEventListener('jz:admin-entry', reopen); };
  }, [load]);

  async function copy(value: string, key: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      toast(key === 'pwd' ? '后台密码已复制' : '后台入口已复制');
      setTimeout(() => setCopied(''), 1600);
    } catch {
      toast('复制失败，请手动选择文本复制', 'danger');
    }
  }

  async function enter() {
    if (!info) return;
    window.open(info.path, '_blank', 'noopener,noreferrer');
    setOpen(false);
  }

  async function reveal(event: React.FormEvent) {
    event.preventDefault();
    if (!current.trim()) { toast('请输入当前后台密码'); return; }
    setBusy('reveal');
    try {
      const result: any = await post('/api/admin/reveal', { password: current });
      setInfo(previous => previous ? { ...previous, password: result.password, hasCustomPassword: true } : previous);
      setCurrent('');
      toast('已验证，后台密码已记住');
    } catch (error: any) {
      toast(error?.message || '验证失败', 'danger');
    } finally {
      setBusy('');
    }
  }

  async function reset() {
    setBusy('reset');
    try {
      const result: any = await post('/api/admin/reset-password');
      setInfo(previous => previous ? { ...previous, password: result.password, hasCustomPassword: true } : previous);
      setResetAsk(false);
      toast('已生成新的后台密码');
    } catch (error: any) {
      toast(error?.message || '重置失败', 'danger');
    } finally {
      setBusy('');
    }
  }

  if (!info) return null;
  const fullPath = location.origin + info.path;

  return <Modal
    open={open}
    onClose={() => setOpen(false)}
    size="sm"
    className="admin-welcome-modal"
    title={<span className="admin-welcome-title"><ShieldCheck size={22} aria-hidden="true" />Welcome Admin<span className="admin-welcome-sub">欢迎回来</span></span>}
    description={info.email ? `已识别${info.role === 'super' ? '超级管理员' : '管理员'}账号 ${info.email}` : '已识别管理员身份'}
    footer={<><Button variant="ghost" onClick={() => setOpen(false)}>稍后</Button><Button onClick={enter}>打开后台<ArrowRight size={18} aria-hidden="true" /></Button></>}
  >
    <div className="admin-welcome">
      <div className="admin-welcome-row">
        <div><span>后台入口</span><code>{fullPath}</code></div>
        <Button variant="ghost" size="icon" aria-label="复制后台入口" title="复制后台入口" onClick={() => copy(fullPath, 'path')}>{copied === 'path' ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}</Button>
      </div>
      <div className="admin-welcome-tip-block">
        <ShieldCheck size={18} aria-hidden="true" />
        <p>后台现在需要两步：先登录你当前的管理员账号，再输入全局后台密码。打开后如果还没登录，会先显示账号登录。</p>
      </div>
      {info.canManageSettings && <div className="admin-welcome-row">
        <div><span>后台密码（仅超管可见）</span><code>{info.password || '未保存明文，验证后显示'}</code></div>
        {info.password && <Button variant="ghost" size="icon" aria-label="复制后台密码" title="复制后台密码" onClick={() => copy(info.password, 'pwd')}>{copied === 'pwd' ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}</Button>}
      </div>}
      {info.canManageSettings && !info.password && <form className="admin-welcome-reveal" onSubmit={reveal}>
        <p>当前后台密码是之前自定义的，系统只保存了哈希、无法直接回显。输入一次当前密码，验证后会记住并长期显示。</p>
        <div className="admin-welcome-input">
          <Input type="password" value={current} onChange={event => setCurrent(event.target.value)} placeholder="当前后台密码" autoComplete="current-password" disabled={busy === 'reveal'} />
          <Button type="submit" loading={busy === 'reveal'}>验证并显示</Button>
        </div>
        <div className="admin-welcome-reset">
          {!resetAsk ? <Button type="button" variant="ghost" onClick={() => setResetAsk(true)}><KeyRound size={17} aria-hidden="true" />忘记密码？生成新的</Button>
            : <div className="admin-welcome-reset-ask"><span>会立即替换旧密码，确定？</span><Button type="button" variant="danger" size="sm" loading={busy === 'reset'} onClick={reset}>确认重置</Button><Button type="button" variant="ghost" size="sm" onClick={() => setResetAsk(false)}>取消</Button></div>}
        </div>
      </form>}
      {!info.canManageSettings && <p className="admin-welcome-tip">管理员不能查看或修改后台密码；需要重置时联系超级管理员。</p>}
    </div>
  </Modal>;
}
