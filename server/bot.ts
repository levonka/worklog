import { randomUUID } from 'node:crypto';
import type { BotDirection, BotEntry, BotFailure, BotSettings, BotState, BotStatus, ChatDirect, Profile } from '../shared/model.ts';
import { BOT_FRESH_MS, botAskedToday, botFailureText, botFollowUp, botIsFresh, BOT_CANCELLED_TEXT, botPendingText, botPrompt, botQuestion, botReply, botRoute, botRoutePrompt, botTicketKeys, botWrote } from '../shared/model.ts';
import type { BotAgentResult } from './bot-agent.ts';
import type { BotCopy, QuestionBranch } from './bot-code.ts';
import type { ChatFetch, ChatMessage, ChatSpace } from './chat.ts';
import { chatLines, withoutQuotes } from './chat.ts';
import type { ChatRealtime, ChatRealtimeOptions, ChatRealtimeState } from './chat-realtime.ts';
import { isRecord, isString } from './guards.ts';
import type { Platform } from './platform.ts';

export interface BotChat {
  space: ChatSpace;
  fetch: ChatFetch;
}

export interface BotCode {
  base: string;
  find(texts: readonly string[], keys: readonly string[]): Promise<QuestionBranch>;
  prepare(branch: string | null): Promise<BotCopy>;
  clean(): Promise<void>;
}

export interface BotDeps {
  settings: () => BotSettings;
  /** the chat as the settings are now; null — not connected */
  chat: () => Promise<BotChat | null>;
  realtime: (opts: ChatRealtimeOptions) => ChatRealtime;
  directs: (chat: BotChat) => Promise<ChatDirect[]>;
  /** the thread of a message: its first message and the answers */
  thread: (chat: BotChat, messageId: string) => Promise<ChatMessage[]>;
  /** a direct conversation strictly after `since` */
  history: (chat: BotChat, roomId: string, since: string) => Promise<ChatMessage[]>;
  /** null — no project folder or no branch in the profile */
  code: BotCode | null;
  /** session — the thread's agent session: a new id, or the one to go on with */
  runAgent: (input: { prompt: string; cwd: string; diffDir: string | null; model: string; effort: string | null; signal: AbortSignal; session: { id: string; resume: boolean } }) => Promise<BotAgentResult>;
  post: (chat: BotChat, message: { roomId: string; text: string; tmid: string }) => Promise<string>;
  update: (chat: BotChat, message: { roomId: string; msgId: string; text: string }) => Promise<void>;
  remove: (chat: BotChat, message: { roomId: string; msgId: string }) => Promise<void>;
  log: { read(): Promise<BotEntry[]>; save(entry: BotEntry): Promise<void> };
  /** the owner's manner of writing, read for every answer */
  style: () => Promise<string>;
  /** the first look at a question, with no code and no tools: the model's raw answer; null — it did not answer */
  route: (input: { prompt: string; model: string; effort: string | null; signal: AbortSignal }) => Promise<string | null>;
  /** the owner's directions as the bot may know them */
  directions: () => Promise<BotDirection[]>;
  newId?: () => string;
  profile: Profile | null;
  claudeBin: string | null;
  platform: Platform;
  now?: () => Date;
  onChange: () => void;
}

export interface Bot {
  /** starts, restarts or stops by the settings as they are now */
  sync(): Promise<void>;
  state(): BotState;
  close(): void;
}

interface Incoming {
  id: string;
  roomId: string;
  login: string;
  name: string | null;
  mine: boolean;
  text: string;
  at: string;
  tmid: string | null;
  reply: boolean;
  /** a system message or an edit */
  skip: boolean;
}

interface Session {
  key: string;
  chat: BotChat;
  settings: BotSettings;
  code: BotCode;
  rooms: Map<string, string>;
  onSince: number;
  lastSeen: Map<string, string>;
  processed: Set<string>;
  /** question null — a reply in a thread without the trigger: answered only when the bot is the one talking there */
  queue: { message: Incoming; question: string | null }[];
  busy: boolean;
  abort: AbortController;
  realtime: ChatRealtime | null;
}

