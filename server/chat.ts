import type { ChatDirect } from '../shared/model.ts';
import { isChatRoomId } from '../shared/model.ts';
import { isRecord, isString, oneOf } from './guards.ts';

/** the personal token from Учетная запись → Токены для личного доступа, kept in the keychain under this name */
export const CHAT_TOKEN_SERVICE = 'worklog-chat-token';
const PAGE_SIZE = 100;
/** the chat's own bot: its notices are no conversation */
const CHAT_BOT = 'rocket.bot';
const STATUS_OK = 200;
const STATUS_UNAUTHORIZED = 401;
const STATUS_FORBIDDEN = 403;
const STATUS_NOT_FOUND = 404;
const STATUS_TOO_MANY = 429;
const STATUS_SERVER_ERROR = 500;
const MS_IN_SECOND = 1000;
const DEFAULT_WAIT_MS = 60_000;
const MIN_WAIT_MS = 1000;
const MAX_WAIT_MS = 70_000;
const MAX_TOO_MANY = 5;
const ROOM_PATHS = ['direct', 'channel', 'group'] as const;
const isRoomPath = oneOf(ROOM_PATHS);
/** the chat puts the link of a quoted message in front of the text */
const QUOTE_LINK = /^(?:\s*\[ \]\([^)]*\))+/;
const POSITION_KEYS = ['title', 'jobtitle', 'position', 'должность'];
const TEAM_KEYS = ['department', 'team', 'отдел'];
const ENDPOINT_OF_ROOM_TYPE: Record<string, string> = { d: 'im', c: 'channels', p: 'groups' };
export const TOKEN_REFUSED = 'Чат не принял токен: создайте новый (аватар → Учетная запись → Токены для личного доступа) и сохраните его на странице «Интеграции»';

export type ChatFetch = (url: string, init: { method?: 'GET' | 'POST'; headers: Record<string, string>; body?: string }) => Promise<{ status: number; headers?: { get(name: string): string | null }; text(): Promise<string> }>;

const CHAT_TIMEOUT_MS = 30_000;

/** the real requests: no redirects, so the token goes to the chat's origin only */
export const chatFetch: ChatFetch = async (url, init) => fetch(url, { method: init.method ?? 'GET', headers: init.headers, body: init.body, redirect: 'error', signal: AbortSignal.timeout(CHAT_TIMEOUT_MS) });

export interface ChatOptions {
  /** the wait for the rate limit; tests give a recorder */
  sleep?: (ms: number) => Promise<void>;
  /** what is happening on a long read: a wait, the count of messages read */
  onProgress?: (text: string) => void;
}

/** `room` and `person` are lookups of one thing, `page` is a later page of messages: «не найдено» only for the lookups (a login in a link is looked up by its first page) */
type Target = 'room' | 'person' | 'page';

interface Session {
  space: ChatSpace;
  fetch: ChatFetch;
  options: ChatOptions;
}

export interface ChatSpace {
  origin: string;
  userId: string;
  token: string;
}

export interface ChatRoomRef {
  path: (typeof ROOM_PATHS)[number];
  name: string;
}

export interface ChatMessage {
  id: string;
  at: string;
  author: string;
  text: string;
  /** the author's login */
  login?: string;
  /** written by the user who reads */
  mine?: true;
  /** `id` — the quoted message, when its link names one; `login` from the author's avatar */
  quotes: { author: string; text: string; id?: string; login?: string; at?: string }[];
  files: string[];
  reply: boolean;
  /** the thread's first message, for an answer in a thread */
  tmid?: string;
  /** only when someone reacted: an approval is often just :+1: */
  reactions?: { emoji: string; by: string[] }[];
}

export interface ChatPerson {
  username: string;
  name: string;
  position?: string;
  team?: string;
  /** the account is switched off in the chat: as a rule, the person has left */
  inactive?: true;
}

