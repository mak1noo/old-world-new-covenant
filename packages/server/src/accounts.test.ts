import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import WebSocket from 'ws';
import type { ServerMessage } from '../../shared/src/protocol';
import { accountRoutes, defaultAccountsFile } from './accounts';
import { attachRooms } from './room';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const avatarData = `data:image/png;base64,${png.toString('base64')}`;

test('账号支持中文及特殊字符，注册并发安全，服务重启后仍能登录', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'covenant-accounts-'));
  const filename = join(directory, 'accounts.json');
  let routes = accountRoutes(filename);
  const server = createServer((request, response) =>
    void routes.handleAccount(request, response, new URL(request.url ?? '/', 'http://localhost').pathname));
  const rooms = attachRooms(server, { accountName: request => routes.nameForRequest(request) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  const address = `http://127.0.0.1:${port}/api/account`;
  const name = ' 中文 🙂 !@# ';
  const password = '密 码 @!?';
  const post = (action: string, body = { name, password }, cookie?: string) =>
    fetch(`${address}/${action}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  const check = (cookie: string) => fetch(address, { headers: { cookie } }).then(response => response.json());

  try {
    const registrations = await Promise.all([post('register'), post('register'), post('register', { name: '另一个', password })]);
    expect(registrations.map(response => response.status).sort()).toEqual([200, 200, 409]);
    const storage = await readFile(filename, 'utf8');
    expect(storage).not.toContain(password);
    expect(JSON.parse(storage)).toEqual(expect.arrayContaining([
      { name, salt: expect.stringMatching(/^[0-9a-f]{32}$/), hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
      { name: '另一个', salt: expect.any(String), hash: expect.any(String) },
    ]));

    routes = accountRoutes(filename);
    expect((await post('login', { name, password: '错误密码' })).status).toBe(401);
    const login = await post('login');
    expect(await login.json()).toEqual({ name, avatar: null });
    const cookies = login.headers.getSetCookie();
    expect(cookies).toEqual(expect.arrayContaining([
      expect.stringContaining('Path=/api/account; HttpOnly'),
      expect.stringContaining('Path=/ws; HttpOnly'),
    ]));
    const cookie = cookies[0].split(';')[0];
    expect(await check(cookie)).toEqual({ name, avatar: null });
    async function socket(session?: string) {
      const connection = new WebSocket(`ws://127.0.0.1:${port}/ws`, session ? { headers: { cookie: session } } : {});
      await once(connection, 'open');
      return connection;
    }
    function receive<T extends ServerMessage['type']>(connection: WebSocket, type: T) {
      return new Promise<Extract<ServerMessage, {type: T}>>(resolve => {
        const read = (raw: WebSocket.RawData) => {
          const message = JSON.parse(raw.toString()) as ServerMessage;
          if (message.type !== type) return;
          connection.off('message', read);
          resolve(message as Extract<ServerMessage, {type: T}>);
        };
        connection.on('message', read);
      });
    }
    const host = await socket(cookie);
    const lobby = receive(host, 'lobby');
    host.send(JSON.stringify({ type: 'create', name: '冒充的名称' }));
    const { code } = await lobby;
    const guest = await socket();
    const matches = [receive(host, 'state'), receive(guest, 'state')];
    guest.send(JSON.stringify({ type: 'join', code, name }));
    for (const match of await Promise.all(matches)) {
      expect(match.view.playerNames).toEqual([name, null]);
      expect(match.view.playerAvatars).toEqual([null, null]);
    }

    expect((await post('logout', undefined, cookie)).status).toBe(200);
    expect(await check(cookie)).toEqual({ name: null, avatar: null });
  } finally {
    for (const connection of rooms.clients) connection.terminate();
    await new Promise<void>(resolve => rooms.close(() => resolve()));
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('账号头像支持上传、读取、重启后保留与移除', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'covenant-avatar-'));
  const filename = join(directory, 'accounts.json');
  let routes = accountRoutes(filename);
  const server = createServer((request, response) =>
    void routes.handleAccount(request, response, new URL(request.url ?? '/', 'http://localhost').pathname));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  const address = `http://127.0.0.1:${port}/api/account`;
  const name = '头像测试';
  const password = 'pw 123';
  const post = (path: string, body: object, cookie?: string) =>
    fetch(`${address}${path}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });

  try {
    const registered = await post('/register', { name, password });
    expect(registered.status).toBe(200);
    expect(await registered.json()).toEqual({ name, avatar: null });
    const cookie = registered.headers.getSetCookie()[0].split(';')[0];

    expect((await post('/avatar', { avatar: avatarData })).status).toBe(401);
    const uploaded = await post('/avatar', { avatar: avatarData }, cookie);
    expect(uploaded.status).toBe(200);
    const uploadedReply = await uploaded.json() as { name: string; avatar: string };
    expect(uploadedReply.name).toBe(name);
    expect(uploadedReply.avatar).toMatch(/^\/api\/account\/avatar\//);
    const viewed = await fetch(address, { headers: { cookie } }).then(response => response.json());
    expect(viewed).toEqual({ name, avatar: uploadedReply.avatar });

    const image = await fetch(`http://127.0.0.1:${port}${uploadedReply.avatar}`);
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await image.arrayBuffer())).toEqual(png);
    expect((await post('/avatar', { avatar: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }, cookie)).status).toBe(400);

    // 重建路由模拟服务端重启：头像文件和账号文件都要保留。
    routes = accountRoutes(filename);
    const login = await post('/login', { name, password });
    expect(login.status).toBe(200);
    const loginReply = await login.json() as { name: string; avatar: string };
    expect(loginReply.avatar).toBe(uploadedReply.avatar);
    const restartedCookie = login.headers.getSetCookie()[0].split(';')[0];
    const removed = await post('/avatar/remove', {}, restartedCookie);
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ name, avatar: null });
    expect((await fetch(`http://127.0.0.1:${port}${uploadedReply.avatar}`)).status).toBe(404);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('账号文件默认位于桌面数据文件夹，支持环境变量覆盖和旧文件迁移', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'covenant-data-'));
  const folder = join(directory, '旧界新约账号');
  const legacy = join(directory, 'legacy-accounts.json');
  await writeFile(legacy, JSON.stringify([{ name: '旧账号', salt: 'a'.repeat(32), hash: 'b'.repeat(64) }]));
  const previousData = process.env.COVENANT_DATA_DIR;
  const previousFile = process.env.COVENANT_ACCOUNTS_FILE;
  delete process.env.COVENANT_ACCOUNTS_FILE;
  process.env.COVENANT_DATA_DIR = folder;
  try {
    const filename = defaultAccountsFile([legacy]);
    expect(filename).toBe(join(folder, 'accounts.json'));
    expect((JSON.parse(await readFile(filename, 'utf8')) as { name: string }[]).map(account => account.name))
      .toEqual(['旧账号']);
    expect(defaultAccountsFile([legacy])).toBe(filename);

    process.env.COVENANT_ACCOUNTS_FILE = join(directory, 'custom.json');
    expect(defaultAccountsFile([legacy])).toBe(join(directory, 'custom.json'));
  } finally {
    if (previousData === undefined) delete process.env.COVENANT_DATA_DIR;
    else process.env.COVENANT_DATA_DIR = previousData;
    if (previousFile === undefined) delete process.env.COVENANT_ACCOUNTS_FILE;
    else process.env.COVENANT_ACCOUNTS_FILE = previousFile;
    await rm(directory, { recursive: true, force: true });
  }
});
