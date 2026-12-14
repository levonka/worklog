import { TOKEN_REFUSED } from './chat.ts';
import { isRecord, isString } from './guards.ts';

/** the part of a WebSocket the connection uses; tests give a fake */
export interface ChatSocket {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export type ChatSocketFactory = (url: string) => ChatSocket;

/** the waits before each next try; the last one repeats */
export const CHAT_RECONNECT_MS = [1000, 5000, 30_000, 60_000] as const;
/** a tick of our own ping; two ticks without a single frame — the connection is dead (sleep, lost network) */
export const CHAT_HEARTBEAT_MS = 20_000;
const ROOM_MESSAGES = 'stream-room-messages';
const LOGIN_ID = 'login';
/** the login errors that mean the token itself: anything else (a rate limit, the server restarting) passes with a retry */
const REFUSED_LOGIN: ReadonlySet<unknown> = new Set([401, 403, '401', '403']);
const NO_DDP = 'Чат не поддерживает realtime-протокол (DDP 1): бот не может слушать сообщения';

export type ChatRealtimeState = { status: 'connecting' } | { status: 'live'; reconnected: boolean } | { status: 'down'; error: string };

export interface ChatRealtimeOptions {
  origin: string;
  token: string;
  roomIds: readonly string[];
  onMessage: (raw: Record<string, unknown>) => void;
  onState: (state: ChatRealtimeState) => void;
  socket?: ChatSocketFactory;
  /** a timer and its cancel; tests run it by hand */
  setTimer?: (fn: () => void, ms: number) => () => void;
}

export interface ChatRealtime {
  close(): void;
}

const nodeSocket: ChatSocketFactory = url => {
  const socket = new WebSocket(url);
  const wrapper: ChatSocket = {
    send: data => socket.send(data),
    close: () => socket.close(),
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  socket.addEventListener('open', () => wrapper.onopen?.());
  socket.addEventListener('message', event => wrapper.onmessage?.({ data: event.data }));
  socket.addEventListener('close', () => wrapper.onclose?.());
  socket.addEventListener('error', () => wrapper.onerror?.());
  return wrapper;
};

const nodeTimer = (fn: () => void, ms: number): (() => void) => {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return () => clearTimeout(timer);
};

/** the chat's realtime API (DDP over websocket): new messages of the rooms as they come; the token goes only into the login message */
export function connectChatRealtime(opts: ChatRealtimeOptions): ChatRealtime {
  const url = `${opts.origin.replace(/^https:/, 'wss:')}/websocket`;
  const rooms = new Set(opts.roomIds);
  const makeSocket = opts.socket ?? nodeSocket;
  const setTimer = opts.setTimer ?? nodeTimer;
  let stopped = false;
  let attempt = 0;
  let everLive = false;
  let socket: ChatSocket | null = null;
  let cancelTimer: (() => void) | null = null;
  let cancelBeat: (() => void) | null = null;
  let heard = false;

  const send = (target: ChatSocket, message: Record<string, unknown>): void => {
    try {
      target.send(JSON.stringify(message));
    } catch {
      // the socket is closing: its close event reconnects
    }
  };

  const stopBeat = (): void => {
    cancelBeat?.();
    cancelBeat = null;
  };

  const drop = (target: ChatSocket): void => {
    socket = null;
    stopBeat();
    target.close();
    scheduleReconnect();
  };

  const giveUp = (target: ChatSocket, error: string): void => {
    stopped = true;
    stopBeat();
    target.close();
    opts.onState({ status: 'down', error });
  };

  const beat = (target: ChatSocket): void => {
    cancelBeat = setTimer(() => {
      cancelBeat = null;
      if (stopped || socket !== target) return;
      if (!heard) return drop(target);
      heard = false;
      send(target, { msg: 'ping' });
      beat(target);
    }, CHAT_HEARTBEAT_MS);
  };

  const scheduleReconnect = (): void => {
    if (stopped) return;
    opts.onState({ status: 'connecting' });
    const ms = CHAT_RECONNECT_MS[Math.min(attempt, CHAT_RECONNECT_MS.length - 1)] ?? CHAT_RECONNECT_MS[0];
    attempt += 1;
    cancelTimer = setTimer(() => {
      cancelTimer = null;
      open();
    }, ms);
  };

  const handle = (target: ChatSocket, message: Record<string, unknown>): void => {
    if (message.msg === 'ping') return send(target, { msg: 'pong' });
    if (message.msg === 'connected') return send(target, { msg: 'method', method: 'login', id: LOGIN_ID, params: [{ resume: opts.token }] });
    if (message.msg === 'result' && message.id === LOGIN_ID) {
      if (message.error !== undefined) return isRecord(message.error) && REFUSED_LOGIN.has(message.error.error) ? giveUp(target, TOKEN_REFUSED) : drop(target);
      for (const roomId of rooms) send(target, { msg: 'sub', id: `room-${roomId}`, name: ROOM_MESSAGES, params: [roomId, false] });
      opts.onState({ status: 'live', reconnected: everLive || attempt > 0 });
      everLive = true;
      attempt = 0;
      return;
    }
    if (message.msg === 'failed') return giveUp(target, NO_DDP);
    if (message.msg === 'nosub' && isString(message.id) && message.id.startsWith('room-')) return drop(target);
    if (message.msg !== 'changed' || message.collection !== ROOM_MESSAGES || !isRecord(message.fields)) return;
    const room = message.fields.eventName;
    const raw = Array.isArray(message.fields.args) ? message.fields.args[0] : undefined;
    if (!isString(room) || !rooms.has(room) || !isRecord(raw)) return;
    try {
      opts.onMessage(raw);
    } catch (error) {
      console.error('Чат:', error instanceof Error ? error.message : String(error));
    }
  };

  const open = (): void => {
    if (stopped) return;
    const target = makeSocket(url);
    socket = target;
    heard = false;
    stopBeat();
    beat(target);
    target.onopen = () => {
      if (!stopped && socket === target) send(target, { msg: 'connect', version: '1', support: ['1'] });
    };
    target.onmessage = event => {
      if (stopped || socket !== target || !isString(event.data)) return;
      heard = true;
      let message: unknown;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (isRecord(message)) handle(target, message);
    };
    target.onclose = () => {
      if (socket !== target) return;
      socket = null;
      stopBeat();
      scheduleReconnect();
    };
    target.onerror = () => {};
  };

  opts.onState({ status: 'connecting' });
  open();

  return {
    close() {
      stopped = true;
      cancelTimer?.();
      cancelTimer = null;
      stopBeat();
      socket?.close();
      socket = null;
    },
  };
}
