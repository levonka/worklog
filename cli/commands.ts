import { statSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { Agreement, Call, CallFrame, CallTopic, Colleague, ColleagueHistoryEntry, Direction, EventSource, LinkKind, Note, NoteFile, NoteUrl, Profile, RepeatRule, Status, Todo, WorklogState } from '../shared/model.ts';
import {
  activeRuns,
  runExitFailure,
  noteStale,
  noteStaleText,
  noteVerifiedAt,
  chatDirectName,
  directColleague,
  isDirectUnread,
  MAX_CALL_FRAMES,
  callMatches,
  formatPromiseLine,
  formatTimecode,
  formatTranscript,
  talkTranscript,
  transcriptLines,
  transcriptParagraphs,
  formatTopicLine,
  isCallUnread,
  parsePromiseLine,
  parseTimecode,
  parseTopicLine,
  BOARD_STATUSES,
  LINK_KINDS,
  STATUS_ALIASES,
  STATUS_LABELS,
  compareText,
  directionBranch,
  directionStage,
  templateBranch,
  fileLabel,
  isJiraLed,
  localDate,
  localStamp,
  markOf,
  noteLinkLines,
  noteMatches,
  parseNoteLink,
  parseRepeatDays,
  profileQuickLinks,
  repeatLabel,
  statusFromAlias,
  withScheme,
  isExample,
  PROFILE_VERSION,
  EMPTY_FOCUS,
  focusClock,
  focusLeftMs,
  focusTodo,
  BIRTHDAY_MONTHS_IN,
  birthdayMark,
  birthdayMonth,
  colleagueHistory,
  colleagueMatches,
  parseMentions,
  renderMentions,
  sortColleagues,
  todoWhen,
} from '../shared/model.ts';
import { missingFiles } from '../server/code-files.ts';
import { initDataRepo } from '../server/data-git.ts';
import type { SnapshotPlace } from '../server/data-snapshot.ts';
import { dataSnapshotsFor } from '../server/data-snapshot.ts';
import { fetchProfile } from '../server/profile-source.ts';
import { profileFromText } from '../server/profile.ts';
import type { MatchedTab } from '../server/chrome-tabs.ts';
import { matchTabs, readChromeTabs } from '../server/chrome-tabs.ts';
import { resolveDirection } from '../server/resolve.ts';
import { resolveColleague } from '../server/resolve-colleague.ts';
import type { TranscribeConfig, TranscribeRunner } from '../server/transcribe.ts';
import { TRANSCRIBE_NOT_SET, spawnRunner, transcribe } from '../server/transcribe.ts';
import type { TalkFetch } from '../server/talk.ts';
import { fetchTalkRecording, TALK_TOKEN_SERVICE, talkRecordingRef } from '../server/talk.ts';
import type { ChatFetch, ChatSpace } from '../server/chat.ts';
import { CHAT_TOKEN_SERVICE, chatFetch, chatLines, chatPeople, chatMessageId, chatMessageLink, chatRoomRef, fetchChatDirects, findChatLogin, fetchChatHistory, fetchChatPerson, fetchChatThread } from '../server/chat.ts';
import { isErrorCode } from '../server/fs-utils.ts';
import type { CallPatch, NewCallPromise } from '../server/store.ts';
import { NotFoundError, Store } from '../server/store.ts';
import { findFrameCandidates, importFrame } from '../server/call-frames.ts';
import { recordMigration } from '../server/migration.ts';
import { SETUP_USAGES } from './setup-commands.ts';

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** how snapshots of the data are kept: git commits (the default) or, in the program, copies in `snapshotsDir` */
export type Env = EnvFields & SnapshotPlace;

interface EnvFields {
  dataDir: string;
  chromeDir?: string;
  /** the repository note file paths are relative to */
  codeRoot?: string;
  /** false: git would ask to install the developer tools; by default always true */
  gitReady?: () => Promise<boolean>;
  profile?: Profile | null;
  envFile?: string;
  profilePath?: string;
  profileSource?: string;
  gitlabUser?: string;
  transcribe?: TranscribeConfig;
  /** runs ffmpeg and whisper; tests give a recorder */
  transcribeRun?: TranscribeRunner;
  /** the secret store; without it the personal key and token are not found */
  readSecret?: (service: string) => Promise<string | null>;
  /** Kontur Talk over the network and the personal key from the secret store; tests give fakes */
  talkFetch?: TalkFetch;
  talkToken?: () => Promise<string | null>;
  talkOrigin?: string | null;
  talkService?: string;
  /** Rocket.Chat over the network, the user id and the personal token from the secret store; tests give fakes */
  chatFetch?: ChatFetch;
  chatToken?: () => Promise<string | null>;
  chatOrigin?: string | null;
  chatUser?: string | null;
  chatService?: string;
  /** the wait for the chat's rate limit and what is said while waiting; tests give a recorder, the default says it on stderr */
  chatSleep?: (ms: number) => Promise<void>;
  chatProgress?: (text: string) => void;
}

type Handler = (args: string[], store: Store, env: Env) => Promise<string>;

const EXIT_ERROR = 1;
const EXIT_USAGE = 2;
/** `profile check`: the saved profile is older than this Worklog reads — the self-update fetches a new one */
const EXIT_PROFILE_OLD = 3;
const RECENT_EVENTS = 10;
const CLI_SOURCES = ['manual', 'claude'] as const satisfies readonly EventSource[];
const SEPARATOR = ' · ';

const USAGES = {
  state: 'state [--json]',
  'dir add': 'dir add <title> [--status S] [--ticket KEY]... [--waiting WHO]',
  'dir show': 'dir show <ref> [--json]',
  'dir status': 'dir status <ref> <status> [--waiting WHO]',
  'dir unmark': 'dir unmark <ref>',
  'dir done-at': 'dir done-at <ref> <YYYY-MM-DD>',
  'dir rename': 'dir rename <ref> <title>',
  'dir branch': 'dir branch <ref> <name>|--reset',
  'dir rm': 'dir rm <ref>',
  'dir merge': 'dir merge <ref> <into-ref>',
  event: 'event <ref> <text> [--source manual|claude]',
  'ticket add': 'ticket add <ref> <KEY>',
  'ticket rm': 'ticket rm <ref> <KEY>',
  'link add': 'link add <ref> <url> [--title T] [--kind K] [--desc TEXT]',
  'link desc': 'link desc <ref> <url> <text>',
  'link rm': 'link rm <ref> <url>',
  'todo add': 'todo add <text> [--dir REF] [--from WHO] [--due YYYY-MM-DD [--on-day]] [--time HH:MM] [--link URL] [--call ID] [--note TEXT]',
  'todo edit': 'todo edit <id> [--time HH:MM | --no-time] [--link URL | --no-link] [--note TEXT | --no-note] [--background | --no-background] [--call ID | --no-call] [--on-day | --no-on-day]',
  'todo done': 'todo done <id>',
  'todo rm': 'todo rm <id>',
  'todo undo': 'todo undo <id>',
  'todo list': 'todo list [--json]',
  'repeat add': 'repeat add <text> --every day|weekdays|mon,…,sun [--dir REF] [--from WHO] [--time HH:MM] [--link URL]',
  'repeat edit': 'repeat edit <id> [--time HH:MM | --no-time] [--link URL | --no-link]',
  'repeat list': 'repeat list [--json]',
  'repeat rm': 'repeat rm <id>',
  'quicklink add': 'quicklink add <groupTitle> <title> <url> [--desc TEXT]',
  'quicklink desc': 'quicklink desc <groupTitle> <url> <text>',
  'quicklink rm': 'quicklink rm <groupTitle> <url>',
  'quicklink group-rm': 'quicklink group-rm <groupTitle>',
  'quicklink import': 'quicklink import',
  tabs: 'tabs [--json]',
  'note add': 'note add <title> [--body TEXT] [--dir REF]... [--link PATH[:LINE]|URL [TITLE]]...',
  'note edit': 'note edit <note> [--title T] [--body TEXT] [--dir REF]... [--link L]... [--no-dirs] [--no-links] [--verified]',
  'note show': 'note show <note> [--json]',
  'note list': 'note list [--dir REF] [--search Q] [--json]',
  'note rm': 'note rm <note>',
  'note check': 'note check',
  'colleague add': 'colleague add <name> [--position T] [--team T] [--area A]... [--contact T] [--birthday MM|MM-DD|YYYY-MM-DD] [--note T] [--chat URL] [--from-chat LOGIN]',
  'colleague edit':
    'colleague edit <ref> [--name T] [--position T|--no-position] [--team T|--no-team] [--area A]... [--area-add A]... [--no-areas] [--contact T|--no-contact] [--birthday D|--no-birthday] [--note T|--note-append T|--no-note] [--chat URL|--no-chat] [--from-chat LOGIN] [--archive|--unarchive]',
  'colleague show': 'colleague show <ref> [--json]',
  'colleague list': 'colleague list [--search Q] [--json]',
  'colleague rm': 'colleague rm <ref>',
  'agreement add': 'agreement add <text> --with REF... [--date YYYY-MM-DD] [--dir REF] [--link URL]',
  'agreement list': 'agreement list [--with REF] [--dir REF] [--search Q] [--json]',
  'agreement edit': 'agreement edit <id> [--text T] [--with REF]... [--date YYYY-MM-DD] [--dir REF|--no-dir] [--link URL|--no-link]',
  'agreement rm': 'agreement rm <id>',
  'call add':
    'call add [--with REF]... [--guest NAME]... --at "YYYY-MM-DD HH:MM" [--duration MIN] [--title T] [--absent] [--dir REF]... [--summary T] [--for-me T]... [--topic "[мм:сс] Заголовок — текст"]... [--promise "@Имя: что"]... [--outcome T]... [--open T]... [--next T]... [--recording FILE] [--frame "FILE[@мм:сс] подпись"]... [--transcript FILE]',
  'call edit':
    'call edit <id> [флаги call add] [--attended] [--no-title] [--no-dir] [--no-guest] [--no-for-me] [--no-topic] [--no-promise] [--no-outcome] [--no-open] [--no-next] [--no-recording] [--no-frame] [--read | --unread] [--promise-done N]... [--promise-undo N]...',
  'call show': 'call show <id> [--transcript] [--json]',
  'call list': 'call list [--search Q] [--unread] [--promises] [--json]',
  'call frames': 'call frames <video> [--json]',
  'call rm': 'call rm <id>',
  'call transcribe': 'call transcribe <video> [--json]',
  'call talk': 'call talk <ссылка на запись Толка> [--json]',
  'chat history': 'chat history <ссылка на переписку|ссылка на сообщение (тред)|коллега> [--since YYYY-MM-DD] [--mark-read] [--json]',
  'chat list': 'chat list [--json]',
  'chat unread': 'chat unread [--mark-read] [--json]',
  'agent list': 'agent list [--json]',
  'agent done': 'agent done <id> [--failed T]',
  'agent exit': 'agent exit <id> <код выхода агента>',
  'profile fetch': 'profile fetch <source> [--from FILE]',
  'profile update': 'profile update',
  'profile check': 'profile check',
  'data init': 'data init',
  'data commit': 'data commit [--message T]',
  'migration done': 'migration done <путь к клону>',
} as const;

type CommandName = keyof typeof USAGES;

const USAGE = `Использование:
${[...Object.values(USAGES), ...Object.values(SETUP_USAGES)]
  .map(usage => `  worklog ${usage}`)
  .join('\n')}
Статусы: ${Object.keys(STATUS_ALIASES).join(', ')}`;

const DASH_HINT = 'Текст, начинающийся с «-», передайте после --: worklog event <ref> -- "-5 багов"';

class UsageError extends Error {}
class ProfileTooOld extends Error {}

const COMMANDS: Record<string, Record<string, Handler> | Handler> = {
  state: stateCommand,
  dir: { add: dirAdd, show: dirShow, status: dirStatus, unmark: dirUnmark, 'done-at': dirDoneAt, rename: dirRename, branch: dirBranch, rm: dirRm, merge: dirMerge },
  event: eventCommand,
  ticket: { add: ticketAdd, rm: ticketRm },
  link: { add: linkAdd, desc: linkDesc, rm: linkRm },
  todo: { add: todoAdd, edit: todoEdit, done: todoDone, undo: todoUndo, rm: todoRm, list: todoList },
  repeat: { add: repeatAdd, edit: repeatEdit, list: repeatList, rm: repeatRm },
  quicklink: { add: quicklinkAdd, desc: quicklinkDesc, rm: quicklinkRm, 'group-rm': quicklinkGroupRm, import: quicklinkImport },
  note: { add: noteAdd, edit: noteEdit, show: noteShow, list: noteList, rm: noteRm, check: noteCheck },
  tabs: tabsCommand,
  agent: { list: agentList, done: agentDone, exit: agentExit },
  colleague: { add: colleagueAdd, edit: colleagueEdit, show: colleagueShow, list: colleagueList, rm: colleagueRm },
  agreement: { add: agreementAdd, list: agreementList, edit: agreementEdit, rm: agreementRm },
  call: { add: callAdd, edit: callEdit, show: callShow, list: callList, rm: callRm, frames: callFrames, transcribe: callTranscribe, talk: callTalk },
  profile: { fetch: profileFetch, update: profileUpdate, check: profileCheck },
  chat: { history: chatHistory, list: chatList, unread: chatUnread },
  data: { init: dataInit, commit: dataCommit },
  migration: { done: migrationDone },
};

export async function runCli(argv: string[], env: Env): Promise<CliResult> {
  try {
    const [command, ...rest] = argv;
    const entry = command === undefined ? undefined : Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
    if (entry === undefined) throw new UsageError(command === undefined ? 'Не указана команда' : `Неизвестная команда: ${command}`);

    let handler: Handler;
    let args: string[];
    if (typeof entry === 'function') {
      handler = entry;
      args = rest;
    } else {
      const [sub, ...subRest] = rest;
      const found = sub === undefined || !Object.hasOwn(entry, sub) ? undefined : entry[sub];
      if (found === undefined) throw new UsageError(`Неизвестная подкоманда: ${command} ${sub ?? ''}`.trimEnd());
      handler = found;
      args = subRest;
    }

    const store = new Store(env.dataDir, { profile: env.profile ?? null });
    const raw = await handler(args, store, env);
    // mentions come out as `@Полное Имя`, the form every command takes back
    const stdout = raw.includes('@[') ? renderMentions(raw, (await store.read()).colleagues, 'at') : raw;
    return { code: 0, stdout: stdout === '' ? '' : `${stdout}\n`, stderr: '' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof UsageError) return { code: EXIT_USAGE, stdout: '', stderr: `${message}\n${USAGE}\n` };
    if (error instanceof ProfileTooOld) return { code: EXIT_PROFILE_OLD, stdout: '', stderr: `${message}\n` };
    if (isErrorCode(error, 'ERR_PARSE_ARGS_UNKNOWN_OPTION')) return { code: EXIT_ERROR, stdout: '', stderr: `${message}\n${DASH_HINT}\n` };
    return { code: EXIT_ERROR, stdout: '', stderr: `${message}\n` };
  }
}

function positionalsOf(positionals: string[], command: CommandName): string[] {
  const usage = USAGES[command];
  const count = (usage.replace(/\[[^\]]*\]/g, '').match(/<[^>]+>/g) ?? []).length;
  if (positionals.length !== count) throw new Error(`Использование: worklog ${usage}`);
  return positionals;
}

