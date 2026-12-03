import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.ts';
import type { ChatAppOptions } from './chat-app.ts';
import { rocketChatInstalled } from './chat-app.ts';

const ORIGIN = 'https://chat.example.com';
const RID = 'AbCdEfGhIjKlMnOpQ';

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-chat-app-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function start(t: TestContext, chatApp: ChatAppOptions | undefined): Promise<string> {
  const dataDir = await tempDir(t);
  const app = await createApp({ dataDir, port: 0, staticDir: path.join(dataDir, 'missing'), idleMs: 60_000, chatApp });
  t.after(() => app.close());
  return app.url;
}

function recorder(opts: { origin?: string | null; installed?: boolean } = {}): { options: ChatAppOptions; opened: string[] } {
  const opened: string[] = [];
  const options: ChatAppOptions = {
    origin: () => (opts.origin === undefined ? ORIGIN : opts.origin),
    installed: async () => opts.installed ?? true,
    open: async link => void opened.push(link),
  };
  return { options, opened };
}

function open(base: string, url: unknown): Promise<Response> {
  return fetch(`${base}/api/chat-app/open`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
}

test('GET /api/chat-app: адрес чата и есть ли приложение', async t => {
  const on = await start(t, recorder().options);
  assert.deepEqual(await (await fetch(`${on}/api/chat-app`)).json(), { origin: ORIGIN, app: true });
  const noApp = await start(t, recorder({ installed: false }).options);
  assert.deepEqual(await (await fetch(`${noApp}/api/chat-app`)).json(), { origin: ORIGIN, app: false });
  const noOrigin = await start(t, recorder({ origin: null }).options);
  assert.deepEqual(await (await fetch(`${noOrigin}/api/chat-app`)).json(), { origin: null, app: true });
  const off = await start(t, undefined);
  assert.deepEqual(await (await fetch(`${off}/api/chat-app`)).json(), { origin: null, app: false });
});

test('GET /api/chat-app: адрес читается заново при каждом запросе', async t => {
  let origin: string | null = null;
  const base = await start(t, { origin: () => origin, installed: async () => true, open: async () => undefined });
  assert.equal(((await (await fetch(`${base}/api/chat-app`)).json()) as { origin: string | null }).origin, null);
  origin = ORIGIN;
  assert.equal(((await (await fetch(`${base}/api/chat-app`)).json()) as { origin: string | null }).origin, ORIGIN);
});

test('POST /api/chat-app/open: ссылка на личку открывается в приложении', async t => {
  const { options, opened } = recorder();
  const base = await start(t, options);
  assert.equal((await open(base, `${ORIGIN}/direct/${RID}?msg=Zx9Yw8`)).status, 204);
  assert.deepEqual(opened, [`rocketchat://room?host=chat.example.com&rid=${RID}&path=direct%2F${RID}%3Fmsg%3DZx9Yw8`]);
});

test('POST /api/chat-app/open: чужая ссылка и не-ссылка — 400, приложение не запускается', async t => {
  const { options, opened } = recorder();
  const base = await start(t, options);
  for (const url of ['https://other.example.com/direct/olegs', `${ORIGIN}/home`, 'rocketchat://room?host=x', 42]) {
    const answer = await open(base, url);
    assert.equal(answer.status, 400);
    assert.deepEqual(await answer.json(), { error: typeof url === 'string' ? 'Не ссылка на переписку в чате' : 'Нет поля url' });
  }
  assert.deepEqual(opened, []);
});

test('POST /api/chat-app/open: без адреса чата или приложения — 409, без настройки — 503', async t => {
  const noApp = recorder({ installed: false });
  assert.equal((await open(await start(t, noApp.options), `${ORIGIN}/direct/olegs`)).status, 409);
  const noOrigin = recorder({ origin: null });
  assert.equal((await open(await start(t, noOrigin.options), `${ORIGIN}/direct/olegs`)).status, 409);
  assert.deepEqual([...noApp.opened, ...noOrigin.opened], []);
  assert.equal((await open(await start(t, undefined), `${ORIGIN}/direct/olegs`)).status, 503);
});

test('rocketChatInstalled: хватает любой из папок приложения', async t => {
  const dir = await tempDir(t);
  const first = path.join(dir, 'a', 'Rocket.Chat.app');
  const second = path.join(dir, 'b', 'Rocket.Chat.app');
  assert.equal(await rocketChatInstalled([first, second])(), false);
  await mkdir(second, { recursive: true });
  assert.equal(await rocketChatInstalled([first, second])(), true);
});
