import React, { useState } from 'react';
import { KeyRound } from 'lucide-react';
import { api } from '../../lib/api';
import { Badge, Button, Card } from '../ui';
import { CopyValue } from './shared';

export default function TokenPanel() {
  const [token, setToken] = useState('');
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
    } catch (failure: any) {
      setError(failure.message || '获取令牌失败');
    } finally {
      setBusy(false);
    }
  }

  return <div className="stack">
    <Card title="面板访问令牌" description="给插件、脚本或另一台设备登录 WebUI 使用。" action={<Badge tone={token ? 'success' : 'neutral'}>{token ? '已获取' : '未显示'}</Badge>}>
      <p className="muted integration-note">令牌等同于面板登录权限。只粘贴给你信任的插件或脚本，不要发到公开群聊、截图或公开仓库。</p>
      {token
        ? <CopyValue label="访问令牌" value={token} secret />
        : <div className="integration-token-empty">
          <span className="integration-token-icon" aria-hidden="true"><KeyRound size={25} /></span>
          <div><strong>还没有显示令牌</strong><p>点击下方「一键获取令牌」。本机直接打开，或使用面板访问令牌登录时可查看。</p></div>
        </div>}
      <div className="action-row integration-card-actions">
        <Button onClick={fetchToken} loading={busy} disabled={busy}><KeyRound size={18} aria-hidden="true" />{token ? '重新获取' : '一键获取令牌'}</Button>
        {token && <Button variant="ghost" onClick={() => setToken('')} disabled={busy}>隐藏</Button>}
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
    </Card>
    <Card title="怎么用" description="插件授权和手动登录都可以使用同一个令牌。">
      <ol className="integration-token-steps">
        <li>把令牌填到插件需要 <code>access_token</code> 或 <code>token</code> 的配置里。</li>
        <li>或者打开 <code>http://127.0.0.1:8787/?token=你的令牌</code> 直接登录。</li>
        <li>令牌只保存在本机配置或密码管理器里，不要提交到公开仓库。</li>
      </ol>
    </Card>
  </div>;
}