const notAConversation = (origin: string): string => `Нужна ссылка на переписку в чате: ${origin}/direct/<id>, /channel/<имя> или /group/<имя>`;

/** the address of the user's chat server as typed: its https origin, null for anything else */
export function chatOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && url.hostname.includes('.') ? url.origin : null;
  } catch {
    return null;
  }
}

/** the conversation in a link of the user's own server: the token goes nowhere else */
export function chatRoomRef(link: string, origin: string): ChatRoomRef {
  try {
    const url = new URL(link.trim());
    const match = /^\/([a-z]+)\/([^/]+)/.exec(url.pathname);
    const path = match?.[1];
    const name = match?.[2];
    if (url.origin === origin && path !== undefined && name !== undefined && isRoomPath(path)) return { path, name: decodeURIComponent(name) };
  } catch {
    // falls through to the refusal below
  }
  throw new Error(notAConversation(origin));
}

/** the link of one message in a conversation */
export function chatMessageLink(link: string, id: string): string {
  return `${link.split(/[?#]/)[0]}?msg=${id}`;
}

const sleepFor = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** the chat's own «wait until» (epoch ms), else the seconds in its text, else a minute; from a second to one window */
function waitMs(headerReset: string | null | undefined, body: unknown): number {
  const reset = Number(headerReset);
  if (headerReset !== null && headerReset !== undefined && Number.isFinite(reset)) return Math.min(Math.max(reset - Date.now(), MIN_WAIT_MS), MAX_WAIT_MS);
  const seconds = isRecord(body) && isString(body.error) ? /(\d+)\s*seconds?/.exec(body.error)?.[1] : undefined;
  return Math.min(Math.max(seconds === undefined ? DEFAULT_WAIT_MS : Number(seconds) * MS_IN_SECOND, MIN_WAIT_MS), MAX_WAIT_MS);
}

async function get(session: Session, path: string, label: string, target: Target, body?: unknown): Promise<Record<string, unknown>> {
  const { space, fetch, options } = session;
  const headers: Record<string, string> = { 'X-Auth-Token': space.token, 'X-User-Id': space.userId, Accept: 'application/json' };
  const init = body === undefined ? { headers } : { method: 'POST' as const, headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  for (let tooMany = 1; ; tooMany += 1) {
    const answer = await fetch(`${space.origin}/api/v1/${path}`, init);
    if (answer.status === STATUS_UNAUTHORIZED) throw new Error(TOKEN_REFUSED);
    if (answer.status === STATUS_FORBIDDEN) throw new Error(target === 'person' ? `Нет доступа к профилю в чате: ${label}` : `Нет доступа к этой переписке в чате: ${label}`);
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(await answer.text());
    } catch {
      // an answer that is not JSON is reported by status below
    }
    if (answer.status === STATUS_TOO_MANY) {
      if (tooMany >= MAX_TOO_MANY) throw new Error('Чат просит подождать: слишком много запросов подряд, повторите через минуту');
      const ms = waitMs(answer.headers?.get('X-RateLimit-Reset'), parsed);
      options.onProgress?.(`Чат просит подождать ${Math.ceil(ms / MS_IN_SECOND)} с…`);
      await (options.sleep ?? sleepFor)(ms);
      continue;
    }
    const failed = answer.status === STATUS_NOT_FOUND || (isRecord(parsed) && parsed.success === false && answer.status < STATUS_SERVER_ERROR);
    if (failed && target !== 'page') throw new Error(`В чате не найдено: ${label}`);
    if (answer.status !== STATUS_OK || !isRecord(parsed) || parsed.success === false) throw new Error(`Чат ответил непонятно (${answer.status})`);
    return parsed;
  }
}

const query = (params: Record<string, string>): string => new URLSearchParams(params).toString();

