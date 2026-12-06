import React, { useEffect, useRef, useState } from 'react';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api, post } from '../lib/api';
import { Badge, Button, Card, Field, Input, Modal, toast } from './ui';
import AvatarEditor from './AvatarEditor';
import '../pages/account-md3.css';

export default function PanelAccountCard() {
  const { panelUser, refreshPanelUser } = useApp();
  const [me, setMe] = useState<any>(panelUser || null);
  const [nickname, setNickname] = useState(panelUser?.nickname || '');
  const [profileBusy, setProfileBusy] = useState('');
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [myToken, setMyToken] = useState('');
  const [meBusy, setMeBusy] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const avatarInput = useRef<HTMLInputElement>(null);

  useEffect(() => { setMe(panelUser || null); if (panelUser?.nickname) setNickname(panelUser.nickname); }, [panelUser]);
  useEffect(() => { if (!panelUser) void refreshPanelUser(); }, [panelUser, refreshPanelUser]);
  useEffect(() => { if (me?.nickname) setNickname(me.nickname); }, [me?.nickname]);

  function applyUser(user: any) {
    setMe(user);
    if (user?.nickname) setNickname(user.nickname);
    void refreshPanelUser();
  }

  async function saveNickname(event: React.FormEvent) {
    event.preventDefault();
    setProfileBusy('nickname');
    try {
      const result: any = await post('/api/user/profile', { nickname });
      applyUser(result.user);
      toast('昵称已保存，顶部和商店里的作者名会同步');
    } catch (error: any) { toast(error.message, 'danger'); }
    finally { setProfileBusy(''); }
  }

  function pickAvatar(file: File | null) {
    if (!file) return;
    setAvatarFile(file);
    if (avatarInput.current) avatarInput.current.value = '';
  }

  async function saveAvatar(blob: Blob) {
    setProfileBusy('avatar');
    try {
      const result: any = await api('/api/user/avatar', { method: 'POST', body: blob });
      applyUser(result.user);
      setAvatarFile(null);
      toast('头像已更新');
    } finally {
      setProfileBusy('');
    }
  }

  async function removeAvatar() {
    setProfileBusy('avatar');
    try {
      const result: any = await api('/api/user/avatar', { method: 'DELETE' });
      applyUser(result.user);
      toast('已恢复默认字母头像');
    } catch (error: any) { toast(error.message, 'danger'); }
    finally { setProfileBusy(''); }
  }

  async function saveMyToken(event: React.FormEvent) {
    event.preventDefault();
    setMeBusy(true);
    try {
      const result: any = await post('/api/user/token', { token: myToken.trim() });
      applyUser(result.user);
      setMyToken('');
      toast(result.user?.hasSecret ? '令牌已保存' : '令牌已清除');
    } catch (error: any) { toast(error.message, 'danger'); }
    finally { setMeBusy(false); }
  }

  function signOutUser() {
    void (async () => {
      try { await post('/api/user/logout'); } catch {}
      location.reload();
    })();
  }

  function openPasswordDialog() {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError('');
    setPasswordOpen(true);
  }

  async function savePassword(event: React.FormEvent) {
    event.preventDefault();
    setPasswordError('');
    if (!currentPassword) { setPasswordError('请输入当前密码'); return; }
    if (newPassword.length < 6) { setPasswordError('新密码至少 6 位'); return; }
    if (newPassword !== confirmPassword) { setPasswordError('两次输入的新密码不一致'); return; }
    setPasswordBusy(true);
    try {
      await post('/api/user/password', { currentPassword, password: newPassword });
      setPasswordOpen(false);
      toast('登录密码已修改');
    } catch (error: any) {
      setPasswordError(error?.message || '修改失败');
    } finally {
      setPasswordBusy(false);
    }
  }

  if (!me) return null;

  return <>
    <Card className="panel-account-card" title="个人资料" description="头像、昵称、邮箱与登录安全。昵称和头像会作为商店作者信息公开，邮箱只有你自己和审核员能看到。">
      <dl className="account-identifiers">
        <div><dt>邮箱</dt><dd>{me.email}{(me.role === 'admin' || me.role === 'super') && <Badge tone={me.role === 'super' ? 'warning' : 'info'}>{me.role === 'super' ? '超管' : '管理员'}</Badge>}</dd></div>
        <div><dt>QQ</dt><dd>{me.qq || '—'}</dd></div>
      </dl>
      <div className="account-store-profile">
        <div className="account-store-avatar">
          {me.avatarUrl ? <img src={me.avatarUrl} alt="我的头像" /> : <span>{(me.nickname || me.email || '?').trim().slice(0, 1).toUpperCase()}</span>}
        </div>
        <div className="account-store-profile-copy">
          <strong>{me.nickname || '未设置昵称'}</strong>
          <p>作者昵称会显示在商店卡片上；管理员 / 超管 / 官方徽章由系统自动显示。</p>
          <div className="action-row">
            <input ref={avatarInput} type="file" accept="image/png,image/jpeg" hidden onChange={(event) => pickAvatar(event.target.files?.[0] || null)} />
            <Button type="button" variant="secondary" size="sm" loading={profileBusy === 'avatar'} onClick={() => avatarInput.current?.click()}>上传/调整头像</Button>
            {me.avatarUrl && <Button type="button" variant="ghost" size="sm" disabled={profileBusy === 'avatar'} onClick={removeAvatar}>恢复默认</Button>}
          </div>
        </div>
      </div>
      <form className="account-store-nickname" onSubmit={saveNickname}>
        <Field label="昵称" hint="2–20 字，唯一；不能包含“管理员 / 超管 / 官方 / 系统”等冒充词。">
          <Input value={nickname} onChange={(event) => setNickname(event.target.value)} maxLength={20} disabled={profileBusy === 'nickname'} placeholder="给自己起一个昵称" />
        </Field>
        <Button type="submit" loading={profileBusy === 'nickname'} disabled={!nickname.trim() || nickname === me.nickname}>保存昵称</Button>
      </form>
      <form className="stack" style={{ marginTop: 12 }} onSubmit={saveMyToken}>
        <Field label="我的登录令牌"><Input type="password" value={myToken} onChange={event => setMyToken(event.target.value)} placeholder={me.hasSecret ? '已设置；输入新令牌可替换，留空保存则清除' : '至少 8 位，可留空'} disabled={meBusy} autoComplete="off" /></Field>
        <div className="action-row"><Button type="submit" disabled={meBusy} loading={meBusy}>保存令牌</Button><Button type="button" variant="ghost" disabled={meBusy} onClick={openPasswordDialog}><KeyRound size={17} aria-hidden="true" />修改密码</Button><Button type="button" variant="ghost" disabled={meBusy} onClick={signOutUser}>退出面板账号</Button></div>
      </form>
      {me.owner && <div className="panel-account-admin">
        <div><strong>管理员后台</strong><p className="muted">先登录当前管理员账号，再输入全局后台密码进入 /admin。只有超管能修改密码和路径。</p></div>
        <Button variant="secondary" onClick={() => window.dispatchEvent(new CustomEvent('jz:admin-entry'))}><ShieldCheck size={18} aria-hidden="true" />后台入口</Button>
      </div>}
    </Card>

    <AvatarEditor
      open={!!avatarFile}
      file={avatarFile}
      busy={profileBusy === 'avatar'}
      onClose={() => { if (profileBusy !== 'avatar') setAvatarFile(null); }}
      onSave={saveAvatar}
    />

    <Modal open={passwordOpen} onClose={() => { if (!passwordBusy) setPasswordOpen(false); }} closeable={!passwordBusy} size="sm" title="修改登录密码" description="修改后当前登录会保留，其他设备上的登录会失效。"
      footer={<><Button variant="ghost" onClick={() => setPasswordOpen(false)} disabled={passwordBusy}>取消</Button><Button type="submit" form="panel-account-password-form" loading={passwordBusy} disabled={passwordBusy}>保存新密码</Button></>}>
      <form id="panel-account-password-form" className="stack" onSubmit={savePassword}>
        <Field label="当前密码"><Input type="password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} autoComplete="current-password" placeholder="输入当前登录密码" required disabled={passwordBusy} /></Field>
        <Field label="新密码（至少 6 位）"><Input type="password" value={newPassword} onChange={event => setNewPassword(event.target.value)} autoComplete="new-password" placeholder="至少 6 位" required disabled={passwordBusy} /></Field>
        <Field label="确认新密码"><Input type="password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} autoComplete="new-password" placeholder="再输入一次新密码" required disabled={passwordBusy} /></Field>
        {passwordError && <p className="field-error" role="alert">{passwordError}</p>}
      </form>
    </Modal>
  </>;
}