async function directionFor(store: Store, ref: string): Promise<Direction> {
  return resolveDirection((await store.read()).directions, ref);
}

/** `@Полное Имя` in the text → a mention; a name no colleague has is an error */
function withMentions(state: WorklogState, text: string): string;
function withMentions(state: WorklogState, text: string | undefined): string | undefined;
function withMentions(state: WorklogState, text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const parsed = parseMentions(text, state.colleagues);
  if ('error' in parsed) throw new Error(parsed.error);
  return parsed.text;
}

function parseStatus(raw: string): Status {
  const status = statusFromAlias(raw);
  if (!status) throw new Error(`Неизвестный статус: ${raw}. Допустимо: ${Object.keys(STATUS_ALIASES).join(', ')}`);
  return status;
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function formatAt(iso: string): string {
  const d = new Date(iso);
  return `${localDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function openTodos(state: WorklogState, directionId: string): Todo[] {
  return state.todos.filter(t => !t.done && t.directionId === directionId);
}

function byOrder(directions: Direction[], status: Direction['status']): Direction[] {
  return directions.filter(d => d.status === status).sort((a, b) => a.order - b.order);
}

function stateLine(direction: Direction, state: WorklogState): string {
  const parts = [direction.title];
  if (direction.tickets.length > 0) parts.push(direction.tickets.map(t => t.key).join(' '));
  if (direction.waitingFor) parts.push(`жду: ${direction.waitingFor}`);
  if (markOf(direction.status) !== null) parts.push(`этап: ${STATUS_LABELS[directionStage(direction)]}`);
  const todos = openTodos(state, direction.id).length;
  if (todos > 0) parts.push(`дел: ${todos}`);
  if (isExample(direction)) parts.push('пример');
  return `  ${parts.join(SEPARATOR)}`;
}

function todoLine(todo: Todo, state: WorklogState): string {
  const direction = state.directions.find(d => d.id === todo.directionId);
  const parts = [todo.text];
  if (direction) parts.push(direction.title);
  if (todo.requestedBy) parts.push(`от ${todo.requestedBy}`);
  if (todo.due) parts.push(todo.onDay ? `в день ${todo.due}` : `до ${todo.due}`);
  if (todo.time) parts.push(`в ${todo.time}`);
  if (todo.note) parts.push('≡');
  if (todo.backgroundSince && !todo.done) parts.push('⟳ на фоне');
  const rule = state.repeats.find(r => r.id === todo.repeatId);
  if (rule) parts.push(`↻ ${repeatLabel(rule.days)}`);
  if (todo.url) parts.push(todo.url);
  return parts.join(SEPARATOR);
}

const LINK_TIME_OPTIONS = {
  time: { type: 'string' },
  'no-time': { type: 'boolean' },
  link: { type: 'string' },
  'no-link': { type: 'boolean' },
} as const;

const TODO_EDIT_OPTIONS = {
  ...LINK_TIME_OPTIONS,
  note: { type: 'string' },
  'no-note': { type: 'boolean' },
  background: { type: 'boolean' },
  'no-background': { type: 'boolean' },
  call: { type: 'string' },
  'no-call': { type: 'boolean' },
  'on-day': { type: 'boolean' },
  'no-on-day': { type: 'boolean' },
} as const;

/** `--x VALUE` sets, `--no-x` removes, neither leaves it as it is */
function linkTimePatch(values: { time?: string; 'no-time'?: boolean; link?: string; 'no-link'?: boolean }, command: CommandName): { url?: string | null; time?: string | null } {
  if ((values.time !== undefined && values['no-time']) || (values.link !== undefined && values['no-link'])) {
    throw new Error(`Нельзя одновременно задать и убрать одно поле. Использование: worklog ${USAGES[command]}`);
  }
  const patch: { url?: string | null; time?: string | null } = {};
  if (values.time !== undefined) patch.time = values.time;
  if (values['no-time']) patch.time = null;
  if (values.link !== undefined) patch.url = values.link;
  if (values['no-link']) patch.url = null;
  if (Object.keys(patch).length === 0) throw new Error(`Нечего менять. Использование: worklog ${USAGES[command]}`);
  return patch;
}

function todoEditPatch(values: { time?: string; 'no-time'?: boolean; link?: string; 'no-link'?: boolean; note?: string; 'no-note'?: boolean }): { url?: string | null; time?: string | null; note?: string | null } {
  if (values.note !== undefined && values['no-note']) {
    throw new Error(`Нельзя одновременно задать и убрать одно поле. Использование: worklog ${USAGES['todo edit']}`);
  }
  const note = values.note !== undefined ? values.note : values['no-note'] ? null : undefined;
  if (note === undefined) return linkTimePatch(values, 'todo edit');
  const onlyNote = values.time === undefined && !values['no-time'] && values.link === undefined && !values['no-link'];
  return onlyNote ? { note } : { ...linkTimePatch(values, 'todo edit'), note };
}

function backgroundPatch(values: { background?: boolean; 'no-background'?: boolean }): { background?: boolean } {
  if (values.background && values['no-background']) {
    throw new Error(`Нельзя одновременно задать и убрать одно поле. Использование: worklog ${USAGES['todo edit']}`);
  }
  if (values.background) return { background: true };
  return values['no-background'] ? { background: false } : {};
}

/** «Сейчас: дело · помидор 18:30» while a todo is current */
function focusLine(state: WorklogState, now: Date): string | null {
  const focus = state.focus ?? EMPTY_FOCUS;
  const todo = focusTodo(focus, state.todos);
  const current = focus.current;
  if (todo === undefined || current === null) return null;
  const left = focusClock(focusLeftMs(current, now));
  const phase =
    current.phase === 'idle'
      ? `ждёт помидора ${current.round}`
      : current.phase === 'break'
        ? `перерыв ${left}`
        : current.pausedMs === undefined
          ? `помидор ${left}`
          : `на паузе ${left}`;
  return `Сейчас: ${todo.text} · ${phase}`;
}

async function stateCommand(args: string[], store: Store): Promise<string> {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } }, strict: true });
  await store.applyRepeats();
  await store.advanceFocus();
  const state = await store.read();
  if (values.json) return json(state);

  const lines: string[] = [];
  const now = focusLine(state, new Date());
  if (now !== null) lines.push(now);
  for (const status of BOARD_STATUSES) {
    const column = byOrder(state.directions, status);
    if (column.length === 0) continue;
    lines.push(`● ${STATUS_LABELS[status]} (${column.length})`, ...column.map(d => stateLine(d, state)));
  }
  const parked = byOrder(state.directions, 'parked');
  if (parked.length > 0) lines.push(`${STATUS_LABELS.parked} (${parked.length})`, ...parked.map(d => stateLine(d, state)));
  const todos = state.todos.filter(t => !t.done);
  if (todos.length > 0) lines.push(`Дела (${todos.length})`, ...todos.map(t => `  ${t.id}  ${todoLine(t, state)}`));
  return lines.length > 0 ? lines.join('\n') : 'Направлений и дел нет';
}

async function dirAdd(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({
    args,
    options: { status: { type: 'string' }, ticket: { type: 'string', multiple: true }, waiting: { type: 'string' } },
    allowPositionals: true,
    strict: true,
  });
  const [title] = positionalsOf(positionals, 'dir add');
  const status = values.status === undefined ? undefined : parseStatus(values.status);
  const waitingFor = withMentions(await store.read(), values.waiting);
  const direction = await store.createDirection({ title, status, ticketKeys: values.ticket, waitingFor });
  return direction.id;
}

async function dirShow(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  const [ref] = positionalsOf(positionals, 'dir show');
  const state = await store.read();
  const direction = resolveDirection(state.directions, ref);
  const todos = state.todos.filter(t => t.directionId === direction.id);
  if (values.json) return json({ direction, todos, notes: state.notes.filter(n => n.directionIds.includes(direction.id)) });

  const status = direction.waitingFor ? `${STATUS_LABELS[direction.status]}${SEPARATOR}${direction.waitingFor}` : STATUS_LABELS[direction.status];
  const stage = `${STATUS_LABELS[directionStage(direction)]} (${isJiraLed(direction) ? 'Jira' : 'вручную'})`;
  const lines = [direction.title, `id: ${direction.id}`, `Статус: ${status}`, `Этап: ${stage}`];
  const branch = directionBranch(direction, store.profile);
  if (branch !== null) lines.push(`Ветка: ${branch}${direction.branch === undefined ? ' (по шаблону)' : ''}`);
  if (direction.tickets.length > 0) lines.push('Тикеты:', ...direction.tickets.map(t => `  ${t.key}${SEPARATOR}${t.url}`));
  if (direction.links.length > 0) {
    lines.push('Ссылки:');
    for (const l of direction.links) {
      lines.push(`  ${l.title}${SEPARATOR}${l.url}${SEPARATOR}${l.kind}`);
      if (l.description !== undefined) lines.push(...l.description.split('\n').map(line => `    ${line}`));
    }
  }
  const notes = state.notes.filter(n => n.directionIds.includes(direction.id));
  if (notes.length > 0) lines.push('Заметки (note show <id>):', ...notes.map(n => `  ${n.id}  ${n.title}`));
  if (todos.length > 0) lines.push('Дела:', ...todos.map(t => `  [${t.done ? 'x' : ' '}] ${t.id}  ${todoLine(t, state)}`));
  const events = direction.events.slice(-RECENT_EVENTS);
  if (events.length > 0) lines.push(`События (последние ${RECENT_EVENTS}):`, ...events.map(e => `  ${formatAt(e.at)}${SEPARATOR}${e.text}${SEPARATOR}${e.source}`));
  return lines.join('\n');
}

async function dirStatus(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { waiting: { type: 'string' } }, allowPositionals: true, strict: true });
  const [ref, rawStatus] = positionalsOf(positionals, 'dir status');
  const status = parseStatus(rawStatus);
  const direction = await directionFor(store, ref);
  const waitingFor = withMentions(await store.read(), values.waiting);
  const updated = await store.setStatus(direction.id, status, waitingFor === undefined ? {} : { waitingFor });
  return `${updated.title}: ${STATUS_LABELS[updated.status]}`;
}

async function dirUnmark(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [ref] = positionalsOf(positionals, 'dir unmark');
  const updated = await store.clearMark((await directionFor(store, ref)).id);
  return `${updated.title}: ${STATUS_LABELS[updated.status]}`;
}

// only done directions take a done date, so they win over active ones with a similar name
async function doneDirectionFor(store: Store, ref: string): Promise<Direction> {
  const { directions } = await store.read();
  try {
    return resolveDirection(directions.filter(d => d.status === 'done'), ref);
  } catch (error) {
    if (error instanceof NotFoundError) return resolveDirection(directions, ref);
    throw error;
  }
}

async function dirDoneAt(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [ref, day] = positionalsOf(positionals, 'dir done-at');
  const direction = await doneDirectionFor(store, ref);
  const updated = await store.setDoneDate(direction.id, day);
  return `${updated.title}: сделано ${day}`;
}

async function dirRename(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [ref, title] = positionalsOf(positionals, 'dir rename');
  const direction = await directionFor(store, ref);
  const renamed = await store.renameDirection(direction.id, title);
  return renamed.title;
}

async function dirBranch(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { reset: { type: 'boolean' } }, allowPositionals: true, strict: true });
  const reset = values.reset === true;
  if (positionals.length !== (reset ? 1 : 2)) throw new Error(`Использование: worklog ${USAGES['dir branch']}`);
  const [ref, typed] = positionals;
  const name = reset ? null : (typed ?? null);
  const direction = await directionFor(store, ref);
  const updated = await store.setDirectionBranch(direction.id, name);
  return updated.branch ?? `ветка по шаблону: ${templateBranch(updated.tickets, store.profile) ?? ''}`;
}

async function dirRm(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [ref] = positionalsOf(positionals, 'dir rm');
  const direction = await directionFor(store, ref);
  await store.deleteDirection(direction.id);
  return `Удалено: ${direction.title}`;
}

async function dirMerge(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [ref, intoRef] = positionalsOf(positionals, 'dir merge');
  const from = await directionFor(store, ref);
  const into = await directionFor(store, intoRef);
  await store.mergeDirection(from.id, into.id);
  return `Объединено: «${from.title}» → «${into.title}»`;
}

async function eventCommand(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { source: { type: 'string' } }, allowPositionals: true, strict: true });
  const [ref, text] = positionalsOf(positionals, 'event');
  const source = CLI_SOURCES.find(s => s === (values.source ?? 'claude'));
  if (!source) throw new Error(`Источник должен быть один из: ${CLI_SOURCES.join(', ')}`);
  const direction = await directionFor(store, ref);
  await store.addEvent(direction.id, withMentions(await store.read(), text), source);
  return `Событие записано: ${direction.title}`;
}

async function ticketAdd(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [ref, key] = positionalsOf(positionals, 'ticket add');
  const direction = await directionFor(store, ref);
  const ticket = await store.addTicket(direction.id, key);
  return `${ticket.key}: ${direction.title}`;
}

async function ticketRm(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [ref, key] = positionalsOf(positionals, 'ticket rm');
  const direction = await directionFor(store, ref);
  await store.removeTicket(direction.id, key);
  return `Убран ${key}: ${direction.title}`;
}

function parseLinkKind(raw: string | undefined): LinkKind | undefined {
  if (raw === undefined) return undefined;
  const kind = LINK_KINDS.find(k => k === raw);
  if (!kind) throw new Error(`Неизвестный вид ссылки: ${raw}. Допустимо: ${LINK_KINDS.join(', ')}`);
  return kind;
}

async function linkAdd(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({
    args,
    options: { title: { type: 'string' }, kind: { type: 'string' }, desc: { type: 'string' } },
    allowPositionals: true,
    strict: true,
  });
  const [ref, url] = positionalsOf(positionals, 'link add');
  const kind = parseLinkKind(values.kind);
  const direction = await directionFor(store, ref);
  const link = await store.addLink(direction.id, { url, title: values.title, kind, description: values.desc });
  return `${link.title}${SEPARATOR}${link.kind}`;
}

async function linkDesc(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [ref, url, text] = positionalsOf(positionals, 'link desc');
  const direction = await directionFor(store, ref);
  const link = await store.setLinkDescription(direction.id, withScheme(url.trim()), text);
  return link.description === undefined ? `Описание убрано: ${link.title}` : `Описание: ${link.title}`;
}

async function linkRm(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [ref, url] = positionalsOf(positionals, 'link rm');
  const direction = await directionFor(store, ref);
  await store.removeLink(direction.id, url);
  return `Ссылка убрана: ${direction.title}`;
}

async function todoAdd(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      dir: { type: 'string' },
      from: { type: 'string' },
      due: { type: 'string' },
      'on-day': { type: 'boolean' },
      time: { type: 'string' },
      link: { type: 'string' },
      call: { type: 'string' },
      note: { type: 'string' },
    },
    allowPositionals: true,
    strict: true,
  });
  const [text] = positionalsOf(positionals, 'todo add');
  const state = await store.read();
  const directionId = values.dir === undefined ? undefined : resolveDirection(state.directions, values.dir).id;
  const todo = await store.addTodo({
    text: withMentions(state, text),
    directionId,
    requestedBy: withMentions(state, values.from),
    due: values.due,
    onDay: values['on-day'],
    time: values.time,
    url: values.link,
    callId: values.call,
    note: withMentions(state, values.note),
  });
  return todo.id;
}

async function todoEdit(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: TODO_EDIT_OPTIONS, allowPositionals: true, strict: true });
  const [id] = positionalsOf(positionals, 'todo edit');
  if ((values.call !== undefined && values['no-call']) || (values['on-day'] && values['no-on-day'])) throw new Error(`Нельзя одновременно задать и убрать одно поле. Использование: worklog ${USAGES['todo edit']}`);
  const background = backgroundPatch(values);
  const call = values.call !== undefined ? { callId: values.call } : values['no-call'] ? { callId: null } : {};
  const onDay = values['on-day'] ? { onDay: true } : values['no-on-day'] ? { onDay: false } : {};
  const marks = { ...background, ...call, ...onDay };
  const onlyMarks =
    Object.keys(marks).length > 0 &&
    values.time === undefined &&
    !values['no-time'] &&
    values.link === undefined &&
    !values['no-link'] &&
    values.note === undefined &&
    !values['no-note'];
  const note = withMentions(await store.read(), values.note);
  const todo = await store.updateTodo(id, onlyMarks ? marks : { ...todoEditPatch({ ...values, note }), ...marks });
  return `Изменено: ${todoLine(todo, await store.read())}`;
}

async function todoDone(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [id] = positionalsOf(positionals, 'todo done');
  const todo = await store.setTodoDone(id, true);
  return `Готово: ${todo.text}`;
}

async function todoUndo(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [id] = positionalsOf(positionals, 'todo undo');
  const todo = await store.setTodoDone(id, false);
  return `Снова открыто: ${todo.text}`;
}

async function todoRm(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [id] = positionalsOf(positionals, 'todo rm');
  const text = (await store.read()).todos.find(t => t.id === id)?.text;
  await store.deleteTodo(id);
  return `Удалено: ${text ?? id}`;
}

async function todoList(args: string[], store: Store): Promise<string> {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } }, strict: true });
  await store.applyRepeats();
  const state = await store.read();
  if (values.json) return json(state.todos);
  if (state.todos.length === 0) return 'Дел нет';
  const today = localDate(new Date());
  const line = (t: Todo): string => `[${t.done ? 'x' : ' '}] ${t.id}  ${todoLine(t, state)}`;
  const later = state.todos.filter(t => !t.done && todoWhen(t, today) === 'later');
  const lines = state.todos.filter(t => !later.includes(t)).map(line);
  return (later.length === 0 ? lines : [...lines, 'Позже:', ...later.map(line)]).join('\n');
}

async function repeatAdd(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({
    args,
    options: { every: { type: 'string' }, dir: { type: 'string' }, from: { type: 'string' }, time: { type: 'string' }, link: { type: 'string' } },
    allowPositionals: true,
    strict: true,
  });
  const [text] = positionalsOf(positionals, 'repeat add');
  if (values.every === undefined) throw new Error(`Не указано --every. Использование: worklog ${USAGES['repeat add']}`);
  const days = parseRepeatDays(values.every);
  if (days === null) throw new Error(`Не понял дни: ${values.every}. Допустимо: day, weekdays или дни через запятую: mon,tue,wed,thu,fri,sat,sun`);
  const state = await store.read();
  const directionId = values.dir === undefined ? undefined : resolveDirection(state.directions, values.dir).id;
  const rule = await store.addRepeat({ text: withMentions(state, text), days, directionId, requestedBy: withMentions(state, values.from), time: values.time, url: values.link });
  const made = (await store.applyRepeats()) > 0;
  return `${rule.id}  ${repeatLine(rule, await store.read())}${made ? ' · дело на сегодня добавлено' : ''}`;
}

async function repeatEdit(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: LINK_TIME_OPTIONS, allowPositionals: true, strict: true });
  const [id] = positionalsOf(positionals, 'repeat edit');
  const rule = await store.updateRepeat(id, linkTimePatch(values, 'repeat edit'));
  return `Изменено: ${repeatLine(rule, await store.read())}`;
}

async function repeatList(args: string[], store: Store): Promise<string> {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } }, strict: true });
  const state = await store.read();
  if (values.json) return json(state.repeats);
  if (state.repeats.length === 0) return 'Повторяющихся дел нет';
  return state.repeats.map(rule => `${rule.id}  ${repeatLine(rule, state)}`).join('\n');
}

function repeatLine(rule: RepeatRule, state: WorklogState): string {
  const direction = state.directions.find(d => d.id === rule.directionId);
  const parts = [rule.text, repeatLabel(rule.days)];
  if (direction) parts.push(direction.title);
  if (rule.requestedBy) parts.push(`от ${rule.requestedBy}`);
  if (rule.time) parts.push(`в ${rule.time}`);
  if (rule.url) parts.push(rule.url);
  return parts.join(SEPARATOR);
}

async function repeatRm(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [id] = positionalsOf(positionals, 'repeat rm');
  const rule = await store.removeRepeat(id);
  return `Повтор убран: ${rule.text}`;
}

async function agentList(args: string[], store: Store): Promise<string> {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } }, strict: true });
  const runs = activeRuns((await store.read()).runs);
  if (values.json) return json(runs);
  if (runs.length === 0) return 'Агенты не работают';
  return runs.map(run => `${run.id}  ${run.title}${SEPARATOR}${run.branch}${SEPARATOR}с ${formatAt(run.startedAt)}`).join('\n');
}

async function agentDone(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { failed: { type: 'string' } }, allowPositionals: true, strict: true });
  const [id] = positionalsOf(positionals, 'agent done');
  const failure = values.failed?.trim();
  if (failure === '') throw new Error('Причина пуста');
  const run = await store.finishRun(id, new Date(), failure);
  return `${failure === undefined ? 'Отметка снята' : 'Отметка снята, не получилось'}: ${run.title}`;
}

/** after the agent's process ended: a run it did not finish closes with the reason */
async function agentExit(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [id, rawCode] = positionalsOf(positionals, 'agent exit');
  if (!/^\d+$/.test(rawCode)) throw new Error(`Код выхода — целое число: ${rawCode}`);
  await store.finishRun(id, new Date(), runExitFailure(Number(rawCode)));
  return '';
}

async function quicklinkAdd(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { desc: { type: 'string' } }, allowPositionals: true, strict: true });
  const [groupTitle, title, url] = positionalsOf(positionals, 'quicklink add');
  const existing = findGroup(await store.read(), groupTitle);
  const group = await store.addQuickLink(existing?.title ?? groupTitle, { title, url, description: values.desc });
  return `${title}: ${group.title}`;
}

async function quicklinkDesc(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [groupTitle, url, text] = positionalsOf(positionals, 'quicklink desc');
  const group = findGroup(await store.read(), groupTitle);
  if (!group) throw new Error(`Группа ссылок не найдена: ${groupTitle}`);
  const link = await store.setQuickLinkDescription(group.id, withScheme(url.trim()), text);
  return link.description === undefined ? `Описание убрано: ${link.title}` : `Описание: ${link.title}`;
}

async function quicklinkRm(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [groupTitle, url] = positionalsOf(positionals, 'quicklink rm');
  const group = findGroup(await store.read(), groupTitle);
  if (!group) throw new Error(`Группа ссылок не найдена: ${groupTitle}`);
  await store.removeQuickLink(group.id, url);
  return `Ссылка убрана: ${group.title}`;
}

async function quicklinkGroupRm(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [groupTitle] = positionalsOf(positionals, 'quicklink group-rm');
  const group = findGroup(await store.read(), groupTitle);
  if (!group) throw new Error(`Группа ссылок не найдена: ${groupTitle}`);
  await store.removeQuickLinkGroup(group.id);
  return `Группа удалена: ${group.title}`;
}

async function quicklinkImport(args: string[], store: Store, env: Env): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  positionalsOf(positionals, 'quicklink import');
  if (!env.profile) throw new Error('Нет профиля компании: worklog profile fetch <ссылка>');
  const { groups, skipped } = profileQuickLinks(env.profile, env.gitlabUser);
  const { added, present } = await store.importQuickLinks(groups);
  const lines = [`Ссылки из профиля: добавлено ${added}, уже были ${present}`];
  if (skipped.length > 0) lines.push(`Пропущены (нет WORKLOG_GITLAB_USER): ${skipped.join(', ')}`);
  return lines.join('\n');
}

function settingsPaths(env: Env): { envFile: string; profilePath: string } {
  if (env.envFile === undefined || env.profilePath === undefined) throw new Error('Не заданы пути файла настроек и профиля');
  return { envFile: env.envFile, profilePath: env.profilePath };
}

async function saveProfile(source: string, env: Env, from: string | undefined): Promise<string> {
  const paths = settingsPaths(env);
  const profile = await fetchProfile(source, { ...paths, from, gitlab: env.profile?.gitlab, codeRoot: env.codeRoot, gitReady: env.gitReady });
  return `Профиль сохранён: ${paths.profilePath}, версия ${profile.version}. Перезапусти сервер, если он работает.`;
}

async function profileFetch(args: string[], _store: Store, env: Env): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { from: { type: 'string' } }, allowPositionals: true, strict: true });
  const [source] = positionalsOf(positionals, 'profile fetch');
  return saveProfile(source, env, values.from);
}

async function profileUpdate(args: string[], _store: Store, env: Env): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  positionalsOf(positionals, 'profile update');
  if (env.profileSource === undefined) throw new Error('Источник профиля не записан: worklog profile fetch <ссылка или полный путь> или файлом в «Настройках» окна');
  return saveProfile(env.profileSource, env, undefined);
}

async function profileCheck(args: string[], _store: Store, env: Env): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  positionalsOf(positionals, 'profile check');
  const { profilePath } = settingsPaths(env);
  let text: string;
  try {
    text = await readFile(profilePath, 'utf8');
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) return 'Профиля нет';
    throw error;
  }
  const version = profileVersionOf(text);
  if (version !== null && version < PROFILE_VERSION) throw new ProfileTooOld(`Профиль версии ${version}, а нужна версия ${PROFILE_VERSION}: обнови профиль`);
  profileFromText(text, profilePath);
  return 'Профиль в порядке';
}

function profileVersionOf(text: string): number | null {
  try {
    const raw: unknown = JSON.parse(text);
    return typeof raw === 'object' && raw !== null && 'version' in raw && typeof raw.version === 'number' ? raw.version : null;
  } catch {
    return null;
  }
}

async function dataInit(args: string[], _store: Store, env: Env): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  positionalsOf(positionals, 'data init');
  if (env.installMode === 'program') {
    await mkdir(env.dataDir, { recursive: true });
    return `Снимки данных — копии в ${env.snapshotsDir}`;
  }
  return (await initDataRepo(env.dataDir)) === 'created' ? `Свой git данных заведён: ${env.dataDir}` : `Свой git данных уже есть: ${env.dataDir}`;
}

async function dataCommit(args: string[], _store: Store, env: Env): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { message: { type: 'string' } }, allowPositionals: true, strict: true });
  positionalsOf(positionals, 'data commit');
  const snapshots = dataSnapshotsFor(env.dataDir, env);
  const made = await snapshots.take(values.message ?? `Снимок данных ${localStamp(new Date().toISOString())}`, new Date());
  if (made === null) return 'Нечего коммитить: данные не менялись';
  return env.installMode === 'program' ? `Снимок данных: ${made}` : `Данные закоммичены: ${made}`;
}

/** written straight into the data, so it works whether the server runs or not */
async function migrationDone(args: string[], _store: Store, env: Env): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [clone] = positionalsOf(positionals, 'migration done');
  const record = await recordMigration(env.dataDir, clone, new Date());
  return `Переезд записан, старая копия: ${record.clone}`;
}

async function tabsCommand(args: string[], store: Store, env: Env): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  positionalsOf(positionals, 'tabs');
  if (env.chromeDir === undefined) throw new Error('Не задана папка Chrome');
  const [chromeTabs, state] = await Promise.all([readChromeTabs(env.chromeDir), store.read()]);
  await store.markTabsRead();
  const tabs = matchTabs(chromeTabs, state);
  if (values.json) return json(tabs);

  const tabLines = (tab: MatchedTab, withKeys: boolean) => [
    `  ${withKeys ? `${tab.keys.join(' ')}${SEPARATOR}` : ''}${tab.title || '(без заголовка)'}`,
    `    ${tab.url}${tab.saved ? `${SEPARATOR}сохранена` : ''}`,
  ];
  const lines = [`Вкладок: ${tabs.length}`];
  const byDirection = new Map<string, { title: string; tabs: MatchedTab[] }>();
  for (const tab of tabs) {
    for (const direction of tab.directions) {
      const group = byDirection.get(direction.id) ?? { title: direction.title, tabs: [] };
      group.tabs.push(tab);
      byDirection.set(direction.id, group);
    }
  }
  for (const [id, group] of byDirection) lines.push('', `${group.title}${SEPARATOR}${id}`, ...group.tabs.flatMap(t => tabLines(t, false)));
  const unknownKeys = tabs.filter(t => t.keys.length > 0 && t.directions.length === 0);
  if (unknownKeys.length > 0) lines.push('', 'Номера без направления', ...unknownKeys.flatMap(t => tabLines(t, true)));
  const noKeys = tabs.filter(t => t.keys.length === 0 && t.directions.length === 0);
  if (noKeys.length > 0) lines.push('', 'Без номеров', ...noKeys.flatMap(t => tabLines(t, false)));
  return lines.join('\n');
}

const NOTE_OPTIONS = {
  title: { type: 'string' },
  body: { type: 'string' },
  dir: { type: 'string', multiple: true },
  link: { type: 'string', multiple: true },
  'no-dirs': { type: 'boolean' },
  'no-links': { type: 'boolean' },
  verified: { type: 'boolean' },
  json: { type: 'boolean' },
} as const;

function noteLinks(raw: readonly string[]): { files: NoteFile[]; urls: NoteUrl[] } {
  const files: NoteFile[] = [];
  const urls: NoteUrl[] = [];
  for (const line of raw) {
    const link = parseNoteLink(line);
    if (link === null) throw new Error(`Не понял ссылку: ${line}. Нужен путь от корня проекта (src/x.ts:42) или https://…`);
    if ('file' in link) files.push(link.file);
    else urls.push(link.url);
  }
  return { files, urls };
}