/** the endpoint family and the query that name the conversation */
async function resolveRoom(ref: ChatRoomRef, session: Session): Promise<{ endpoint: string; target: Record<string, string> }> {
  if (ref.path === 'direct' && !isChatRoomId(ref.name)) return { endpoint: 'im', target: { username: ref.name } };
  const lookup: Record<string, string> = ref.path === 'direct' ? { roomId: ref.name } : { roomName: ref.name };
  const info = await get(session, `rooms.info?${query(lookup)}`, ref.name, 'room');
  const room = isRecord(info.room) ? info.room : null;
  const endpoint = room !== null && isString(room.t) ? ENDPOINT_OF_ROOM_TYPE[room.t] : undefined;
  if (room === null || !isString(room._id) || endpoint === undefined) throw new Error('Чат ответил непонятно (200)');
  return { endpoint, target: { roomId: room._id } };
}

interface Cutoff {
  from: number;
  inclusive: boolean;
}

/** a bare date counts from its local midnight, a timestamp is an exact instant that is not repeated */
function cutoffOf(since: string): Cutoff {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(since.trim());
  const date = day === null ? new Date(since) : new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
  if (Number.isNaN(date.getTime())) throw new Error(`Не разобрать дату: ${since}`);
  return { from: date.getTime(), inclusive: day !== null };
}

const isSince = (at: string, cutoff: Cutoff | null): boolean => {
  if (cutoff === null) return true;
  const time = new Date(at).getTime();
  return cutoff.inclusive ? time >= cutoff.from : time > cutoff.from;
};

/** the text without the leading links of quoted messages */
export function withoutQuotes(text: string): string {
  return text.replace(QUOTE_LINK, '').trimStart();
}

function plain(text: string): string {
  return text
    .replace(QUOTE_LINK, '')
    .split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(line => line !== '')
    .join(' / ');
}

function nonBlank(value: unknown): string | null {
  return isString(value) && value.trim() !== '' ? value.trim() : null;
}

