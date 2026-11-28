import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const bodyLimit = 16 * 1024;
const avatarBodyLimit = 480 * 1024;
const avatarMaxBytes = 320 * 1024;
const expiresAfter = 24 * 60 * 60;
const cookieName = 'covenant_session';
const dataFolderName = '旧界新约账号';
const avatarTypes: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

type Account = { name: string; salt: string; hash: string; avatar?: string };
type Session = { name: string; expires: number };
type AccountReply = { name: string; avatar: string | null };

class AccountError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** 账号数据默认放在桌面的“旧界新约账号”文件夹，与游戏目录分离，更新版本不会丢账号。 */
export function defaultAccountsFolder(): string {
  return process.env.COVENANT_DATA_DIR || join(homedir(), 'Desktop', dataFolderName);
}

/** 解析账号文件位置：COVENANT_ACCOUNTS_FILE > COVENANT_DATA_DIR/accounts.json > 桌面数据文件夹。 */
export function defaultAccountsFile(legacyFiles: string[] = []): string {
  if (process.env.COVENANT_ACCOUNTS_FILE) return process.env.COVENANT_ACCOUNTS_FILE;
  const folder = defaultAccountsFolder();
  const filename = join(folder, 'accounts.json');
  try {
    mkdirSync(folder, { recursive: true });
    if (!existsSync(filename)) {
      const legacy = legacyFiles.find(file => existsSync(file));
      if (legacy) {
        writeFileSync(filename, readFileSync(legacy));
        console.log(`账号文件已从 ${legacy} 迁移到 ${filename}`);
      }
    }
  } catch (error) {
    console.error('无法准备账号目录', error instanceof Error ? error.message : error);
  }
  return filename;
}

async function credentials(request: IncomingMessage): Promise<{ name: string; password: string }> {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new AccountError(415, '账号请求格式无效');
  }
  if (Number(request.headers['content-length']) > bodyLimit) {
    request.resume();
    throw new AccountError(413, '账号请求过大');
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > bodyLimit) {
      request.resume();
      throw new AccountError(413, '账号请求过大');
    }
    chunks.push(chunk);
  }
  let data: { name?: unknown; password?: unknown } | null;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AccountError(400, '账号请求格式无效');
  }
  if (typeof data?.name !== 'string' || !data.name || typeof data.password !== 'string' || !data.password) {
    throw new AccountError(400, '请输入账号名称和密码');
  }
  return { name: data.name, password: data.password };
}

function respond(response: ServerResponse, status: number, payload: object): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}

function removeFile(file: string): void {
  try {
    unlinkSync(file);
  } catch {
  }
}