/** an id, or a part of the title that only one note has */
function resolveNote(notes: readonly Note[], ref: string): Note {
  const byId = notes.find(n => n.id === ref);
  if (byId) return byId;
  const needle = ref.trim().toLowerCase();
  const found = notes.filter(n => n.title.toLowerCase().includes(needle));
  if (found.length === 1) return found[0];
  if (found.length === 0) throw new Error(`Заметка не найдена: ${ref}`);
  throw new Error(`Подходят несколько заметок: ${found.map(n => `${n.id} ${n.title}`).join('; ')}`);
}

async function missingFor(env: Env, notes: readonly Note[]): Promise<Set<string>> {
  return new Set(env.codeRoot === undefined ? [] : await missingFiles(env.codeRoot, notes));
}

function noteText(note: Note, state: WorklogState, missing: ReadonlySet<string>): string {
  const lines = [note.title, `id: ${note.id}`];
  const directions = state.directions.filter(d => note.directionIds.includes(d.id));
  if (directions.length > 0) lines.push(`Направления: ${directions.map(d => d.title).join(', ')}`);
  if (note.verifiedAt !== undefined) lines.push(`Верно на: ${localDate(new Date(note.verifiedAt))}`);
  const stale = noteStale(note, state.colleagues, new Date());
  if (stale !== null) lines.push(`Проверить: ${noteStaleText(stale, localDate(new Date(noteVerifiedAt(note))))}`);
  if (note.body !== '') lines.push('', note.body);
  const links = [...note.files.map(f => `${fileLabel(f)}${missing.has(f.path) ? `${SEPARATOR}✗ файла нет` : ''}`), ...noteLinkLines({ files: [], urls: note.urls })];
  if (links.length > 0) lines.push('', 'Ссылки:', ...links.map(l => `  ${l}`));
  return lines.join('\n');
}

