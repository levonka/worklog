import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatRealtimeState, ChatSocket } from './chat-realtime.ts';
import { CHAT_HEARTBEAT_MS, CHAT_RECONNECT_MS, connectChatRealtime } from './chat-realtime.ts';
import { TOKEN_REFUSED } from './chat.ts';

class FakeSocket implements ChatSocket {
  sent: Record<string, unknown>[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.closed = true;
  }
  receive(message: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  loginId(): unknown {
    return this.sent.find(m => m.method === 'login')?.id;
  }
}

function setup(t: TestContext, roomIds: readonly string[] = ['r1', 'r2']) {
  const sockets: FakeSocket[] = [];
  const timers: { ms: number; fn: () => void; cancelled: boolean }[] = [];
  const beats: { ms: number; fn: () => void; cancelled: boolean }[] = [];
  const states: ChatRealtimeState[] = [];
  const messages: Record<string, unknown>[] = [];
  const realtime = connectChatRealtime({
    origin: 'https://chat.example.com',
    token: 'chatusr.secret',
    roomIds,
    onMessage: raw => messages.push(raw),
    onState: state => states.push(state),
    socket: url => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    setTimer: (fn, ms) => {
      const timer = { ms, fn, cancelled: false };
      (ms === CHAT_HEARTBEAT_MS ? beats : timers).push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  t.after(() => realtime.close());
  const last = (): FakeSocket => {
    const socket = sockets.at(-1);
    if (socket === undefined) throw new Error('нет сокета');
    return socket;
  };
  const login = (): void => {
    const socket = last();
    socket.onopen?.();
    socket.receive({ msg: 'connected', session: 's1' });
    socket.receive({ msg: 'result', id: socket.loginId(), result: { id: 'uid1', token: 'x' } });
  };
  return { realtime, sockets, timers, beats, states, messages, last, login };
}

test('адрес wss://<хост>/websocket; токен только в сообщении login', t => {
  const { last } = setup(t);
  assert.equal(last().url, 'wss://chat.example.com/websocket');
  assert.ok(!last().url.includes('secret'));
});

test('connect → login с resume → подписка на каждую комнату → live', t => {
  const { last, states } = setup(t);
  const socket = last();
  socket.onopen?.();
  assert.deepEqual(socket.sent[0], { msg: 'connect', version: '1', support: ['1'] });
  socket.receive({ msg: 'connected', session: 's1' });
  const login = socket.sent[1];
  assert.equal(login?.msg, 'method');
  assert.equal(login?.method, 'login');
  assert.deepEqual(login?.params, [{ resume: 'chatusr.secret' }]);
  socket.receive({ msg: 'result', id: login?.id, result: { id: 'uid1' } });
  const subs = socket.sent.filter(m => m.msg === 'sub');
  assert.deepEqual(
    subs.map(s => [s.name, s.params]),
    [
      ['stream-room-messages', ['r1', false]],
      ['stream-room-messages', ['r2', false]],
    ],
  );
  assert.deepEqual(states, [{ status: 'connecting' }, { status: 'live', reconnected: false }]);
});

test('ping → pong', t => {
  const { last, login } = setup(t);
  login();
  last().receive({ msg: 'ping' });
  assert.deepEqual(last().sent.at(-1), { msg: 'pong' });
});

test('сообщения своих комнат уходят в onMessage, чужие коллекции и комнаты — нет', t => {
  const { last, login, messages } = setup(t);
  login();
  const raw = { _id: 'm1', rid: 'r1', msg: 'бот, вопрос' };
  last().receive({ msg: 'changed', collection: 'stream-room-messages', id: 'id', fields: { eventName: 'r1', args: [raw] } });
  last().receive({ msg: 'changed', collection: 'stream-room-messages', id: 'id', fields: { eventName: 'r9', args: [{ _id: 'm2', rid: 'r9' }] } });
  last().receive({ msg: 'changed', collection: 'stream-notify-user', id: 'id', fields: { eventName: 'r1', args: [{ _id: 'm3' }] } });
  last().receive({ msg: 'changed', collection: 'stream-room-messages', id: 'id', fields: { eventName: 'r1', args: ['не объект'] } });
  assert.deepEqual(messages, [raw]);
});

test('переподключение: паузы по очереди, на последней остаётся; после входа — reconnected и сброс пауз', t => {
  const { sockets, timers, states, last, login } = setup(t);
  login();
  last().onclose?.();
  assert.deepEqual(states.at(-1), { status: 'connecting' });
  for (let i = 0; i < CHAT_RECONNECT_MS.length + 1; i += 1) {
    const timer = timers.at(-1);
    assert.equal(timer?.ms, CHAT_RECONNECT_MS[Math.min(i, CHAT_RECONNECT_MS.length - 1)]);
    timer?.fn();
    if (i < CHAT_RECONNECT_MS.length) last().onclose?.();
  }
  assert.equal(sockets.length, CHAT_RECONNECT_MS.length + 2);
  login();
  assert.deepEqual(states.at(-1), { status: 'live', reconnected: true });
  last().onclose?.();
  assert.equal(timers.at(-1)?.ms, CHAT_RECONNECT_MS[0]);
});

test('чат не принял токен — down без переподключения', t => {
  const { last, states, timers } = setup(t);
  const socket = last();
  socket.onopen?.();
  socket.receive({ msg: 'connected', session: 's1' });
  socket.receive({ msg: 'result', id: socket.loginId(), error: { error: 403, reason: 'User not found' } });
  assert.deepEqual(states.at(-1), { status: 'down', error: TOKEN_REFUSED });
  assert.equal(socket.closed, true);
  socket.onclose?.();
  assert.equal(timers.length, 0);
});

test('close: сокет закрыт, таймер отменён, событий больше нет', t => {
  const { realtime, last, login, timers, states, messages } = setup(t);
  login();
  const socket = last();
  socket.onclose?.();
  const before = states.length;
  realtime.close();
  assert.equal(timers.at(-1)?.cancelled, true);
  socket.receive({ msg: 'changed', collection: 'stream-room-messages', fields: { eventName: 'r1', args: [{ _id: 'm1' }] } });
  assert.equal(messages.length, 0);
  assert.equal(states.length, before);
  const fresh = setup(t);
  fresh.login();
  fresh.realtime.close();
  assert.equal(fresh.last().closed, true);
});

test('тишина: кадры были — свой ping; два такта без кадров — сокет закрыт и переподключение', t => {
  const { realtime, sockets, timers, beats, states, last, login } = setup(t);
  login();
  const first = last();
  beats.at(-1)?.fn();
  assert.deepEqual(first.sent.at(-1), { msg: 'ping' });
  first.receive({ msg: 'pong' });
  beats.at(-1)?.fn();
  assert.equal(first.closed, false);
  beats.at(-1)?.fn();
  assert.equal(first.closed, true);
  assert.deepEqual(states.at(-1), { status: 'connecting' });
  assert.equal(timers.at(-1)?.ms, CHAT_RECONNECT_MS[0]);
  first.onclose?.();
  assert.equal(timers.length, 1);
  timers.at(-1)?.fn();
  assert.equal(sockets.length, 2);
  realtime.close();
  assert.equal(beats.at(-1)?.cancelled, true);
});

test('другая ошибка входа и отказ в подписке — переподключение, не «токен не принят»', t => {
  const { sockets, timers, states, last, login } = setup(t);
  const first = last();
  first.onopen?.();
  first.receive({ msg: 'connected', session: 's1' });
  first.receive({ msg: 'result', id: first.loginId(), error: { error: 'too-many-requests', reason: 'Error, too many requests' } });
  assert.equal(first.closed, true);
  assert.deepEqual(states.at(-1), { status: 'connecting' });
  timers.at(-1)?.fn();
  assert.equal(sockets.length, 2);
  login();
  last().receive({ msg: 'nosub', id: 'room-r1', error: { error: 'not-allowed' } });
  assert.equal(last().closed, true);
  assert.deepEqual(states.at(-1), { status: 'connecting' });
});

test('чат не поддерживает протокол — down с причиной, без переподключения', t => {
  const { last, states, timers } = setup(t);
  last().onopen?.();
  last().receive({ msg: 'failed', version: '1' });
  assert.equal(states.at(-1)?.status, 'down');
  assert.equal(last().closed, true);
  last().onclose?.();
  assert.equal(timers.length, 0);
});