export function accountRoutes(filename: string) {
  const sessions = new Map<string, Session>();
  const lockFile = `${filename}.lock`;
  const avatarsFolder = join(dirname(filename), 'avatars');
  const avatarIndex = new Map<string, string | null>();

  function avatarFile(name: string, type: string): string {
    return join(avatarsFolder, `${createHash('sha256').update(name).digest('hex')}.${type}`);
  }

  function avatarUrl(account: Account): string | null {
    const type = account.avatar;
    if (!type || !avatarTypes[type]) return null;
    try {
      return `/api/account/avatar/${encodeURIComponent(account.name)}?v=${Math.round(statSync(avatarFile(account.name, type)).mtimeMs)}`;
    } catch {
      return null;
    }
  }

  function refreshAvatars(accounts: Account[]): void {
    avatarIndex.clear();
    for (const account of accounts) avatarIndex.set(account.name, avatarUrl(account));
  }

  try {
    refreshAvatars(JSON.parse(readFileSync(filename, 'utf8')) as Account[]);
  } catch {
    refreshAvatars([]);
  }

  /** 对局视图使用的同步查询：账号名 → 头像 URL。 */
  function avatarFor(name: string | null): string | null {
    return name === null ? null : avatarIndex.get(name) ?? null;
  }

  async function acquireLock() {
    const deadline = Date.now() + 2000;
    while (true) {
      try {
        return await open(lockFile, 'wx', 0o600);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (Date.now() >= deadline) throw new AccountError(503, '账号文件正在写入，请稍后重试');
        await delay(30);
      }
    }
  }

  async function readAccounts(): Promise<Account[]> {
    const file = await readFile(filename, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '[]';
      throw error;
    });
    const accounts = JSON.parse(file) as Account[];
    if (!Array.isArray(accounts) || accounts.some(account =>
      typeof account?.name !== 'string' || typeof account.salt !== 'string' || !/^[0-9a-f]{64}$/.test(account.hash) ||
      (account.avatar !== undefined && (typeof account.avatar !== 'string' || !avatarTypes[account.avatar])))) {
      throw new Error('账号文件格式无效');
    }
    refreshAvatars(accounts);
    return accounts;
  }

  async function register(name: string, password: string): Promise<void> {
    const salt = randomBytes(16).toString('hex');
    const hash = (await derive(password, salt, 32) as Buffer).toString('hex');
    const lock = await acquireLock();
    const temporary = `${filename}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      const accounts = await readAccounts();
      if (accounts.some(account => account.name === name)) throw new AccountError(409, '这个账号名称已注册');
      accounts.push({ name, salt, hash });
      await writeFile(temporary, JSON.stringify(accounts, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      await rename(temporary, filename);
    } finally {
      await unlink(temporary).catch(() => {});
      try { await lock.close(); } finally { await unlink(lockFile); }
    }
  }

  function sessionToken(request: IncomingMessage): string {
    return request.headers.cookie?.split(';').map(part => part.trim())
      .find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) ?? '';
  }

  function nameForRequest(request: IncomingMessage): string | null {
    const token = sessionToken(request);
    const session = sessions.get(token);
    if (!session) return null;
    if (session.expires > Date.now()) return session.name;
    sessions.delete(token);
    return null;
  }

  function cookie(request: IncomingMessage, response: ServerResponse, value: string, age: number): void {
    const secure = request.headers.origin?.startsWith('https://') ||
      request.headers['x-forwarded-proto']?.toString().split(',')[0].trim() === 'https';
    response.setHeader('Set-Cookie', ['/api/account', '/ws'].map(path =>
      `${cookieName}=${value}; Path=${path}; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`));
  }

  async function readJsonBody(request: IncomingMessage, limit: number): Promise<unknown> {
    if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
      throw new AccountError(415, '账号请求格式无效');
    }
    if (Number(request.headers['content-length']) > limit) {
      request.resume();
      throw new AccountError(413, '头像图片过大');
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      bytes += chunk.length;
      if (bytes > limit) {
        request.resume();
        throw new AccountError(413, '头像图片过大');
      }
      chunks.push(chunk);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new AccountError(400, '账号请求格式无效');
    }
  }

  /** 写入或删除头像；accounts.json 与头像文件都只落在账号数据文件夹内。 */
  async function saveAvatar(name: string, type: string | null, bytes: Buffer | null): Promise<string | null> {
    const lock = await acquireLock();
    const temporary = `${filename}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      const accounts = await readAccounts();
      const account = accounts.find(entry => entry.name === name);
      if (!account) throw new AccountError(401, '请先登录账号');
      if (type && bytes) {
        mkdirSync(avatarsFolder, { recursive: true });
        writeFileSync(avatarFile(name, type), bytes);
        if (account.avatar && account.avatar !== type) removeFile(avatarFile(name, account.avatar));
        account.avatar = type;
      } else {
        if (account.avatar) removeFile(avatarFile(name, account.avatar));
        delete account.avatar;
      }
      await writeFile(temporary, JSON.stringify(accounts, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      await rename(temporary, filename);
      refreshAvatars(accounts);
    } finally {
      await unlink(temporary).catch(() => {});
      try { await lock.close(); } finally { await unlink(lockFile); }
    }
    return avatarFor(name);
  }

  async function handleAvatar(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    if (request.method === 'GET' && path.startsWith('/api/account/avatar/')) {
      let name: string;
      try {
        name = decodeURIComponent(path.slice('/api/account/avatar/'.length));
      } catch {
        throw new AccountError(400, '头像地址无效');
      }
      const account = (await readAccounts()).find(entry => entry.name === name);
      const type = account?.avatar;
      if (!account || !type || !avatarTypes[type]) throw new AccountError(404, '头像不存在');
      let bytes: Buffer;
      try {
        bytes = await readFile(avatarFile(name, type));
      } catch {
        throw new AccountError(404, '头像不存在');
      }
      response.writeHead(200, {
        'Content-Type': avatarTypes[type],
        'Content-Length': bytes.length,
        'Cache-Control': 'public, max-age=604800',
      });
      response.end(bytes);
      return;
    }
    if (request.method !== 'POST') throw new AccountError(405, '账号请求方法无效');
    if (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin') {
      throw new AccountError(403, '请从游戏页面操作账号');
    }
    const name = nameForRequest(request);
    if (name === null) throw new AccountError(401, '请先登录账号');
    if (path === '/api/account/avatar') {
      const payload = await readJsonBody(request, avatarBodyLimit) as { avatar?: unknown } | null;
      const match = typeof payload?.avatar === 'string'
        ? /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(payload.avatar) : null;
      if (!match) throw new AccountError(400, '头像格式无效，请选择 PNG/JPEG/WebP 图片');
      const type = match[1] === 'jpeg' ? 'jpg' : match[1];
      const bytes = Buffer.from(match[2], 'base64');
      if (bytes.length === 0) throw new AccountError(400, '头像格式无效，请选择 PNG/JPEG/WebP 图片');
      if (bytes.length > avatarMaxBytes) throw new AccountError(413, '头像图片过大');
      respond(response, 200, { name, avatar: await saveAvatar(name, type, bytes) } satisfies AccountReply);
      return;
    }
    if (path === '/api/account/avatar/remove') {
      respond(response, 200, { name, avatar: await saveAvatar(name, null, null) } satisfies AccountReply);
      return;
    }
    throw new AccountError(404, '账号接口不存在');
  }

  async function handleAccount(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    try {
      const token = sessionToken(request);
      const now = Date.now();
      if (path === '/api/account' && request.method === 'GET') {
        const name = nameForRequest(request);
        let avatar: string | null = null;
        if (name !== null) {
          const account = (await readAccounts()).find(entry => entry.name === name);
          avatar = account ? avatarUrl(account) : null;
        }
        respond(response, 200, { name, avatar });
        return;
      }
      if (path === '/api/account/avatar' || path.startsWith('/api/account/avatar/')) {
        await handleAvatar(request, response, path);
        return;
      }
      if (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin') {
        throw new AccountError(403, '请从游戏页面操作账号');
      }
      if (request.method !== 'POST') throw new AccountError(405, '账号请求方法无效');
      if (path === '/api/account/logout') {
        sessions.delete(token);
        cookie(request, response, '', 0);
        respond(response, 200, { name: null, avatar: null });
        return;
      }
      if (path !== '/api/account/register' && path !== '/api/account/login') throw new AccountError(404, '账号接口不存在');
      const { name, password } = await credentials(request);
      if (path.endsWith('/register')) await register(name, password);
      else {
        const account = (await readAccounts()).find(entry => entry.name === name);
        const hash = await derive(password, account?.salt ?? 'missing-account', 32) as Buffer;
        if (!account || !timingSafeEqual(hash, Buffer.from(account.hash, 'hex'))) {
          throw new AccountError(401, '账号名称或密码不正确');
        }
      }

      for (const [key, session] of sessions) if (session.expires <= now) sessions.delete(key);
      sessions.delete(token);
      const next = randomBytes(32).toString('hex');
      sessions.set(next, { name, expires: now + expiresAfter * 1000 });
      cookie(request, response, next, expiresAfter);
      respond(response, 200, { name, avatar: avatarFor(name) } satisfies AccountReply);
    } catch (error) {
      if (error instanceof AccountError) respond(response, error.status, { error: error.message });
      else {
        console.error('账号服务发生错误', error instanceof Error ? error.message : error);
        respond(response, 500, { error: '无法访问账号文件' });
      }
    }
  }

  return { handleAccount, nameForRequest, avatarFor };
}
