import React, { useState } from 'react';
import { KeyRound } from 'lucide-react';
import { api } from '../../lib/api';
import { Badge, Button, Card, toast } from '../ui';
import { CopyValue, copyText } from './shared';

export default function TokenPanel() {
  const [token, setToken] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function fetchToken() {
    setBusy(true);
    setError('');
    try {
      const result: any = await api('/api/auth/token');
      const value = String(result?.token || '').trim();
      if (!value) throw new Error('服务端没有返回令牌');
      setToken(value);
      try {
        await copyText(value);
        setCopied(true);
        toast('令牌已复制，直接粘贴即可', 'success');
      } catch {
        setCopied(false);
        toast('令牌已获取，请点右侧复制按钮', 'success');
      }
    } catch (failure: any) {
      setError(failure.message || '获取令牌失败');
    } finally {
      setBusy(false);
    }
  }

  return <Card title="访问令牌" description="复制后填到插件或脚本的授权配置里。" action={<Badge tone={token ? 'success' : 'neutral'}>{token ? (copied ? '已复制' : '已获取') : '未获取'}</Badge>}>
    <p className="muted integration-note">点一下按钮，直接获取当前 WebUI 日志里的访问令牌，并自动复制到剪贴板。</p>
    {token
      ? <CopyValue label="令牌" value={token} />
      : <div className="integration-token-empty">
        <span className="integration-token-icon" aria-hidden="true"><KeyRound size={25} /></span>
        <div><strong>点一下获取日志里的令牌</strong><p>获取后自动复制，直接粘贴到插件或脚本里。</p></div>
      </div>}
    <div className="action-row integration-card-actions">
      <Button onClick={fetchToken} loading={busy} disabled={busy}><KeyRound size={18} aria-hidden="true" />{token ? '重新获取并复制' : '一键获取并复制'}</Button>
      {token && <Button variant="ghost" onClick={() => { setToken(''); setCopied(false); }} disabled={busy}>隐藏</Button>}
    </div>
    {error && <p className="field-error" role="alert">{error}</p>}
  </Card>;
}
