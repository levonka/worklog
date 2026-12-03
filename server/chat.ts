import { isRecord, isString, oneOf } from './guards.ts';

/** the personal token from Учётная запись → Токены для личного доступа, kept in the keychain under this name */
export const CHAT_TOKEN_SERVICE = 'worklog-chat-token';
const PAGE_SIZE = 100;
const STATUS_OK = 200;
const STATUS_NOT_FOUND = 404;
const STATUS_SERVER_ERROR = 500;
const REFUSED = [401, 403];
const ROOM_PATHS = ['direct', 'channel', 'group'] as const;
const isRoomPath = oneOf(ROOM_PATHS);
const ROOM_ID = /^[A-Za-z0-9]{17,}$/;
/** the chat puts the link of a quoted message in front of the text */
const QUOTE_LINK = /^(?:\s*\[ \]\([^)]*\))+/;
const POSITION_KEYS = ['title', 'jobtitle', 'position', 'должность'];
const TEAM_KEYS = ['department', 'team', 'отдел'];
const ENDPOINT_OF_ROOM_TYPE: Record<string, string> = { d: 'im', c: 'channels', p: 'groups' };
const TOKEN_REFUSED = 'Чат не принял токен: создайте новый (аватар → Учётная запись → Токены для личного доступа) и сохраните его на странице «Интеграции»';

export type ChatFetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; text(): Promise<string> }>;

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
  quotes: { author: string; text: string }[];
  files: string[];
  reply: boolean;
}

export interface ChatPerson {
  username: string;
  name: string;
  position?: string;
  team?: string;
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

async function get(space: ChatSpace, fetch: ChatFetch, path: string, label: string): Promise<Record<string, unknown>> {
  const answer = await fetch(`${space.origin}/api/v1/${path}`, { headers: { 'X-Auth-Token': space.token, 'X-User-Id': space.userId, Accept: 'application/json' } });
  if (REFUSED.includes(answer.status)) throw new Error(TOKEN_REFUSED);
  let body: unknown = null;
  try {
    body = JSON.parse(await answer.text());
  } catch {
    // an answer that is not JSON is reported by status below
  }
  const failed = answer.status === STATUS_NOT_FOUND || (isRecord(body) && body.success === false && answer.status < STATUS_SERVER_ERROR);
  if (failed) throw new Error(`В чате не найдено: ${label}`);
  if (answer.status !== STATUS_OK || !isRecord(body)) throw new Error(`Чат ответил непонятно (${answer.status})`);
  return body;
}

const query = (params: Record<string, string>): string => new URLSearchParams(params).toString();

/** the endpoint family and the query that name the conversation */
async function resolveRoom(ref: ChatRoomRef, space: ChatSpace, fetch: ChatFetch): Promise<{ endpoint: string; target: Record<string, string> }> {
  if (ref.path === 'direct' && !ROOM_ID.test(ref.name)) return { endpoint: 'im', target: { username: ref.name } };
  const lookup: Record<string, string> = ref.path === 'direct' ? { roomId: ref.name } : { roomName: ref.name };
  const info = await get(space, fetch, `rooms.info?${query(lookup)}`, ref.name);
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

function toMessage(raw: Record<string, unknown>): ChatMessage | null {
  if (!isString(raw._id) || !isString(raw.ts) || raw.t !== undefined) return null;
  const user = isRecord(raw.u) ? raw.u : {};
  const attachments = Array.isArray(raw.attachments) ? raw.attachments.filter(isRecord) : [];
  const quotes = attachments.filter(a => isString(a.message_link)).map(a => ({ author: nonBlank(a.author_name) ?? '', text: plain(isString(a.text) ? a.text : '') }));
  const fileName = isRecord(raw.file) ? nonBlank(raw.file.name) : null;
  const titles = attachments.flatMap(a => (isString(a.message_link) ? [] : [nonBlank(a.title)]));
  const files = fileName !== null ? [fileName] : titles.filter(title => title !== null);
  return {
    id: raw._id,
    at: raw.ts,
    author: nonBlank(user.name) ?? nonBlank(user.username) ?? '',
    text: plain(isString(raw.msg) ? raw.msg : ''),
    quotes,
    files,
    reply: isString(raw.tmid),
  };
}

/** a conversation back to `since` (a date from its local midnight, a timestamp strictly after it), the oldest first */
export async function fetchChatHistory(ref: ChatRoomRef, space: ChatSpace, fetch: ChatFetch, since?: string): Promise<ChatMessage[]> {
  const cutoff = since === undefined ? null : cutoffOf(since);
  const { endpoint, target } = await resolveRoom(ref, space, fetch);
  const found: ChatMessage[] = [];
  let offset = 0;
  for (;;) {
    const params = { ...target, count: String(PAGE_SIZE), offset: String(offset), sort: '{"ts":-1}' };
    const page = await get(space, fetch, `${endpoint}.messages?${query(params)}`, ref.name);
    if (!Array.isArray(page.messages) || typeof page.total !== 'number') throw new Error(`Чат ответил непонятно (${STATUS_OK})`);
    const raws = page.messages.filter(isRecord);
    for (const raw of raws) {
      const message = toMessage(raw);
      if (message !== null && isSince(message.at, cutoff)) found.push(message);
    }
    offset += page.messages.length;
    const oldest = raws.at(-1)?.ts;
    const reachedCutoff = isString(oldest) && !isSince(oldest, cutoff);
    if (page.messages.length === 0 || offset >= page.total || reachedCutoff) break;
  }
  return found.reverse();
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
      ...m.quotes.map(q => `  > ${q.author}: ${q.text}`),
      `${stamp(m.at)} ${m.reply ? '↳ ' : ''}${m.author} [${m.id}]: ${m.text}${m.files.map(file => ` [файл: ${file}]`).join('')}`,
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

/** the name, position and team from the user's profile in the chat */
export async function fetchChatPerson(username: string, space: ChatSpace, fetch: ChatFetch): Promise<ChatPerson> {
  const answer = await get(space, fetch, `users.info?${query({ username })}`, username);
  const user = isRecord(answer.user) ? answer.user : null;
  if (user === null) throw new Error(`В чате не найдено: ${username}`);
  const fields = isRecord(user.customFields) ? user.customFields : {};
  const position = customField(fields, POSITION_KEYS);
  const team = customField(fields, TEAM_KEYS);
  return {
    username,
    name: nonBlank(user.name) ?? username,
    ...(position === undefined ? {} : { position }),
    ...(team === undefined ? {} : { team }),
  };
}