/** `examples`: ids of onboarding examples — a note only about them is invented, not knowledge */
function noteLine(note: Note, missing: ReadonlySet<string>, examples: ReadonlySet<string>): string {
  const broken = note.files.filter(f => missing.has(f.path)).length;
  const example = note.directionIds.length > 0 && note.directionIds.every(id => examples.has(id));
  return `${note.id}  ${note.title}${broken > 0 ? `${SEPARATOR}битых ссылок: ${broken}` : ''}${example ? `${SEPARATOR}пример` : ''}`;
}

async function noteAdd(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: NOTE_OPTIONS, allowPositionals: true, strict: true });
  const [title] = positionalsOf(positionals, 'note add');
  const state = await store.read();
  const directionIds = (values.dir ?? []).map(ref => resolveDirection(state.directions, ref).id);
  const note = await store.createNote({ title, body: withMentions(state, values.body), directionIds, ...noteLinks(values.link ?? []) });
  return note.id;
}

async function noteEdit(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: NOTE_OPTIONS, allowPositionals: true, strict: true });
  const [ref] = positionalsOf(positionals, 'note edit');
  const state = await store.read();
  const note = resolveNote(state.notes, ref);
  const directionIds = values['no-dirs'] ? [] : values.dir?.map(r => resolveDirection(state.directions, r).id);
  const links = values['no-links'] ? { files: [], urls: [] } : values.link === undefined ? {} : noteLinks(values.link);
  const updated = await store.updateNote(note.id, { title: values.title, body: withMentions(state, values.body), directionIds, ...links, ...(values.verified ? { verified: true } : {}) });
  return `Заметка: ${updated.title}`;
}