const AVATAR = /^\/avatar\/([^/?#]+)/;

function toMessage(raw: Record<string, unknown>, userId?: string): ChatMessage | null {
  if (!isString(raw._id) || !isString(raw.ts) || raw.t !== undefined) return null;
  const user = isRecord(raw.u) ? raw.u : {};
  const attachments = Array.isArray(raw.attachments) ? raw.attachments.filter(isRecord) : [];
  const quotes = attachments.flatMap(a => {
    if (!isString(a.message_link)) return [];
    const id = chatMessageId(a.message_link);
    const login = isString(a.author_icon) ? AVATAR.exec(a.author_icon)?.[1] : undefined;
    return [
      {
        author: nonBlank(a.author_name) ?? '',
        text: plain(isString(a.text) ? a.text : ''),
        ...(id === null ? {} : { id }),
        ...(login === undefined ? {} : { login: decodeURIComponent(login) }),
        ...(isString(a.ts) ? { at: a.ts } : {}),
      },
    ];
  });
  const fileName = isRecord(raw.file) ? nonBlank(raw.file.name) : null;
  const titles = attachments.flatMap(a => (isString(a.message_link) ? [] : [nonBlank(a.title)]));
  const files = fileName !== null ? [fileName] : titles.filter(title => title !== null);
  const reactions = isRecord(raw.reactions)
    ? Object.entries(raw.reactions).flatMap(([emoji, value]) => {
        const by = isRecord(value) && Array.isArray(value.usernames) ? value.usernames.filter(isString) : [];
        return by.length === 0 ? [] : [{ emoji, by }];
      })
    : [];
  return {
    ...(reactions.length === 0 ? {} : { reactions }),
    id: raw._id,
    at: raw.ts,
    author: nonBlank(user.name) ?? nonBlank(user.username) ?? '',
    ...(isString(user.username) ? { login: user.username } : {}),
    ...(userId !== undefined && user._id === userId ? { mine: true } : {}),
    text: plain(isString(raw.msg) ? raw.msg : ''),
    quotes,
    files,
    reply: isString(raw.tmid),
    ...(isString(raw.tmid) ? { tmid: raw.tmid } : {}),
  };
}

/** a conversation back to `since` (a date from its local midnight, a timestamp strictly after it), the oldest first */
export async function fetchChatHistory(ref: ChatRoomRef, space: ChatSpace, fetch: ChatFetch, since?: string, options: ChatOptions = {}): Promise<ChatMessage[]> {
  const cutoff = since === undefined ? null : cutoffOf(since);
  const session = { space, fetch, options };
  const { endpoint, target } = await resolveRoom(ref, session);
  const found: ChatMessage[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (let pages = 1; ; pages += 1) {
    const params = { ...target, count: String(PAGE_SIZE), offset: String(offset), sort: '{"ts":-1}' };
    const page = await get(session, `${endpoint}.messages?${query(params)}`, ref.name, offset === 0 && 'username' in target ? 'room' : 'page');
    if (!Array.isArray(page.messages) || typeof page.total !== 'number') throw new Error(`Чат ответил непонятно (${STATUS_OK})`);
    const raws = page.messages.filter(isRecord);
    for (const raw of raws) {
      const message = toMessage(raw, space.userId);
      // new messages during a wait shift the offsets: a message can come twice
      if (message === null || seen.has(message.id)) continue;
      seen.add(message.id);
      if (isSince(message.at, cutoff)) found.push(message);
    }
    if (pages > 1) options.onProgress?.(`Прочитано сообщений: ${found.length}`);
    offset += page.messages.length;
    const oldest = raws.at(-1)?.ts;
    const reachedCutoff = isString(oldest) && !isSince(oldest, cutoff);
    if (page.messages.length === 0 || offset >= page.total || reachedCutoff) break;
  }
  return found.reverse();
}

/** the message a link points at (`…?msg=<id>`), null for a link to the whole conversation */
export function chatMessageId(link: string): string | null {
  try {
    const id = new URL(link.trim()).searchParams.get('msg')?.trim();
    return id ? id : null;
  } catch {
    return null;
  }
}

async function rawMessage(session: Session, id: string): Promise<Record<string, unknown>> {
  const answer = await get(session, `chat.getMessage?${query({ msgId: id })}`, id, 'room');
  if (!isRecord(answer.message)) throw new Error(`Чат ответил непонятно (${STATUS_OK})`);
  return answer.message;
}

/** the thread of a message: its first message and every answer, the oldest first; a message outside a thread comes alone */
export async function fetchChatThread(messageId: string, space: ChatSpace, fetch: ChatFetch, since?: string, options: ChatOptions = {}): Promise<ChatMessage[]> {
  const cutoff = since === undefined ? null : cutoffOf(since);
  const session = { space, fetch, options };
  const pointed = await rawMessage(session, messageId);
  const root = isString(pointed.tmid) ? await rawMessage(session, pointed.tmid) : pointed;
  const found = new Map<string, ChatMessage>();
  const keep = (raw: Record<string, unknown>): void => {
    const message = toMessage(raw, space.userId);
    if (message !== null && isSince(message.at, cutoff)) found.set(message.id, message);
  };
  keep(root);
  const hasAnswers = typeof root.tcount === 'number' && root.tcount > 0;
  for (let offset = 0; hasAnswers && isString(root._id); ) {
    const params = { tmid: root._id, count: String(PAGE_SIZE), offset: String(offset), sort: '{"ts":1}' };
    const page = await get(session, `chat.getThreadMessages?${query(params)}`, messageId, 'page');
    if (!Array.isArray(page.messages)) throw new Error(`Чат ответил непонятно (${STATUS_OK})`);
    page.messages.filter(isRecord).forEach(keep);
    offset += page.messages.length;
    const done = page.messages.length === 0 || (typeof page.total === 'number' ? offset >= page.total : page.messages.length < PAGE_SIZE);
    if (done) break;
  }
  return [...found.values()].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
}

const two = (n: number): string => String(n).padStart(2, '0');

function stamp(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** the lines of the history file */
export function chatLines(messages: ChatMessage[]): string {
  return messages
    .flatMap(m => [
      ...m.quotes.map(q => `  > ${q.at === undefined ? '' : `${stamp(q.at)} `}${q.author}${q.id === undefined ? '' : ` [${q.id}]`}: ${q.text}`),
      `${stamp(m.at)} ${m.reply ? '↳ ' : ''}${m.author} [${m.id}]: ${m.text}${m.files.map(file => ` [файл: ${file}]`).join('')}${(m.reactions ?? []).map(r => ` [реакция ${r.emoji} ${r.by.join(', ')}]`).join('')}`,
    ])
    .join('\n');
}

function customField(fields: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    for (const [name, value] of Object.entries(fields)) {
      const text = name.toLowerCase() === key ? nonBlank(value) : null;
      if (text !== null) return text;
    }
  }
  return undefined;
}

const LATIN_OF: Record<string, string> = {
  а: 'a', б: 'b', в: 'v|w', г: 'g', д: 'd', е: 'e|ye|je', ё: 'e|yo|jo|io', ж: 'zh|j|z', з: 'z', и: 'i|y', й: 'i|y|j|', к: 'k|c', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u',
  ф: 'f', х: 'h|kh|x', ц: 'ts|c|tz', ч: 'ch', ш: 'sh', щ: 'shch|sch|sh', ъ: "'|", ы: 'y|i', ь: "'|y|", э: 'e', ю: 'yu|iu|ju|u', я: 'ya|ia|ja|a',
};

/** a Cyrillic word against a Latin login part, allowing the usual transliterations */
function spellsAs(word: string, latin: string): boolean {
  const letters = [...word.toLowerCase()];
  if (letters.some(letter => LATIN_OF[letter] === undefined)) return false;
  return new RegExp(`^${letters.map(letter => `(?:${LATIN_OF[letter]})`).join('')}$`).test(latin.toLowerCase());
}

/** «Фамилия Имя» from the chat as «Имя Фамилия», when the login is the first word and initials: `smirnov_ol`, not `anna.l` */
export function chatPersonName(name: string, login: string): string {
  const words = name.trim().split(/\s+/);
  const [base, rest] = login.split(/[._]/, 2);
  if (words.length !== 2 || base === undefined || rest === undefined || !/^[a-z]{2,3}$/i.test(rest) || !spellsAs(words[0], base) || spellsAs(words[1], base)) return name;
  return `${words[1]} ${words[0]}`;
}

/** the name, position and team from the user's profile in the chat */
export async function fetchChatPerson(username: string, space: ChatSpace, fetch: ChatFetch, options: ChatOptions = {}): Promise<ChatPerson> {
  const answer = await get({ space, fetch, options }, `users.info?${query({ username })}`, username, 'person');
  const user = isRecord(answer.user) ? answer.user : null;
  if (user === null) throw new Error(`В чате не найдено: ${username}`);
  const fields = isRecord(user.customFields) ? user.customFields : {};
  const position = customField(fields, POSITION_KEYS);
  const team = customField(fields, TEAM_KEYS);
  return {
    username,
    name: chatPersonName(nonBlank(user.name) ?? username, username),
    ...(position === undefined ? {} : { position }),
    ...(team === undefined ? {} : { team }),
    ...(user.active === false ? { inactive: true } : {}),
  };
}


/** the user's own direct conversations with one other person that have messages, the latest first */
export async function fetchChatDirects(space: ChatSpace, fetch: ChatFetch, options: ChatOptions = {}): Promise<ChatDirect[]> {
  const session = { space, fetch, options };
  const me = await get(session, 'me', 'свой профиль', 'person');
  if (!isString(me.username)) throw new Error(`Чат ответил непонятно (${STATUS_OK})`);
  const found: ChatDirect[] = [];
  for (let offset = 0; ; ) {
    const page = await get(session, `im.list?${query({ count: String(PAGE_SIZE), offset: String(offset) })}`, 'личные переписки', 'page');
    if (!Array.isArray(page.ims) || typeof page.total !== 'number') throw new Error(`Чат ответил непонятно (${STATUS_OK})`);
    for (const raw of page.ims.filter(isRecord)) {
      const logins = Array.isArray(raw.usernames) ? raw.usernames.filter(isString) : [];
      const others = logins.filter(login => login !== me.username);
      const login = logins.length === 2 && others.length === 1 ? others[0] : undefined;
      const messages = typeof raw.msgs === 'number' ? raw.msgs : 0;
      if (!isString(raw._id) || login === undefined || login === CHAT_BOT || messages === 0) continue;
      found.push({ roomId: raw._id, login, messages, ...(isString(raw.lm) ? { lastAt: raw.lm } : {}) });
    }
    offset += page.ims.length;
    if (page.ims.length === 0 || offset >= page.total) break;
  }
  return found.sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? ''));
}

/** a message into a conversation, as an answer in the thread `tmid`; the id of the sent message */
export async function postChatMessage(space: ChatSpace, fetch: ChatFetch, message: { roomId: string; text: string; tmid: string }, options: ChatOptions = {}): Promise<string> {
  const answer = await get({ space, fetch, options }, 'chat.sendMessage', 'отправка сообщения', 'page', { message: { rid: message.roomId, msg: message.text, tmid: message.tmid } });
  const sent = isRecord(answer.message) ? answer.message._id : undefined;
  if (!isString(sent)) throw new Error(`Чат ответил непонятно (${STATUS_OK})`);
  return sent;
}

/** the chat may refuse an edit or delete after some minutes: the caller falls back to a new message */
export async function updateChatMessage(space: ChatSpace, fetch: ChatFetch, message: { roomId: string; msgId: string; text: string }, options: ChatOptions = {}): Promise<void> {
  await get({ space, fetch, options }, 'chat.update', 'правка сообщения', 'page', { roomId: message.roomId, msgId: message.msgId, text: message.text });
}

export async function deleteChatMessage(space: ChatSpace, fetch: ChatFetch, message: { roomId: string; msgId: string }, options: ChatOptions = {}): Promise<void> {
  await get({ space, fetch, options }, 'chat.delete', 'удаление сообщения', 'page', { roomId: message.roomId, msgId: message.msgId, asUser: true });
}

/** everyone who wrote or was quoted, by login, the user left out, names as «Имя Фамилия» */
export function chatPeople(messages: readonly ChatMessage[]): { login: string; name: string }[] {
  const mine = new Set(messages.flatMap(m => (m.mine && m.login !== undefined ? [m.login] : [])));
  const people = new Map<string, string>();
  const add = (login: string | undefined, name: string): void => {
    if (login !== undefined && !mine.has(login) && !people.has(login)) people.set(login, chatPersonName(name || login, login));
  };
  for (const m of messages) {
    if (!m.mine) add(m.login, m.author);
    for (const q of m.quotes) add(q.login, q.author);
  }
  return [...people].map(([login, name]) => ({ login, name }));
}

/** the login of the one chat user whose name has `term`; several or none is an error naming them */
export async function findChatLogin(term: string, space: ChatSpace, fetch: ChatFetch, options: ChatOptions = {}): Promise<string> {
  const answer = await get({ space, fetch, options }, `users.autocomplete?${query({ selector: JSON.stringify({ term }) })}`, term, 'person');
  const items = Array.isArray(answer.items) ? answer.items.filter(isRecord).flatMap(u => (isString(u.username) ? [{ login: u.username, name: nonBlank(u.name) ?? u.username }] : [])) : [];
  const [only] = items;
  if (items.length === 1) return only.login;
  if (items.length === 0) throw new Error(`В чате не найдено: ${term}`);
  throw new Error(`В чате несколько: ${items.map(u => `${u.login} ${u.name}`).join('; ')} — укажите логин`);
}