const NEEDS_CLAUDE = 'Нужен Claude Code';
const NEEDS_CODE = 'Нужны папка проекта и ветка в профиле';
const NEEDS_CHAT = 'Rocket.Chat не подключён';

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function atOf(ts: unknown): string | null {
  const date = isRecord(ts) && typeof ts.$date === 'number' ? new Date(ts.$date) : isString(ts) ? new Date(ts) : null;
  return date === null || Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** a message of the realtime stream, as Rocket.Chat sends it */
function fromRaw(raw: Record<string, unknown>, userId: string): Incoming | null {
  const user = isRecord(raw.u) ? raw.u : null;
  const at = atOf(raw.ts);
  if (!isString(raw._id) || !isString(raw.rid) || user === null || !isString(user.username) || at === null) return null;
  const tmid = isString(raw.tmid) ? raw.tmid : null;
  return { id: raw._id, roomId: raw.rid, login: user.username, name: isString(user.name) && user.name.trim() !== '' ? user.name : null, mine: user._id === userId, text: isString(raw.msg) ? withoutQuotes(raw.msg) : '', at, tmid, reply: tmid !== null, skip: raw.t !== undefined || raw.editedAt !== undefined };
}

function fromHistory(message: ChatMessage, roomId: string): Incoming {
  return { id: message.id, roomId, login: message.login ?? '', name: message.author === '' ? null : message.author, mine: message.mine === true, text: message.text, at: message.at, tmid: message.tmid ?? null, reply: message.reply, skip: false };
}

/** the chat bot: listens to the allowed people's direct conversations and answers a question that starts with the trigger */
/** the copy's folders out of the answer's paths; on Windows the agent may write them with \ or with / */
export function withoutFolders(text: string, folders: readonly string[], platform: Platform): string {
  const prefixes = folders.flatMap(dir => (platform === 'win' ? [`${dir}\\`, `${dir.replaceAll('\\', '/')}/`] : [`${dir}/`]));
  return prefixes.reduce((t, prefix) => t.split(prefix).join(''), text);
}

export function createBot(deps: BotDeps): Bot {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => randomUUID());
  let session: Session | null = null;
  let status: BotStatus = 'off';
  let error: string | null = null;
  let syncing: Promise<void> = Promise.resolve();

  const changed = (): void => deps.onChange();

  const stop = (): void => {
    if (session === null) return;
    session.realtime?.close();
    session.abort.abort();
    session.queue.length = 0;
    session = null;
  };

  const off = (reason: string | null): void => {
    stop();
    status = 'off';
    error = reason;
    changed();
  };

  /** the placeholder becomes the answer; an edit the chat refuses — a new message, the placeholder deleted */
  const deliver = async (sess: Session, roomId: string, tmid: string, text: string, pending: string | null): Promise<void> => {
    if (pending !== null) {
      try {
        await deps.update(sess.chat, { roomId, msgId: pending, text });
        return;
      } catch (updateError) {
        console.error('Бот в чате: не смог поправить сообщение', errorText(updateError));
      }
    }
    await deps.post(sess.chat, { roomId, text, tmid });
    if (pending !== null) await deps.remove(sess.chat, { roomId, msgId: pending }).catch(removeError => console.error('Бот в чате: не смог удалить сообщение', errorText(removeError)));
  };

  /** the bot turned off — the placeholder says so; a restart answers the question again — the placeholder goes */
  const cancel = async (sess: Session, roomId: string, pending: string | null): Promise<void> => {
    if (pending === null) return;
    const done = status === 'off' ? deps.update(sess.chat, { roomId, msgId: pending, text: BOT_CANCELLED_TEXT }) : deps.remove(sess.chat, { roomId, msgId: pending });
    await done.catch(cancelError => console.error('Бот в чате:', errorText(cancelError)));
  };

  const finish = async (sess: Session, entry: BotEntry, roomId: string, tmid: string, text: string, result: { answer: string } | { failure: BotFailure }, pending: string | null = null): Promise<void> => {
    if (sess.abort.signal.aborted) return cancel(sess, roomId, pending);
    let saved: BotEntry;
    try {
      await deliver(sess, roomId, tmid, text, pending);
      saved = { ...entry, ...result, answeredAt: now().toISOString() };
    } catch (postError) {
      error = errorText(postError);
      console.error('Бот в чате:', error);
      saved = { ...entry, ...result, unsent: true };
    }
    await deps.log.save(saved).catch(logError => console.error('Бот в чате:', errorText(logError)));
    changed();
  };

  const answer = async (sess: Session, message: Incoming, called: string | null): Promise<void> => {
    const { settings, code } = sess;
    let tmid = message.tmid ?? message.id;
    let thread: ChatMessage[] = [];
    if (message.tmid !== null || message.reply) {
      try {
        thread = await deps.thread(sess.chat, message.id);
        if (thread[0] !== undefined) tmid = thread[0].id;
      } catch (threadError) {
        console.error('Бот в чате:', errorText(threadError));
        if (called === null) return;
      }
    }
    if (called === null) {
      const lastOwn = thread.filter(m => m.id !== message.id && m.at <= message.at && m.mine === true).at(-1);
      if (lastOwn === undefined || !botWrote(lastOwn.text, settings.prefix)) return;
    }
    const question = called ?? message.text.trim();
    const entry: BotEntry = { id: message.id, at: message.at, login: message.login, ...(message.name === null ? {} : { name: message.name }), question, link: `${sess.chat.space.origin}/direct/${message.roomId}?msg=${message.id}`, branch: null, thread: tmid };
    const history = await deps.log.read().catch((): BotEntry[] => []);
    const asked = botAskedToday(history, message.login, now());
    if (asked >= settings.limit) return finish(sess, entry, message.roomId, tmid, botFailureText('limit', settings.limit), { failure: 'limit' });
    const earlier = thread.filter(m => m.id !== message.id);
    const texts = [question, ...earlier.map(m => m.text)];
    const keys = botTicketKeys(texts.join('\n'), deps.profile);
    if (!history.some(e => e.thread === tmid && e.session !== undefined)) {
      const directions = await deps.directions().catch((): BotDirection[] => []);
      const raw = await deps.route({ prompt: botRoutePrompt({ question, thread: chatLines(earlier), directions }), model: settings.model, effort: settings.effort, signal: sess.abort.signal }).catch(() => null);
      if (sess.abort.signal.aborted) return;
      const routed = raw === null ? null : botRoute(raw, directions.flatMap(d => d.keys));
      if (routed?.kind === 'other') return finish(sess, entry, message.roomId, tmid, botFailureText('not-code', settings.limit), { failure: 'not-code' });
      if (routed?.kind === 'unclear') return finish(sess, entry, message.roomId, tmid, botFailureText('unclear', settings.limit), { failure: 'unclear' });
      if (routed?.kind === 'code' && routed.key !== null) keys.unshift(...(keys.includes(routed.key) ? [] : [routed.key]));
    }
    let pending: string | null = null;
    try {
      let found: QuestionBranch;
      let copy: BotCopy;
      try {
        found = await code.find(texts, keys);
        if (sess.abort.signal.aborted) return;
        pending = await deps.post(sess.chat, { roomId: message.roomId, text: botPendingText(found.branch ?? code.base), tmid }).catch(postError => {
          console.error('Бот в чате:', errorText(postError));
          return null;
        });
        copy = await code.prepare(found.branch);
      } catch (codeError) {
        console.error('Бот в чате:', errorText(codeError));
        return await finish(sess, entry, message.roomId, tmid, botFailureText('no-code', settings.limit), { failure: 'no-code' }, pending);
      }
      if (sess.abort.signal.aborted) return await cancel(sess, message.roomId, pending);
      entry.branch = found.branch;
      const style = await deps.style().catch(() => '');
      const run = (prompt: string, session: { id: string; resume: boolean }): Promise<BotAgentResult> => deps.runAgent({ prompt, cwd: copy.folder, diffDir: copy.diffDir, model: settings.model, effort: settings.effort, signal: sess.abort.signal, session });
      const fresh = (): { prompt: string; session: { id: string; resume: boolean } } => ({ prompt: botPrompt({ question, thread: chatLines(earlier), branch: copy.ref, base: code.base, diffFile: copy.diffFile, missingKey: found.missingKey, style }), session: { id: newId(), resume: false } });
      const previous = history.find(e => e.thread === tmid && e.session !== undefined && e.branch === found.branch)?.session;
      const lastBot = earlier.findLastIndex(m => m.mine === true && botWrote(m.text, settings.prefix));
      let attempt = previous === undefined ? fresh() : { prompt: botFollowUp({ question, since: chatLines(earlier.slice(lastBot + 1).filter(m => m.at <= message.at)), style }), session: { id: previous, resume: true } };
      let result = await run(attempt.prompt, attempt.session);
      if (!result.ok && result.lost === true && attempt.session.resume && !sess.abort.signal.aborted) {
        attempt = fresh();
        result = await run(attempt.prompt, attempt.session);
      }
      if (!(!result.ok && result.lost === true)) entry.session = attempt.session.id;
      if (result.ok) {
        const folders = copy.diffDir === null ? [copy.folder] : [copy.folder, copy.diffDir];
        const text = withoutFolders(result.text, folders, deps.platform);
        await finish(sess, entry, message.roomId, tmid, botReply(settings.prefix, text), { answer: text }, pending);
      } else {
        if (result.reason !== undefined) console.error('Бот в чате:', result.reason);
        await finish(sess, entry, message.roomId, tmid, botFailureText(result.failure, settings.limit), { failure: result.failure }, pending);
      }
    } finally {
      await code.clean().catch(cleanError => console.error('Бот в чате:', errorText(cleanError)));
    }
  };

  const pump = async (sess: Session): Promise<void> => {
    if (sess.busy) return;
    sess.busy = true;
    changed();
    try {
      for (let next = sess.queue.shift(); next !== undefined && session === sess; next = sess.queue.shift()) {
        changed();
        await answer(sess, next.message, next.question).catch(answerError => console.error('Бот в чате:', errorText(answerError)));
      }
    } finally {
      sess.busy = false;
      changed();
    }
  };

  const accept = (sess: Session, message: Incoming | null): void => {
    if (session !== sess || message === null) return;
    const login = sess.rooms.get(message.roomId);
    if (login === undefined) return;
    const seen = sess.lastSeen.get(message.roomId);
    if (seen === undefined || message.at > seen) sess.lastSeen.set(message.roomId, message.at);
    if (message.mine || message.skip || message.login !== login || sess.processed.has(message.id)) return;
    const question = botQuestion(message.text, sess.settings.trigger);
    const inThread = message.tmid !== null || message.reply;
    if ((question === null && (!inThread || message.text.trim() === '')) || Date.parse(message.at) < sess.onSince || !botIsFresh(message.at, now())) return;
    sess.processed.add(message.id);
    sess.queue.push({ message, question });
    changed();
    void pump(sess);
  };

  const catchUp = async (sess: Session): Promise<void> => {
    for (const roomId of sess.rooms.keys()) {
      const seen = sess.lastSeen.get(roomId) ?? new Date(sess.onSince).toISOString();
      const fresh = new Date(now().getTime() - BOT_FRESH_MS).toISOString();
      const since = seen > fresh ? seen : fresh;
      const missed = await deps.history(sess.chat, roomId, since).catch(historyError => {
        console.error('Бот в чате:', errorText(historyError));
        return [];
      });
      for (const message of missed) accept(sess, fromHistory(message, roomId));
    }
  };

  const onState = (sess: Session, state: ChatRealtimeState): void => {
    if (session !== sess) return;
    status = state.status;
    error = state.status === 'down' ? state.error : state.status === 'live' ? null : error;
    changed();
    if (state.status === 'live') void catchUp(sess);
  };

  const syncNow = async (): Promise<void> => {
    const settings = deps.settings();
    if (!settings.on) return off(null);
    if (deps.claudeBin === null) return off(NEEDS_CLAUDE);
    if (deps.code === null) return off(NEEDS_CODE);
    const chat = await deps.chat();
    if (chat === null) return off(NEEDS_CHAT);
    const key = JSON.stringify([chat.space.origin, chat.space.userId, chat.space.token, settings.people]);
    if (session !== null && session.key === key) {
      session.settings = settings;
      return;
    }
    const onSince = session?.onSince ?? now().getTime();
    stop();
    let rooms: Map<string, string>;
    let processed: Set<string>;
    try {
      const directs = await deps.directs(chat);
      rooms = new Map(directs.filter(d => settings.people.includes(d.login)).map(d => [d.roomId, d.login]));
      processed = new Set((await deps.log.read()).map(e => e.id));
    } catch (startError) {
      status = 'down';
      error = errorText(startError);
      changed();
      return;
    }
    if (rooms.size === 0) {
      status = 'down';
      error = `Нет личной переписки с: ${settings.people.join(', ')}`;
      changed();
      return;
    }
    const sess: Session = { key, chat, settings, code: deps.code, rooms, onSince, lastSeen: new Map(), processed, queue: [], busy: false, abort: new AbortController(), realtime: null };
    session = sess;
    status = 'connecting';
    error = null;
    changed();
    sess.realtime = deps.realtime({
      origin: chat.space.origin,
      token: chat.space.token,
      roomIds: [...rooms.keys()],
      onMessage: raw => accept(sess, fromRaw(raw, chat.space.userId)),
      onState: state => onState(sess, state),
    });
  };

  return {
    sync() {
      const safe = (): Promise<void> =>
        syncNow().catch(syncError => {
          stop();
          status = 'down';
          error = errorText(syncError);
          changed();
        });
      syncing = syncing.then(safe, safe);
      return syncing;
    },
    state: () => ({ status, error, queue: session?.queue.length ?? 0, busy: session?.busy ?? false }),
    close() {
      stop();
      status = 'off';
    },
  };
}