async function noteShow(args: string[], store: Store, env: Env): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  const [ref] = positionalsOf(positionals, 'note show');
  const state = await store.read();
  const note = resolveNote(state.notes, ref);
  const missing = await missingFor(env, [note]);
  if (values.json) return json({ note, missingFiles: [...missing] });
  return noteText(note, state, missing);
}

async function noteList(args: string[], store: Store, env: Env): Promise<string> {
  const { values } = parseArgs({ args, options: { dir: { type: 'string' }, search: { type: 'string' }, json: { type: 'boolean' } }, strict: true });
  const state = await store.read();
  const directionId = values.dir === undefined ? undefined : resolveDirection(state.directions, values.dir).id;
  const notes = state.notes
    .filter(n => directionId === undefined || n.directionIds.includes(directionId))
    .filter(n => noteMatches(n, values.search ?? '', state.directions))
    .sort((a, b) => compareText(b.updatedAt, a.updatedAt));
  if (values.json) return json(notes);
  if (notes.length === 0) return 'Заметок нет';
  const missing = await missingFor(env, notes);
  const examples = new Set(state.directions.filter(isExample).map(d => d.id));
  return notes.map(n => noteLine(n, missing, examples)).join('\n');
}

async function noteRm(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [ref] = positionalsOf(positionals, 'note rm');
  const note = resolveNote((await store.read()).notes, ref);
  await store.deleteNote(note.id);
  return `Удалена: ${note.title}`;
}

async function noteCheck(args: string[], store: Store, env: Env): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  positionalsOf(positionals, 'note check');
  const { notes, colleagues } = await store.read();
  const missing = env.codeRoot === undefined ? null : await missingFor(env, notes);
  const links =
    missing === null
      ? ['Корень кода не задан — ссылки на файлы не проверены']
      : missing.size === 0
        ? ['Все ссылки на файлы живые']
        : notes.filter(n => n.files.some(f => missing.has(f.path))).map(n => `${n.id}  ${n.title}\n${n.files.filter(f => missing.has(f.path)).map(f => `  ✗ ${fileLabel(f)}`).join('\n')}`);
  const now = new Date();
  const stale = notes.flatMap(n => {
    const why = noteStale(n, colleagues, now);
    return why === null ? [] : [`${n.id}  ${n.title}${SEPARATOR}${noteStaleText(why, localDate(new Date(noteVerifiedAt(n))))}`];
  });
  return [...links, ...(stale.length === 0 ? ['Устаревших заметок нет'] : ['Проверить актуальность (note edit <id> --verified):', ...stale])].join('\n');
}

function findGroup(state: WorklogState, title: string) {
  const needle = title.trim().toLowerCase();
  return state.linkGroups.find(g => g.title.toLowerCase() === needle);
}

const BIRTHDAY_LABELS = { today: '🎂 сегодня', sat: '🎂 в субботу', sun: '🎂 в воскресенье' } as const;
const HISTORY_LABELS: Record<ColleagueHistoryEntry['kind'], string> = {
  call: 'созвон',
  promise: 'обещание',
  agreement: 'договорённость',
  event: 'событие',
  todo: 'дело',
  direction: 'жду',
  note: 'заметка',
};
const COLLEAGUE_HISTORY_LINES = 10;
const LOCAL_MINUTE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/;

function birthdayLabel(colleague: Colleague, today: Date): string | null {
  if (colleague.archivedAt !== undefined) return null;
  const month = colleague.birthday === undefined ? null : birthdayMonth(colleague.birthday);
  if (month !== null) return `ДР ${BIRTHDAY_MONTHS_IN[month - 1]}`;
  const mark = birthdayMark(colleague.birthday, today);
  return mark === null ? null : BIRTHDAY_LABELS[mark];
}

function colleagueLine(colleague: Colleague, today: Date): string {
  const parts = [colleague.name];
  if (colleague.position) parts.push(colleague.position);
  if (colleague.areas.length > 0) parts.push(colleague.areas.join(', '));
  if (colleague.archivedAt !== undefined) parts.push('в архиве');
  const birthday = birthdayLabel(colleague, today);
  if (birthday !== null) parts.push(birthday);
  return `${colleague.id}  ${parts.join(SEPARATOR)}`;
}

function historyLine(entry: ColleagueHistoryEntry, state: WorklogState): string {
  const at = entry.at.length === 10 ? entry.at : formatAt(entry.at);
  const direction = entry.kind === 'direction' ? undefined : state.directions.find(d => d.id === entry.directionId);
  const parts = [at, HISTORY_LABELS[entry.kind], `${entry.text}${entry.done === true ? ' ✓' : ''}`];
  if (direction) parts.push(direction.title);
  return `  ${parts.join(SEPARATOR)}`;
}

function colleagueText(colleague: Colleague, state: WorklogState, today: Date): string {
  const lines = [colleague.name, `id: ${colleague.id}`];
  if (colleague.position) lines.push(`Должность: ${colleague.position}`);
  if (colleague.team) lines.push(`Команда: ${colleague.team}`);
  if (colleague.areas.length > 0) lines.push(`Зоны: ${colleague.areas.join(', ')}`);
  if (colleague.contact) lines.push(`Контакт: ${colleague.contact}`);
  if (colleague.birthday) {
    const month = birthdayMonth(colleague.birthday);
    const birthday = birthdayLabel(colleague, today);
    lines.push(`День рождения: ${month === null ? `${colleague.birthday}${birthday === null ? '' : ` (${birthday})`}` : BIRTHDAY_MONTHS_IN[month - 1]}`);
  }
  if (colleague.chat) lines.push(`Переписка: ${colleague.chat}${colleague.chatReadAt === undefined ? '' : ` (прочитано до ${formatAt(colleague.chatReadAt)})`}`);
  if (colleague.archivedAt !== undefined) lines.push(`В архиве с ${colleague.archivedAt.slice(0, 10)}`);
  if (colleague.note) lines.push('', colleague.note);
  const history = colleagueHistory(state, colleague.id);
  if (history.length > 0) {
    lines.push('', `История (${Math.min(history.length, COLLEAGUE_HISTORY_LINES)} из ${history.length}):`, ...history.slice(0, COLLEAGUE_HISTORY_LINES).map(e => historyLine(e, state)));
  }
  return lines.join('\n');
}

const COLLEAGUE_OPTIONS = {
  name: { type: 'string' },
  position: { type: 'string' },
  'no-position': { type: 'boolean' },
  team: { type: 'string' },
  'no-team': { type: 'boolean' },
  area: { type: 'string', multiple: true },
  'area-add': { type: 'string', multiple: true },
  'no-areas': { type: 'boolean' },
  contact: { type: 'string' },
  'no-contact': { type: 'boolean' },
  birthday: { type: 'string' },
  'no-birthday': { type: 'boolean' },
  note: { type: 'string' },
  'note-append': { type: 'string' },
  'no-note': { type: 'boolean' },
  chat: { type: 'string' },
  'no-chat': { type: 'boolean' },
  'from-chat': { type: 'string' },
  archive: { type: 'boolean' },
  unarchive: { type: 'boolean' },
} as const;

/** `--birthday 3` is the month `03` */
function monthBirthday(value: string | null | undefined): string | null | undefined {
  const text = value?.trim();
  return text !== undefined && /^\d$/.test(text) ? `0${text}` : value;
}

/** `--x VALUE` sets, `--no-x` removes */
function setOrClear(value: string | undefined, clear: boolean | undefined, name: string): string | null | undefined {
  if (value !== undefined && clear) throw new Error(`Нельзя одновременно задать и убрать --${name}. Использование: worklog ${USAGES['colleague edit']}`);
  return clear ? null : value;
}

const CHAT_INACTIVE = 'Аккаунт в чате отключён — коллега в архиве';

async function colleagueAdd(args: string[], store: Store, env: Env): Promise<string> {
  const { values, positionals } = parseArgs({
    args,
    options: { position: { type: 'string' }, team: { type: 'string' }, area: { type: 'string', multiple: true }, contact: { type: 'string' }, birthday: { type: 'string' }, note: { type: 'string' }, chat: { type: 'string' }, 'from-chat': { type: 'string' } },
    allowPositionals: true,
    strict: true,
  });
  const login = values['from-chat'];
  const [given] = login !== undefined && positionals.length === 0 ? [] : positionalsOf(positionals, 'colleague add');
  const person = login === undefined ? null : await chatPersonOf(login, env);
  const colleague = await store.createColleague({
    name: given ?? person?.name ?? '',
    position: values.position ?? person?.position,
    team: values.team ?? person?.team,
    areas: values.area,
    contact: values.contact,
    birthday: monthBirthday(values.birthday) ?? undefined,
    note: values.note,
    chat: values.chat ?? (person === null ? undefined : person.link),
  });
  if (!person?.inactive) return colleague.id;
  await store.updateColleague(colleague.id, { archived: true });
  return `${colleague.id}\n${CHAT_INACTIVE}`;
}

async function colleagueEdit(args: string[], store: Store, env: Env): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: COLLEAGUE_OPTIONS, allowPositionals: true, strict: true });
  const [ref] = positionalsOf(positionals, 'colleague edit');
  if (values.archive && values.unarchive) throw new Error('Нельзя одновременно --archive и --unarchive');
  if (values.area !== undefined && values['no-areas']) throw new Error('Нельзя одновременно --area и --no-areas');
  if (values['area-add'] !== undefined && (values.area !== undefined || values['no-areas'])) throw new Error('Нельзя одновременно --area-add и --area/--no-areas');
  if (values['note-append'] !== undefined && (values.note !== undefined || values['no-note'])) throw new Error('Нельзя одновременно --note-append и --note/--no-note');
  const colleague = resolveColleague((await store.read()).colleagues, ref);
  const note = values['note-append'] === undefined ? setOrClear(values.note, values['no-note'], 'note') : [colleague.note, values['note-append']].filter(Boolean).join('\n');
  const login = values['from-chat'];
  const person = login === undefined ? null : await chatPersonOf(login, env);
  const fromChat = (value: string | null | undefined, current: string | undefined, chatValue: string | undefined): string | null | undefined => (value !== undefined ? value : current ? undefined : chatValue);
  const updated = await store.updateColleague(colleague.id, {
    name: values.name,
    position: fromChat(setOrClear(values.position, values['no-position'], 'position'), colleague.position, person?.position),
    team: fromChat(setOrClear(values.team, values['no-team'], 'team'), colleague.team, person?.team),
    areas: values['no-areas'] ? [] : values['area-add'] === undefined ? values.area : [...new Set([...colleague.areas, ...values['area-add']])],
    contact: setOrClear(values.contact, values['no-contact'], 'contact'),
    birthday: monthBirthday(setOrClear(values.birthday, values['no-birthday'], 'birthday')),
    note,
    chat: fromChat(setOrClear(values.chat, values['no-chat'], 'chat'), colleague.chat, person?.link),
    archived: values.archive ? true : values.unarchive ? false : person?.inactive ? true : undefined,
  });
  const inactive = person?.inactive && !values.unarchive ? `\n${CHAT_INACTIVE}` : '';
  return `Изменено: ${colleagueLine(updated, new Date())}${inactive}`;
}

