import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from './components';

type AccountState = { name: string; avatar: string | null };
type AccountReply = { name?: string | null; avatar?: string | null; error?: string };

/** 把用户选中的图片居中裁剪并压缩成 160×160 的 JPEG data URL。 */
function squareImage(file: File, size: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('无法读取图片文件'));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error('无法解析图片文件'));
      image.onload = () => {
        try {
          const side = Math.min(image.width, image.height);
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const context = canvas.getContext('2d');
          if (!context) throw new Error('无法处理图片文件');
          context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2,
            side, side, 0, 0, size, size);
          let quality = 0.86;
          let data = canvas.toDataURL('image/jpeg', quality);
          while (data.length > 240 * 1024 && quality > 0.4) {
            quality -= 0.15;
            data = canvas.toDataURL('image/jpeg', quality);
          }
          resolve(data);
        } catch {
          reject(new Error('无法处理图片文件'));
        }
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function Account({ onSessionChange }: { onSessionChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [account, setAccount] = useState<AccountState | null>(null);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const request = new AbortController();
    fetch('/api/account', { signal: request.signal }).then(async response => {
      if (!response.ok) return;
      const reply = (await response.json()) as AccountReply;
      setAccount(reply.name ? { name: reply.name, avatar: reply.avatar ?? null } : null);
    }).catch(() => {});
    return () => request.abort();
  }, []);

  async function submit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/account/${account === null ? mode : 'logout'}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(account === null ? { name, password } : {}),
      });
      const reply: AccountReply = await response.json();
      if (!response.ok) throw new Error(reply.error ?? '账号操作失败');
      setAccount(reply.name ? { name: reply.name, avatar: reply.avatar ?? null } : null);
      onSessionChange();
      setMode('login');
      setPassword('');
      setOpen(false);
    } catch (error) {
      setError(error instanceof Error ? error.message : '账号操作失败');
    } finally {
      setBusy(false);
    }
  }

  async function upload(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const avatar = await squareImage(file, 160);
      const response = await fetch('/api/account/avatar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ avatar }),
      });
      const reply: AccountReply = await response.json();
      if (!response.ok) throw new Error(reply.error ?? '头像上传失败');
      setAccount(previous => previous ? { ...previous, avatar: reply.avatar ?? null } : previous);
    } catch (error) {
      setError(error instanceof Error ? error.message : '头像上传失败');
    } finally {
      setBusy(false);
    }
  }

  async function removeAvatar() {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/account/avatar/remove', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      const reply: AccountReply = await response.json();
      if (!response.ok) throw new Error(reply.error ?? '头像移除失败');
      setAccount(previous => previous ? { ...previous, avatar: null } : previous);
    } catch (error) {
      setError(error instanceof Error ? error.message : '头像移除失败');
    } finally {
      setBusy(false);
    }
  }

  const close = () => {
    if (busy) return;
    setOpen(false);
    setPassword('');
    setError('');
  };

  return <>
    <button className="account-entry" aria-label="账号" title={account?.name ?? '登录或注册'} onClick={() => setOpen(true)}>
      {account?.avatar ? <img className="account-avatar" src={account.avatar} alt="" /> : <span aria-hidden="true">👤</span>}
      {account !== null && <span className="account-name">{account.name}</span>}
    </button>
    {open && <Modal title={account !== null ? '账号' : mode === 'login' ? '登录账号' : '注册账号'} onClose={close}>
      {account !== null ? <div className="account-profile">
        {account.avatar ? <img className="account-avatar-large" src={account.avatar} alt="头像" />
          : <span className="account-avatar-placeholder" aria-hidden="true">👤</span>}
        <p className="account-signed-in">{account.name}</p>
        <label className="avatar-pick">更换头像
          <input className="avatar-file" type="file" accept="image/png,image/jpeg,image/webp" disabled={busy}
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = '';
              void upload(file);
            }} />
        </label>
        {account.avatar && <button className="quiet" type="button" disabled={busy} onClick={removeAvatar}>移除头像</button>}
        <button type="button" onClick={() => void submit()} disabled={busy}>退出登录</button>
      </div> : <form className="account-form" onSubmit={submit}>
        <label>账号名称<input required autoComplete="username" value={name} onChange={event => setName(event.target.value)} /></label>
        <label>密码<input type="password" required autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
          value={password} onChange={event => setPassword(event.target.value)} /></label>
        <div className="inline-actions">
          <button className="primary" type="submit" disabled={busy}>{mode === 'login' ? '登录' : '注册'}</button>
          <button type="button" disabled={busy} onClick={() => {
            setMode(mode === 'login' ? 'register' : 'login');
            setPassword('');
            setError('');
          }}>{mode === 'login' ? '注册账号' : '返回登录'}</button>
        </div>
      </form>}
      {error && <p role="alert" className="damage">{error}</p>}
    </Modal>}
  </>;
}
