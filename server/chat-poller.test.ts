import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatFetch, ChatSpace } from './chat.ts';
import type { ChatPoller } from './chat-poller.ts';
import { createChatPoller } from './chat-poller.ts';

const ORIGIN = 'https://chat.example.com';
const SPACE: ChatSpace = { origin: ORIGIN, userId: 'uid1', token: 'tok' };
const T1 = new Date('2026-12-09T09:00:00.000Z');

function chat(rooms: () => unknown[]): ChatFetch {
  return async url => {
    const body = url.includes('/me') ? { _id: 'uid1', username: 'me' } : { ims: rooms(), total: rooms().length };
    return { status: 200, text: async () => JSON.stringify(body) };
  };
}

const room = (id: string, other: string, lastAt: string) => ({ _id: id, usernames: ['me', other], uids: ['uid1', 'x'], msgs: 2, lm: lastAt });

function poller(t: TestContext, connect: () => Promise<{ space: ChatSpace; fetch: ChatFetch } | null>, onChange: () => void = () => {}): ChatPoller {
  const created = createChatPoller({ connect, pollMs: 3_600_000, onChange, now: () => T1, sleep: async () => {} });
  t.after(() => created.close());
  return created;
}

test('опрос чата: личные переписки и время проверки; меняются — сообщает', async t => {
  let rooms = [room('r1', 'olegs', '2026-12-09T08:00:00.000Z')];
  let changes = 0;
  const p = poller(t, async () => ({ space: SPACE, fetch: chat(() => rooms) }), () => changes++);
  assert.deepEqual(p.current(), { origin: null, directs: [], checkedAt: null, error: null });
  const first = await p.refresh();
  assert.deepEqual(first, { origin: ORIGIN, directs: [{ roomId: 'r1', login: 'olegs', messages: 2, lastAt: '2026-12-09T08:00:00.000Z' }], checkedAt: T1.toISOString(), error: null });
  assert.equal(changes, 1);
  await p.refresh();
  assert.equal(changes, 1, 'то же самое — без события');
  rooms = [room('r1', 'olegs', '2026-12-09T08:30:00.000Z')];
  assert.equal((await p.refresh()).directs[0].lastAt, '2026-12-09T08:30:00.000Z');
  assert.equal(changes, 2);
});

test('опрос чата: чат не подключён — пусто без ошибки; ошибка — прежние переписки остаются', async t => {
  let connected = false;
  let broken = false;
  const fetch: ChatFetch = async (url, init) => {
    if (broken) return { status: 401, text: async () => '{}' };
    return chat(() => [room('r1', 'olegs', '2026-12-09T08:00:00.000Z')])(url, init);
  };
  const p = poller(t, async () => (connected ? { space: SPACE, fetch } : null));
  assert.deepEqual(await p.refresh(), { origin: null, directs: [], checkedAt: null, error: null });
  connected = true;
  assert.equal((await p.refresh()).directs.length, 1);
  broken = true;
  const failed = await p.refresh();
  assert.equal(failed.directs.length, 1);
  assert.match(failed.error ?? '', /.+/);
});