async function colleagueShow(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  const [ref] = positionalsOf(positionals, 'colleague show');
  const state = await store.read();
  const colleague = resolveColleague(state.colleagues, ref);
  if (values.json) return json({ colleague, history: colleagueHistory(state, colleague.id) });
  return colleagueText(colleague, state, new Date());
}

async function colleagueList(args: string[], store: Store): Promise<string> {
  const { values } = parseArgs({ args, options: { search: { type: 'string' }, json: { type: 'boolean' } }, strict: true });
  const today = new Date();
  const colleagues = sortColleagues((await store.read()).colleagues, today).filter(c => colleagueMatches(c, values.search ?? ''));
  if (values.json) return json(colleagues);
  if (colleagues.length === 0) return values.search === undefined ? 'Коллег нет' : `Никого не нашёл по «${values.search}»`;
  return colleagues.map(c => colleagueLine(c, today)).join('\n');
}

async function colleagueRm(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [ref] = positionalsOf(positionals, 'colleague rm');
  const colleague = resolveColleague((await store.read()).colleagues, ref, true);
  await store.deleteColleague(colleague.id);
  return `Удалён: ${colleague.name}`;
}

function participantIds(state: WorklogState, refs: readonly string[] | undefined, command: CommandName): string[] {
  if (refs === undefined || refs.length === 0) throw new Error(`Не указано --with. Использование: worklog ${USAGES[command]}`);
  return refs.map(ref => resolveColleague(state.colleagues, ref).id);
}

async function agreementAdd(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({
    args,
    options: { with: { type: 'string', multiple: true }, date: { type: 'string' }, dir: { type: 'string' }, link: { type: 'string' } },
    allowPositionals: true,
    strict: true,
  });
  const [text] = positionalsOf(positionals, 'agreement add');
  const state = await store.read();
  const agreement = await store.addAgreement({
    text: withMentions(state, text),
    participantIds: participantIds(state, values.with, 'agreement add'),
    date: values.date,
    directionId: values.dir === undefined ? undefined : resolveDirection(state.directions, values.dir).id,
    url: values.link,
  });
  return `${agreement.id}\n${agreementText(state, agreement)}`;
}

/** «дата · с кем · направление: текст · ссылка», people as mentions the output turns into names */
function agreementText(state: WorklogState, agreement: Agreement): string {
  const people = agreement.participantIds.map(id => `@[${state.colleagues.find(c => c.id === id)?.name ?? id}](${id})`).join(', ');
  const direction = agreement.directionId === undefined ? '' : ` · ${state.directions.find(d => d.id === agreement.directionId)?.title ?? ''}`;
  return `${agreement.date} · с ${people}${direction}: ${agreement.text}${agreement.url === undefined ? '' : ` · ${agreement.url}`}`;
}

async function agreementList(args: string[], store: Store): Promise<string> {
  const { values } = parseArgs({ args, options: { with: { type: 'string' }, dir: { type: 'string' }, search: { type: 'string' }, json: { type: 'boolean' } }, strict: true });
  const state = await store.read();
  const colleagueId = values.with === undefined ? undefined : resolveColleague(state.colleagues, values.with).id;
  const directionId = values.dir === undefined ? undefined : resolveDirection(state.directions, values.dir).id;
  const needle = values.search?.trim().toLowerCase() ?? '';
  const found = state.agreements
    .filter(a => colleagueId === undefined || a.participantIds.includes(colleagueId))
    .filter(a => directionId === undefined || a.directionId === directionId)
    .filter(a => needle === '' || renderMentions(a.text, state.colleagues, 'plain').toLowerCase().includes(needle))
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  if (values.json) return json(found);
  if (found.length === 0) return 'Договорённостей нет';
  return found.map(a => `${a.id}  ${agreementText(state, a)}`).join('\n');
}

async function agreementEdit(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({
    args,
    options: { text: { type: 'string' }, with: { type: 'string', multiple: true }, date: { type: 'string' }, dir: { type: 'string' }, 'no-dir': { type: 'boolean' }, link: { type: 'string' }, 'no-link': { type: 'boolean' } },
    allowPositionals: true,
    strict: true,
  });
  const [id] = positionalsOf(positionals, 'agreement edit');
  if (values.dir !== undefined && values['no-dir']) throw new Error('Нельзя одновременно --dir и --no-dir');
  if (values.link !== undefined && values['no-link']) throw new Error('Нельзя одновременно --link и --no-link');
  const state = await store.read();
  const agreement = await store.updateAgreement(id, {
    text: values.text === undefined ? undefined : withMentions(state, values.text),
    participantIds: values.with === undefined ? undefined : participantIds(state, values.with, 'agreement edit'),
    date: values.date,
    directionId: values['no-dir'] ? null : values.dir === undefined ? undefined : resolveDirection(state.directions, values.dir).id,
    url: values['no-link'] ? null : values.link,
  });
  return `${agreement.id}  ${agreementText(await store.read(), agreement)}`;
}

async function agreementRm(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [id] = positionalsOf(positionals, 'agreement rm');
  await store.deleteAgreement(id);
  return 'Договорённость удалена';
}

/** `YYYY-MM-DD HH:MM` in local time, or ISO */
function parseStartedAt(raw: string): string {
  const match = LOCAL_MINUTE.exec(raw.trim());
  if (match !== null) {
    const [year, month, day, hours, minutes] = match.slice(1).map(Number);
    return new Date(year, month - 1, day, hours, minutes).toISOString();
  }
  if (Number.isNaN(Date.parse(raw))) throw new Error(`Не понял время: ${raw}. Нужно "YYYY-MM-DD HH:MM"`);
  return raw;
}

const CALL_FIELD_OPTIONS = {
  with: { type: 'string', multiple: true },
  guest: { type: 'string', multiple: true },
  at: { type: 'string' },
  duration: { type: 'string' },
  title: { type: 'string' },
  absent: { type: 'boolean' },
  dir: { type: 'string', multiple: true },
  summary: { type: 'string' },
  'for-me': { type: 'string', multiple: true },
  topic: { type: 'string', multiple: true },
  promise: { type: 'string', multiple: true },
  outcome: { type: 'string', multiple: true },
  open: { type: 'string', multiple: true },
  next: { type: 'string', multiple: true },
  recording: { type: 'string' },
  frame: { type: 'string', multiple: true },
} as const;

const CALL_EDIT_OPTIONS = {
  ...CALL_FIELD_OPTIONS,
  transcript: { type: 'string' },
  attended: { type: 'boolean' },
  read: { type: 'boolean' },
  unread: { type: 'boolean' },
  'promise-done': { type: 'string', multiple: true },
  'promise-undo': { type: 'string', multiple: true },
  'no-title': { type: 'boolean' },
  'no-dir': { type: 'boolean' },
  'no-guest': { type: 'boolean' },
  'no-for-me': { type: 'boolean' },
  'no-topic': { type: 'boolean' },
  'no-promise': { type: 'boolean' },
  'no-outcome': { type: 'boolean' },
  'no-open': { type: 'boolean' },
  'no-next': { type: 'boolean' },
  'no-recording': { type: 'boolean' },
  'no-frame': { type: 'boolean' },
} as const;

const TOPIC_EXAMPLE = 'Тема: "[мм:сс] Заголовок — текст", таймкод и « — текст» необязательны';
const PROMISE_EXAMPLE = 'Обещание: "@Имя Фамилия: что" для коллеги или "Имя: что" для гостя';
const FRAME_FLAG = /^(\S+?)(?:@(\d{1,2}(?::\d{2}){1,2}))?(?:\s+(.*))?$/;

interface CallFields {
  with?: string[];
  guest?: string[];
  at?: string;
  duration?: string;
  title?: string;
  absent?: boolean;
  dir?: string[];
  summary?: string;
  'for-me'?: string[];
  topic?: string[];
  promise?: string[];
  outcome?: string[];
  open?: string[];
  next?: string[];
  recording?: string;
}

interface FrameFlag {
  file: string;
  at?: number;
  caption: string;
}

function topicsOf(lines: readonly string[]): CallTopic[] {
  return lines.map(line => {
    const topic = parseTopicLine(line);
    if (topic === null) throw new Error(`Не понял тему «${line}». ${TOPIC_EXAMPLE}`);
    return topic;
  });
}

function promisesOf(state: WorklogState, lines: readonly string[]): NewCallPromise[] {
  return lines.map(line => {
    const promise = parsePromiseLine(withMentions(state, line));
    if (promise === null) throw new Error(`Не понял обещание «${line}». ${PROMISE_EXAMPLE}`);
    return promise;
  });
}

const FRAME_TAIL = /^(.*?)(?:@(\d{1,2}(?::\d{2}){1,2}))?$/;

function isFile(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** "FILE[@мм:сс] подпись": a path with spaces is the longest start that names a file */
function parseFrameFlag(line: string, exists: (file: string) => boolean): FrameFlag | null {
  const text = line.trim();
  const cuts = [...text.matchAll(/\s+/g)].map(space => ({ end: space.index, rest: space.index + space[0].length })).reverse();
  for (const cut of [{ end: text.length, rest: text.length }, ...cuts]) {
    const tail = FRAME_TAIL.exec(text.slice(0, cut.end));
    if (tail === null || !exists(path.resolve(tail[1]))) continue;
    const at = tail[2] === undefined ? undefined : parseTimecode(tail[2]);
    if (at === null) return null;
    return { file: path.resolve(tail[1]), ...(at === undefined ? {} : { at }), caption: text.slice(cut.rest).trim() };
  }
  // no file under any cut: with a time the path is all before it, so the error names the whole path
  const timed = /^(.*?)@(\d{1,2}(?::\d{2}){1,2})(?:\s+(.*))?$/.exec(text);
  const match = timed ?? FRAME_FLAG.exec(text);
  const at = match?.[2] === undefined ? undefined : parseTimecode(match[2]);
  if (match === null || at === null) return null;
  return { file: path.resolve(match[1]), ...(at === undefined ? {} : { at }), caption: (match[3] ?? '').trim() };
}

function frameFlagsOf(lines: readonly string[]): FrameFlag[] {
  return lines.map(line => {
    const flag = parseFrameFlag(line, isFile);
    if (flag === null) throw new Error(`Не понял кадр «${line}». Кадр: "FILE[@мм:сс] подпись"`);
    return flag;
  });
}

function callFieldsPatch(state: WorklogState, values: CallFields): CallPatch {
  const lines = (items: readonly string[]): string[] => items.map(line => withMentions(state, line));
  const patch: CallPatch = {};
  if (values.with !== undefined) patch.participantIds = values.with.map(ref => resolveColleague(state.colleagues, ref).id);
  if (values.guest !== undefined) patch.guests = values.guest;
  if (values.at !== undefined) patch.startedAt = parseStartedAt(values.at);
  if (values.duration !== undefined) patch.durationMin = Number(values.duration);
  if (values.title !== undefined) patch.title = values.title;
  if (values.absent) patch.attended = false;
  if (values.dir !== undefined) patch.directionIds = values.dir.map(ref => resolveDirection(state.directions, ref).id);
  if (values.summary !== undefined) patch.summary = withMentions(state, values.summary);
  if (values['for-me'] !== undefined) patch.forMe = lines(values['for-me']);
  if (values.topic !== undefined) patch.topics = topicsOf(lines(values.topic));
  if (values.promise !== undefined) patch.promises = promisesOf(state, values.promise);
  if (values.outcome !== undefined) patch.outcomes = lines(values.outcome);
  if (values.open !== undefined) patch.open = lines(values.open);
  if (values.next !== undefined) patch.next = lines(values.next);
  if (values.recording !== undefined) {
    if (values.recording.trim() === '') throw new Error('Пустой путь записи: --recording FILE, убрать запись — --no-recording');
    // a link (a recording in Kontur Talk) opens in the browser; a file is kept by its full path
    patch.recording = /^https:\/\//.test(values.recording) ? values.recording : path.resolve(values.recording);
  }
  return patch;
}

/** a transcript file as Worklog keeps it: Kontur Talk's own one becomes lines with the speakers' names */
async function transcriptFile(file: string): Promise<string> {
  const text = await readFile(file, 'utf8');
  return talkTranscript(text) ?? text;
}

async function importFrames(store: Store, callId: string, flags: readonly FrameFlag[], env: Env): Promise<CallFrame[]> {
  const frames: CallFrame[] = [];
  for (const flag of flags) {
    const file = await importFrame(flag.file, store.callFramesDir(callId), { ffmpegBin: env.transcribe?.ffmpegBin ?? 'ffmpeg' }, env.transcribeRun ?? spawnRunner);
    frames.push({ file, ...(flag.at === undefined ? {} : { at: flag.at }), caption: flag.caption });
  }
  return frames;
}

async function callAdd(args: string[], store: Store, env: Env): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { ...CALL_FIELD_OPTIONS, transcript: { type: 'string' } }, allowPositionals: true, strict: true });
  positionalsOf(positionals, 'call add');
  if (values.at === undefined) throw new Error(`Не указано --at. Использование: worklog ${USAGES['call add']}`);
  if ((values.with ?? []).length === 0 && (values.guest ?? []).length === 0) {
    throw new Error(`Нужен хотя бы один участник: --with или --guest. Использование: worklog ${USAGES['call add']}`);
  }
  const state = await store.read();
  const fields = callFieldsPatch(state, values);
  const frames = frameFlagsOf(values.frame ?? []);
  if (frames.length > MAX_CALL_FRAMES) throw new Error(`Кадров больше ${MAX_CALL_FRAMES}`);
  await requireFrameSources(frames);
  const call = await store.addCall({
    startedAt: parseStartedAt(values.at),
    durationMin: fields.durationMin ?? undefined,
    title: fields.title ?? undefined,
    participantIds: fields.participantIds ?? [],
    guests: fields.guests,
    directionIds: fields.directionIds,
    attended: fields.attended,
    summary: fields.summary,
    forMe: fields.forMe,
    topics: fields.topics,
    promises: fields.promises,
    outcomes: fields.outcomes,
    open: fields.open,
    next: fields.next,
    recording: fields.recording ?? undefined,
    transcript: values.transcript === undefined ? undefined : await transcriptFile(values.transcript),
  });
  if (frames.length > 0) {
    try {
      await store.updateCall(call.id, { frames: await importFrames(store, call.id, frames, env) });
    } catch (error) {
      throw new Error(`Созвон ${call.id} записан без кадров: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return call.id;
}

const CLEARABLE = [
  ['no-title', 'title'],
  ['no-dir', 'dir'],
  ['no-guest', 'guest'],
  ['no-for-me', 'for-me'],
  ['no-topic', 'topic'],
  ['no-promise', 'promise'],
  ['no-outcome', 'outcome'],
  ['no-open', 'open'],
  ['no-next', 'next'],
  ['no-recording', 'recording'],
  ['no-frame', 'frame'],
] as const;

async function requireFrameSources(flags: readonly FrameFlag[]): Promise<void> {
  for (const flag of flags) {
    try {
      await access(flag.file);
    } catch {
      throw new Error(`Нет файла: ${flag.file}`);
    }
  }
}

function promiseIdAt(call: Call, raw: string): string {
  const index = Number(raw);
  const promise = Number.isInteger(index) ? call.promises[index - 1] : undefined;
  if (promise === undefined) throw new Error(`Нет обещания с номером ${raw}: номера — из call show`);
  return promise.id;
}

async function callEdit(args: string[], store: Store, env: Env): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: CALL_EDIT_OPTIONS, allowPositionals: true, strict: true });
  const [id] = positionalsOf(positionals, 'call edit');
  const conflict = (values.absent && values.attended) || (values.read && values.unread) || CLEARABLE.some(([off, on]) => values[off] && values[on] !== undefined);
  if (conflict) throw new Error(`Нельзя одновременно задать и убрать одно поле. Использование: worklog ${USAGES['call edit']}`);
  const promiseMarks = values['promise-done'] !== undefined || values['promise-undo'] !== undefined;
  if (promiseMarks && (values.promise !== undefined || values['no-promise'])) {
    throw new Error('--promise-done и --promise-undo — отдельной командой после замены обещаний: номера берутся из call show');
  }
  const state = await store.read();
  const call = findCallById(state, id);
  const attendedAfter = values.absent ? false : values.attended ? true : call.attended;
  if ((values.read || values.unread) && attendedAfter) throw new Error('Созвон, где я был, всегда прочитан: --read и --unread только вместе с --absent или для созвона без меня');
  const patch = callFieldsPatch(state, values);
  if (values.transcript !== undefined) patch.transcript = await transcriptFile(values.transcript);
  if (values.attended) patch.attended = true;
  if (values['no-title']) patch.title = null;
  if (values['no-recording']) patch.recording = null;
  if (values['no-dir']) patch.directionIds = [];
  if (values['no-guest']) patch.guests = [];
  if (values['no-for-me']) patch.forMe = [];
  if (values['no-topic']) patch.topics = [];
  if (values['no-promise']) patch.promises = [];
  if (values['no-outcome']) patch.outcomes = [];
  if (values['no-open']) patch.open = [];
  if (values['no-next']) patch.next = [];
  if (values['no-frame']) patch.frames = [];
  const flags = frameFlagsOf(values.frame ?? []);
  if (call.frames.length + flags.length > MAX_CALL_FRAMES) throw new Error(`Кадров больше ${MAX_CALL_FRAMES}`);
  await requireFrameSources(flags);
  const done = (values['promise-done'] ?? []).map(raw => promiseIdAt(call, raw));
  const undone = (values['promise-undo'] ?? []).map(raw => promiseIdAt(call, raw));
  const marks = flags.length + done.length + undone.length + (values.read || values.unread ? 1 : 0);
  if (Object.keys(patch).length + marks === 0) throw new Error(`Нечего менять. Использование: worklog ${USAGES['call edit']}`);
  if (Object.keys(patch).length > 0) await store.updateCall(id, patch);
  if (flags.length > 0) await store.updateCall(id, { frames: [...call.frames, ...(await importFrames(store, id, flags, env))] });
  for (const promiseId of done) await store.setCallPromiseDone(id, promiseId, true);
  for (const promiseId of undone) await store.setCallPromiseDone(id, promiseId, false);
  if (values.read || values.unread) await store.setCallRead(id, values.read === true);
  const after = await store.read();
  return `Изменено: ${callListLine(findCallById(after, id), after)}`;
}

function findCallById(state: WorklogState, id: string): Call {
  const call = state.calls.find(c => c.id === id);
  if (call === undefined) throw new NotFoundError(`Созвон не найден: ${id}`);
  return call;
}

function callPeople(call: Call, state: WorklogState): string {
  const names = call.participantIds.map(id => state.colleagues.find(c => c.id === id)?.name ?? id);
  return [...names, ...call.guests.map(guest => `${guest} (гость)`)].join(', ');
}

function callText(call: Call, state: WorklogState, withTranscript: boolean): string {
  const head = [...(call.title === undefined ? [] : [call.title]), formatAt(call.startedAt), ...(call.durationMin === undefined ? [] : [`${call.durationMin} мин`]), callPeople(call, state)];
  const directions = call.directionIds.map(id => state.directions.find(d => d.id === id)?.title).filter(title => title !== undefined);
  if (directions.length > 0) head.push(directions.join(', '));
  if (!call.attended) head.push('меня не было');
  if (isCallUnread(call)) head.push('не прочитано');
  const lines = [`Созвон ${call.id}`, head.join(SEPARATOR)];
  const section = (title: string, items: readonly string[]): void => {
    if (items.length > 0) lines.push('', title, ...items.map(item => `  ${item}`));
  };
  section('О чём говорили:', call.summary === '' ? [] : [call.summary]);
  section('Касается меня:', call.forMe.map(line => `• ${line}`));
  section('Темы:', call.topics.map(formatTopicLine));
  section('Обещали:', call.promises.map((p, i) => `${i + 1}. ${p.doneAt === undefined ? '☐' : '☑'} ${formatPromiseLine(p, state.colleagues)}`));
  section('Договорились:', call.outcomes.map(line => `• ${line}`));
  section('Не решили:', call.open.map(line => `• ${line}`));
  section('На следующий раз:', call.next.map(line => `• ${line}`));
  if (call.recording !== undefined) lines.push('', `Запись: ${call.recording}`);
  section('Кадры:', call.frames.map(f => `${f.at === undefined ? '' : `[${formatTimecode(f.at)}] `}${f.file}${f.caption === '' ? '' : ` — ${f.caption}`}`));
  if (withTranscript && call.transcript !== '') lines.push('', 'Расшифровка:', formatTranscript(transcriptParagraphs(transcriptLines(call.transcript))));
  else if (call.transcript !== '') lines.push('', `Расшифровка: ${call.transcript.length} знаков (--transcript)`);
  return lines.join('\n');
}

async function callShow(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { transcript: { type: 'boolean' }, json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  const [id] = positionalsOf(positionals, 'call show');
  const state = await store.read();
  const call = findCallById(state, id);
  if (values.json) return json(values.transcript ? call : { ...call, transcript: undefined });
  return callText(call, state, values.transcript === true);
}

function callListLine(call: Call, state: WorklogState): string {
  const d = new Date(call.startedAt);
  const waiting = call.promises.filter(p => p.doneAt === undefined).length;
  return [
    call.id,
    `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`,
    call.title ?? callPeople(call, state),
    ...(call.durationMin === undefined ? [] : [`${call.durationMin} мин`]),
    ...(isCallUnread(call) ? ['не прочитано'] : []),
    ...(waiting > 0 ? [`ждём: ${waiting}`] : []),
  ].join(SEPARATOR);
}

async function callList(args: string[], store: Store): Promise<string> {
  const { values, positionals } = parseArgs({
    args,
    options: { search: { type: 'string' }, unread: { type: 'boolean' }, promises: { type: 'boolean' }, json: { type: 'boolean' } },
    allowPositionals: true,
    strict: true,
  });
  positionalsOf(positionals, 'call list');
  const state = await store.read();
  const calls = state.calls
    .filter(call => callMatches(call, values.search ?? '', state.colleagues))
    .filter(call => !values.unread || isCallUnread(call))
    .filter(call => !values.promises || call.promises.some(p => p.doneAt === undefined))
    .sort((a, b) => compareText(b.startedAt, a.startedAt));
  if (values.json) return json(calls.map(call => ({ ...call, transcript: undefined })));
  return calls.length === 0 ? 'Созвонов нет' : calls.map(call => callListLine(call, state)).join('\n');
}

async function callFrames(args: string[], _store: Store, env: Env): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  const [video] = positionalsOf(positionals, 'call frames');
  const config = { ffmpegBin: env.transcribe?.ffmpegBin ?? 'ffmpeg', tmpDir: env.transcribe?.tmpDir ?? tmpdir() };
  const result = await findFrameCandidates(video, config, env.transcribeRun ?? spawnRunner);
  if (values.json) return json(result);
  if (result.frames.length === 0) return `Смен картинки не нашёл: ${result.dir}`;
  return [`Кадры: ${result.dir}`, ...result.frames.map(f => `${formatTimecode(f.at)}  ${f.file}`)].join('\n');
}

async function callRm(args: string[], store: Store): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  const [id] = positionalsOf(positionals, 'call rm');
  await store.deleteCall(id);
  return 'Созвон удалён';
}

const NO_TALK = 'Толк не подключён: на странице «Интеграции» в Worklog укажите адрес своего пространства Толка и персональный ключ (Толк → аватар → Настройки → API ключи)';

async function secretOf(env: Env, service: string): Promise<string | null> {
  return env.readSecret === undefined ? null : env.readSecret(service);
}

const defaultTalkFetch: TalkFetch = async (url, init) => fetch(url, { headers: init.headers, redirect: 'error', signal: AbortSignal.timeout(30_000) });

/** a call's draft from its Kontur Talk recording: the agent writes it with call add after the user confirms */
async function callTalk(args: string[], _store: Store, env: Env): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  const [link] = positionalsOf(positionals, 'call talk');
  const origin = env.talkOrigin ?? null;
  if (origin === null) throw new Error(NO_TALK);
  talkRecordingRef(link, origin);
  const token = await (env.talkToken ?? (() => secretOf(env, env.talkService ?? TALK_TOKEN_SERVICE)))();
  if (token === null || token === '') throw new Error(NO_TALK);
  const recording = await fetchTalkRecording(link, { origin, token }, env.talkFetch ?? defaultTalkFetch);
  let transcriptFile: string | null = null;
  if (recording.transcript !== '') {
    const dir = await mkdtemp(path.join(env.transcribe?.tmpDir ?? tmpdir(), 'worklog-talk-'));
    transcriptFile = path.join(dir, 'transcript.txt');
    await writeFile(transcriptFile, recording.transcript);
  }
  if (values.json) return json({ ...recording, transcript: undefined, transcriptFile });
  const d = new Date(recording.startedAt);
  const replicas = recording.transcript === '' ? 0 : recording.transcript.split('\n').length;
  return [
    `Название: ${recording.title}`,
    `Начало: ${localDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`,
    `Длительность: ${recording.durationMin} мин`,
    `Участники: ${recording.participants.join(', ')}`,
    ...(recording.topics.length === 0 ? [] : ['Темы:', ...recording.topics.map(topic => `  ${formatTopicLine(topic)}`)]),
    transcriptFile === null ? 'Расшифровка: Толк ещё не готов, повторите позже' : `Расшифровка: ${transcriptFile} (${replicas} реплик)`,
    `Запись: ${recording.url}`,
  ].join('\n');
}

const NO_CHAT = 'Чат не подключён: на странице «Интеграции» в Worklog укажите адрес чата, свой user id и персональный токен (аватар → Учетная запись → Токены для личного доступа)';

const chatProgressOf = (env: Env): ((text: string) => void) => env.chatProgress ?? (text => void process.stderr.write(`${text}\n`));


/** the chat's address, the user id and the personal token: all three or the chat is not connected */
async function chatSpaceOf(env: Env): Promise<{ space: ChatSpace; fetch: ChatFetch }> {
  const origin = env.chatOrigin ?? null;
  const userId = env.chatUser?.trim() ?? '';
  if (origin === null || userId === '') throw new Error(NO_CHAT);
  const token = await (env.chatToken ?? (() => secretOf(env, env.chatService ?? CHAT_TOKEN_SERVICE)))();
  if (token === null || token === '') throw new Error(NO_CHAT);
  return { space: { origin, userId, token }, fetch: env.chatFetch ?? chatFetch };
}

/** the chat profile of a login and the link to talk to them */
async function chatPersonOf(loginOrName: string, env: Env): Promise<{ name: string; position?: string; team?: string; inactive?: true; link: string }> {
  const { space, fetch } = await chatSpaceOf(env);
  const options = { sleep: env.chatSleep, onProgress: chatProgressOf(env) };
  // a login is Latin; anything else is a name to look up
  const login = /^[a-z0-9._-]+$/i.test(loginOrName.trim()) ? loginOrName.trim() : await findChatLogin(loginOrName.trim(), space, fetch, options);
  const person = await fetchChatPerson(login, space, fetch, options);
  return { ...person, link: `${space.origin}/direct/${login}` };
}

function sinceDate(value: string): string {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim()) ?? [];
  const date = new Date(Number(year), Number(month) - 1, Number(day));
  if (year === undefined || localDate(date) !== value.trim()) throw new Error('--since: нужна дата YYYY-MM-DD');
  return value.trim();
}

/** a conversation to a file for the agent; with --mark-read the same call moves the colleague's «прочитано до» mark */
async function chatHistory(args: string[], store: Store, env: Env): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { since: { type: 'string' }, 'mark-read': { type: 'boolean' }, json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  const [target] = positionalsOf(positionals, 'chat history');
  const since = values.since === undefined ? undefined : sinceDate(values.since);
  const isLink = target.startsWith('https://');
  if (values['mark-read'] && isLink) throw new Error('--mark-read — только для коллеги');
  const { space, fetch } = await chatSpaceOf(env);
  const colleague = isLink ? null : resolveColleague((await store.read()).colleagues, target);
  const link = colleague === null ? target : colleague.chat;
  if (colleague !== null && !link) throw new Error(`У ${colleague.name} нет ссылки на переписку: colleague edit <ref> --chat <ссылка> или --from-chat <логин>`);
  const room = chatRoomRef(link ?? target, space.origin);
  const options = { sleep: env.chatSleep, onProgress: chatProgressOf(env) };
  const threadOf = isLink ? chatMessageId(target) : null;
  const messages = threadOf === null ? await fetchChatHistory(room, space, fetch, since ?? colleague?.chatReadAt, options) : await fetchChatThread(threadOf, space, fetch, since, options);
  const first = messages.at(0);
  const last = messages.at(-1);
  if (first === undefined || last === undefined) return values.json ? json({ count: 0, file: null }) : 'Новых сообщений нет';
  const dir = await mkdtemp(path.join(env.transcribe?.tmpDir ?? tmpdir(), 'worklog-chat-'));
  const file = path.join(dir, 'chat.txt');
  await writeFile(file, `${chatLines(messages)}\n`);
  if (colleague !== null && values['mark-read']) await store.updateColleague(colleague.id, { chatReadAt: last.at });
  const marked = colleague !== null && values['mark-read'];
  const from = localDate(new Date(first.at));
  const to = localDate(new Date(last.at));
  const messageLink = chatMessageLink(link ?? target, '<id>');
  const unknown = withoutCard(chatPeople(messages), (await store.read()).colleagues, space.origin);
  if (values.json) return json({ file, count: messages.length, from, to, messageLink, unknown, ...(marked ? { readAt: last.at } : {}) });
  return [
    `Переписка: ${file}`,
    `Сообщений: ${messages.length}, с ${from} по ${to}`,
    `Ссылка на сообщение: ${messageLink}`,
    ...(marked ? [`Прочитано до: ${formatAt(last.at)}`] : []),
    ...(unknown.length === 0 ? [] : [`${WITHOUT_CARD}${unknown.map(p => `${p.name} (${p.login})`).join(', ')} — colleague add --from-chat <логин>`]),
  ].join('\n');
}

const WITHOUT_CARD = 'Без карточки: ';

/** people of a conversation no colleague is: by the login in the colleague's chat link or by the same name */
function withoutCard(people: { login: string; name: string }[], colleagues: readonly Colleague[], origin: string): { login: string; name: string }[] {
  return people.filter(p => !colleagues.some(c => chatDirectName(c.chat, origin) === p.login || c.name.toLowerCase() === p.name.toLowerCase()));
}

/** every direct conversation with messages, the latest first, with the colleague it belongs to and whether there is anything after their mark */
async function chatList(args: string[], store: Store, env: Env): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  positionalsOf(positionals, 'chat list');
  const { space, fetch } = await chatSpaceOf(env);
  const directs = await fetchChatDirects(space, fetch, { sleep: env.chatSleep, onProgress: chatProgressOf(env) });
  const colleagues = (await store.read()).colleagues;
  const rows = directs.map(direct => {
    const colleague = directColleague(direct, colleagues, space.origin);
    return { ...direct, link: `${space.origin}/direct/${direct.roomId}`, ...(colleague === undefined ? {} : { colleague: colleague.name, unread: isDirectUnread(direct, colleague) }) };
  });
  if (values.json) return json(rows);
  if (rows.length === 0) return 'Личных переписок нет';
  return rows
    .map(row => {
      const who = row.colleague === undefined ? 'нет карточки' : `@${row.colleague}${row.unread ? ', есть непрочитанное' : ''}`;
      return `${row.lastAt === undefined ? '—' : localDate(new Date(row.lastAt))}  ${row.login}  ${row.messages} сообщ.  ${who}`;
    })
    .join('\n');
}

/** every colleague's conversation with something after their mark, in one file; people with messages and no card by login */
async function chatUnread(args: string[], store: Store, env: Env): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { 'mark-read': { type: 'boolean' }, json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  positionalsOf(positionals, 'chat unread');
  const { space, fetch } = await chatSpaceOf(env);
  const options = { sleep: env.chatSleep, onProgress: chatProgressOf(env) };
  const directs = await fetchChatDirects(space, fetch, options);
  const colleagues = (await store.read()).colleagues;
  const sections: { colleague: Colleague; link: string; messages: Awaited<ReturnType<typeof fetchChatHistory>> }[] = [];
  const unknown: ({ login: string; messages: number } | { login: string; name: string })[] = [];
  for (const direct of directs) {
    const colleague = directColleague(direct, colleagues, space.origin);
    if (colleague === undefined) unknown.push({ login: direct.login, messages: direct.messages });
    if (colleague === undefined || colleague.archivedAt !== undefined || !colleague.chat || !isDirectUnread(direct, colleague)) continue;
    const messages = await fetchChatHistory(chatRoomRef(colleague.chat, space.origin), space, fetch, colleague.chatReadAt, options);
    if (messages.length > 0) sections.push({ colleague, link: colleague.chat, messages });
  }
  const known = new Set(unknown.map(u => u.login));
  for (const person of withoutCard(chatPeople(sections.flatMap(s => s.messages)), colleagues, space.origin)) if (!known.has(person.login)) unknown.push(person);
  const rows = sections.map(({ colleague, link, messages }) => ({ colleague: colleague.name, count: messages.length, from: localDate(new Date(messages[0].at)), to: localDate(new Date(messages[messages.length - 1].at)), messageLink: chatMessageLink(link, '<id>') }));
  let file: string | null = null;
  if (sections.length > 0) {
    const dir = await mkdtemp(path.join(env.transcribe?.tmpDir ?? tmpdir(), 'worklog-chat-'));
    file = path.join(dir, 'chats.txt');
    await writeFile(file, sections.map(s => `=== @${s.colleague.name} · ${s.link} ===\n${chatLines(s.messages)}\n`).join('\n'));
  }
  if (values['mark-read']) for (const s of sections) await store.updateColleague(s.colleague.id, { chatReadAt: s.messages[s.messages.length - 1].at });
  if (values.json) return json({ file, colleagues: rows, unknown });
  const unknownLine = unknown.length === 0 ? [] : [`${WITHOUT_CARD}${unknown.map(u => ('messages' in u ? `${u.login} (${u.messages} сообщ.)` : `${u.name} (${u.login})`)).join(', ')} — colleague add --from-chat <логин>`];
  if (file === null) return ['Новых сообщений нет', ...unknownLine].join('\n');
  return [
    `Переписки: ${file}`,
    ...rows.map(r => `@${r.colleague}: ${r.count} сообщ., с ${r.from} по ${r.to} · ${r.messageLink}`),
    ...unknownLine,
    ...(values['mark-read'] ? [`Прочитано до: отмечено у ${sections.length}`] : []),
  ].join('\n');
}

async function callTranscribe(args: string[], _store: Store, env: Env): Promise<string> {
  const { values, positionals } = parseArgs({ args, options: { json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  const [video] = positionalsOf(positionals, 'call transcribe');
  if (env.transcribe === undefined) throw new Error(TRANSCRIBE_NOT_SET);
  const result = await transcribe(video, env.transcribe, env.transcribeRun ?? spawnRunner);
  if (values.json) return json(result);
  return [`Расшифровка: ${result.transcriptPath}`, ...(result.durationMin === null ? [] : [`Длительность: ${result.durationMin} мин`])].join('\n');
}
