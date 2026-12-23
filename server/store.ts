import { access, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import type {
  DirectionBranch,
  JiraMergeRequest,
  TicketSubtask,
  Agreement,
  Call,
  CallFrame,
  CallPromise,
  CallTopic,
  ChecklistStage,
  Colleague,
  AgentRequest,
  AgentRun,
  Profile,
  ProfileLinkGroup,
  Direction,
  EventSource,
  Link,
  LinkKind,
  Note,
  NoteFile,
  NoteUrl,
  QuickLink,
  QuickLinkGroup,
  RepeatDay,
  RepeatRule,
  Stage,
  Status,
  Ticket,
  TicketJira,
  Todo,
  WorkEvent,
  WorklogState,
  Onboarding,
  OnboardingPatch,
  Focus,
  FocusAction,
  FocusData,
} from '../shared/model.ts';
import {
  EMPTY_FOCUS,
  MAX_CALL_FRAMES,
  mergePromises,
  FOCUS_PHASES,
  advanceFocus,
  applyFocusAction,
  AGENT_TEMPLATES,
  INTEGRATION_TASKS,
  AGENTS,
  AGENT_TEMPLATE_LABELS,
  AGENT_TEMPLATES_NEEDING_EXTRA,
  DIRECTIONLESS_TEMPLATES,
  EVENT_KINDS,
  EVENT_SOURCES,
  LINK_KINDS,
  REPEAT_DAYS,
  STAGES,
  STATUSES,
  STATUS_LABELS,
  agentContext,
  agentPrompt,
  agentRunTitle,
  clampIndex,
  detectLinkKind,
  directionBranch,
  templateBranch,
  isChildBranch,
  mergeRequestTitle,
  directionStage,
  dueRepeats,
  liftDayTodos,
  exampleData,
  isExample,
  isBranchName,
  isJiraLed,
  jiraStage,
  isSafeRelativePath,
  localDate,
  markClearedText,
  markOf,
  mergeRequestNumber,
  sameMergeRequest,
  mergeRequestUrl,
  moveInList,
  normalizeTicketKey,
  parseBirthday,
  renderMentions,
  unlinkMentions,
  parseTime,
  placeDirection,
  repeatDayOf,
  stageOf,
  ticketFromKey,
  todoLabel,
  withScheme,
} from '../shared/model.ts';
import { DataError, isErrorCode, readdirIfExists, readJsonFile, withLock, writeJsonAtomic, writeTextAtomic } from './fs-utils.ts';
import type { Guard } from './guards.ts';
import { arrayOf, isLineNumber, isOptionalString, isRecord, isString, isStringArray, oneOf } from './guards.ts';
import { parseNote, serializeNote } from './note-file.ts';
import { parseCall, serializeCall } from './call-file.ts';

const DIRECTIONS_DIR = 'directions';
const TODOS_FILE = 'todos.json';
const REPEATS_FILE = 'repeats.json';
const LINKS_FILE = 'links.json';
/** what earlier versions kept for the daily */
const OLD_DAILY_PATHS = ['dailies', 'daily-draft.json'] as const;
const ONBOARDING_FILE = 'onboarding.json';
const FOCUS_FILE = 'focus.json';
const FOCUS_REFUSALS: Record<FocusAction, string> = {
  start: 'Не указано дело',
  pause: 'Сейчас нельзя: помидор не идёт',
  resume: 'Сейчас нельзя: помидор не на паузе',
  stop: 'Сейчас нельзя: помидор не идёт',
  'skip-break': 'Сейчас нельзя: перерыва нет',
  clear: '',
};
const JSON_EXT = '.json';
const NOTES_DIR = 'notes';
const NOTE_EXT = '.md';
const FRAME_FILE = /^[a-z0-9]+\.jpg$/;
const RUNS_DIR = 'runs';
const COLLEAGUES_FILE = 'colleagues.json';
const AGREEMENTS_FILE = 'agreements.json';
const CALLS_DIR = 'calls';
const STRAY_FRAME_AGE_MS = 60 * 60 * 1000;
const COLLEAGUE_TEXT_FIELDS = ['position', 'team', 'contact', 'note'] as const;
type ColleagueTextField = (typeof COLLEAGUE_TEXT_FIELDS)[number];
const NAME_FORBIDDEN = /[[\]\n"\\]/;

export class NotFoundError extends Error {}

export class ValidationError extends Error {}

export class ConflictError extends Error {}

/** One data file around a commit: its compact JSON (a note: its file text) before and after, null when it does not exist */
export interface FileChange {
  file: string;
  before: string | null;
  after: string | null;
}

export type CommitListener = (changes: FileChange[]) => void;

const ID_RANDOM_LENGTH = 4;
const BASE36 = 36;
const DUE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function newId(now: number = Date.now(), random: (max: number) => number = randomInt): string {
  let suffix = '';
  for (let i = 0; i < ID_RANDOM_LENGTH; i++) suffix += random(BASE36).toString(BASE36);
  return now.toString(BASE36) + suffix;
}

/** a ticket as Jira gave it in one poll */
export interface JiraIssue {
  key: string;
  status: string;
  segments: string[];
  /** none means none */
  subtasks?: TicketSubtask[];
}

export interface NewDirectionInput {
  title: string;
  status?: Status;
  ticketKeys?: string[];
  waitingFor?: string;
}

export interface NewTodoInput {
  text: string;
  directionId?: string;
  requestedBy?: string;
  due?: string;
  /** the due date is the day to do it on */
  onDay?: boolean;
  url?: string;
  time?: string;
  callId?: string;
  note?: string;
}

export interface DirectionPatch {
  title?: string;
  waitingFor?: string | null;
  /** null or blank: back to the search and the template */
  branch?: string | null;
}

export interface NoteInput {
  title: string;
  body?: string;
  directionIds?: string[];
  files?: NoteFile[];
  urls?: NoteUrl[];
  /** null makes it a plain note again */
  beforeStage?: ChecklistStage | null;
}

/** `verified`: the user confirmed the note is still true */
export type NotePatch = Partial<NoteInput> & { verified?: true };

export interface NewRepeatInput {
  text: string;
  days: RepeatDay[];
  directionId?: string;
  requestedBy?: string;
  url?: string;
  time?: string;
}

export interface RepeatPatch {
  url?: string | null;
  time?: string | null;
}

export interface TodoPatch {
  done?: boolean;
  text?: string;
  directionId?: string | null;
  requestedBy?: string | null;
  due?: string | null;
  onDay?: boolean;
  url?: string | null;
  time?: string | null;
  note?: string | null;
  background?: boolean;
  callId?: string | null;
}

export interface ColleagueInput {
  name: string;
  position?: string;
  team?: string;
  areas?: string[];
  contact?: string;
  birthday?: string;
  note?: string;
  chat?: string;
}

export interface ColleaguePatch {
  name?: string;
  position?: string | null;
  team?: string | null;
  areas?: string[];
  contact?: string | null;
  birthday?: string | null;
  note?: string | null;
  chat?: string | null;
  chatReadAt?: string | null;
  archived?: boolean;
}

export interface AgreementInput {
  text: string;
  participantIds: string[];
  date?: string;
  directionId?: string;
  url?: string;
}

export interface AgreementPatch {
  text?: string;
  participantIds?: string[];
  date?: string;
  directionId?: string | null;
  url?: string | null;
}

export type NewCallPromise = Omit<CallPromise, 'id' | 'doneAt'>;

export interface CallInput {
  startedAt: string;
  durationMin?: number;
  title?: string;
  participantIds: string[];
  guests?: string[];
  directionIds?: string[];
  attended?: boolean;
  summary?: string;
  forMe?: string[];
  topics?: CallTopic[];
  promises?: NewCallPromise[];
  outcomes?: string[];
  open?: string[];
  next?: string[];
  recording?: string;
  transcript?: string;
}

/** undefined leaves a field, null removes it; lists are replaced whole */
export interface CallPatch {
  title?: string | null;
  startedAt?: string;
  durationMin?: number | null;
  participantIds?: string[];
  guests?: string[];
  directionIds?: string[];
  attended?: boolean;
  summary?: string;
  forMe?: string[];
  topics?: CallTopic[];
  promises?: NewCallPromise[];
  outcomes?: string[];
  open?: string[];
  next?: string[];
  recording?: string | null;
  frames?: CallFrame[];
  transcript?: string;
}

export interface StoreOptions {
  onCommit?: CommitListener;
  profile?: Profile | null;
}

export class Store {
  private readonly dataDir: string;
  private readonly onCommit: CommitListener | undefined;
  readonly profile: Profile | null;

  constructor(dataDir: string, options: StoreOptions = {}) {
    this.dataDir = dataDir;
    this.onCommit = options.onCommit;
    this.profile = options.profile ?? null;
  }

  read(): Promise<WorklogState> {
    return readState(this.dataDir);
  }

  mutate<T>(fn: (s: WorklogState) => NotPromise<T>): Promise<T> {
    return withLock(this.dataDir, async () => {
      const state = await readState(this.dataDir);
      const before = fileTexts(this.dataDir, state);

      const result = fn(state);
      if (isThenable(result)) {
        // changes made after an await would be lost silently
        Promise.resolve(result).catch(() => undefined);
        throw new Error('mutate: функция изменения должна быть синхронной');
      }
      assertUniqueDirectionIds(state.directions);

      const after = fileTexts(this.dataDir, state);
      const changes: FileChange[] = [];
      for (const [file, text] of after) {
        const old = before.get(file) ?? null;
        if (old !== text) changes.push({ file, before: old, after: text });
      }
      for (const [file, text] of before) {
        if (!after.has(file)) changes.push({ file, before: text, after: null });
      }
      await writeFiles(changes.map(change => ({ file: change.file, text: change.after })));
      if (changes.length > 0) this.onCommit?.(changes);
      return result;
    });
  }

  /** Puts each file back to its `before` (`back`) or `after` (`forward`) text; false and no writes if any file no longer holds the other one */
  restore(changes: readonly FileChange[], direction: 'back' | 'forward'): Promise<boolean> {
    return withLock(this.dataDir, async () => {
      const current = fileTexts(this.dataDir, await readState(this.dataDir));
      const writes: { file: string; text: string | null }[] = [];
      for (const change of changes) {
        const [expected, target] = direction === 'back' ? [change.after, change.before] : [change.before, change.after];
        const now = current.get(change.file) ?? null;
        const text = now === expected ? target : withJiraOf(now, expected, target);
        if (text === undefined) return false;
        writes.push({ file: change.file, text });
      }
      await writeFiles(writes);
      return true;
    });
  }

  async createDirection(input: NewDirectionInput): Promise<Direction> {
    const title = requireText(input.title, 'Название');
    const status = input.status ?? 'in_progress';
    const tickets = uniqueTickets((input.ticketKeys ?? []).map(key => parseTicketKey(key, this.profile)));
    const waitingFor = status === 'waiting' ? optionalText(input.waitingFor) : undefined;
    return this.mutate(s => {
      const now = nowIso();
      const direction: Direction = {
        id: newId(),
        title,
        status,
        ...(waitingFor === undefined ? {} : { waitingFor }),
        tickets,
        links: [],
        events: [],
        order: s.directions.filter(d => d.status === status).length,
        stage: stageOf(status) ?? 'in_progress',
        createdAt: now,
        updatedAt: now,
        ...(status === 'done' ? { doneAt: now } : {}),
      };
      s.directions.push(direction);
      return direction;
    });
  }

  /** null or blank: back to the search and the template */
  async setDirectionBranch(id: string, branch: string | null): Promise<Direction> {
    return this.patchDirection(id, { branch });
  }

  async renameDirection(id: string, title: string): Promise<Direction> {
    return this.patchDirection(id, { title });
  }

  async patchDirection(id: string, patch: DirectionPatch): Promise<Direction> {
    const title = patch.title === undefined ? undefined : requireText(patch.title, 'Название');
    const branch = patch.branch === undefined ? undefined : (patch.branch?.trim() ?? '');
    if (branch !== undefined && branch !== '' && !isBranchName(branch)) throw new ValidationError(`Некорректное имя ветки: ${branch}`);
    return this.mutate(s => {
      const direction = findDirection(s, id);
      if (title === undefined && patch.waitingFor === undefined && branch === undefined) return direction;
      if (branch !== undefined) applyBranch(direction, branch, this.profile);
      if (title !== undefined) direction.title = title;
      if (patch.waitingFor !== undefined) applyWaitingFor(direction, patch.waitingFor);
      direction.updatedAt = nowIso();
      return direction;
    });
  }

  async setStatus(id: string, status: Status, opts: { waitingFor?: string | null; index?: number } = {}): Promise<Direction> {
    return this.mutate(s => {
      const direction = findDirection(s, id);
      if (isJiraLed(direction) && markOf(status) === null && status !== direction.status) throw new ValidationError(jiraStageRefusal(direction));
      if (markOf(direction.status) !== null && stageOf(status) === directionStage(direction)) return unmark(s, direction, opts.index);
      direction.stage = stageOf(status) ?? directionStage(direction);
      const changed = direction.status !== status;
      if (opts.waitingFor !== undefined) applyWaitingFor(direction, opts.waitingFor);
      if (changed && status !== 'waiting') delete direction.waitingFor;
      if (changed) {
        const label = STATUS_LABELS[status];
        const text = status === 'waiting' && direction.waitingFor ? `Статус: ${label} · ${direction.waitingFor}` : `Статус: ${label}`;
        direction.events.push(newEvent(text, 'system', 'status'));
        if (status === 'done') direction.doneAt = nowIso();
        else delete direction.doneAt;
      }
      direction.updatedAt = nowIso();
      s.directions = placeDirection(s.directions, id, status, opts.index ?? columnEnd(s, status, id));
      return findDirection(s, id);
    });
  }

  /** Takes «Жду» or «Отложено» off: the direction goes to the end of its stage's column */
  async clearMark(id: string): Promise<Direction> {
    return this.mutate(s => unmark(s, findDirection(s, id)));
  }

  /** `day` is YYYY-MM-DD; kept as local noon so it stays on that day in any time zone shift */
  async setDoneDate(id: string, day: string): Promise<Direction> {
    const [year, month, date] = requireDay(day, 'Дата должна').split('-').map(Number);
    return this.mutate(s => {
      const direction = findDirection(s, id);
      if (direction.status !== 'done') throw new ValidationError(`Направление не в статусе «Готово»: ${direction.title}`);
      direction.doneAt = new Date(year, month - 1, date, 12).toISOString();
      direction.updatedAt = nowIso();
      return direction;
    });
  }

  async addEvent(id: string, text: string, source: EventSource): Promise<WorkEvent> {
    const trimmed = requireText(text, 'Текст события');
    return this.mutate(s => {
      const direction = findDirection(s, id);
      const event = newEvent(trimmed, source, 'note');
      direction.events.push(event);
      direction.updatedAt = event.at;
      return event;
    });
  }

  async addTicket(id: string, rawKey: string): Promise<Ticket> {
    const ticket = parseTicketKey(rawKey, this.profile);
    return this.mutate(s => {
      const direction = findDirection(s, id);
      const existing = direction.tickets.find(t => t.key === ticket.key);
      if (existing) return existing;
      direction.tickets.push(ticket);
      direction.updatedAt = nowIso();
      if (direction.status !== 'done') applyStage(s, direction, direction.updatedAt, this.profile);
      return ticket;
    });
  }

  async removeTicket(id: string, key: string): Promise<void> {
    const normalized = normalizeTicketKey(key) ?? key;
    return this.mutate(s => {
      const direction = findDirection(s, id);
      const tickets = direction.tickets.filter(t => t.key !== normalized);
      if (tickets.length === direction.tickets.length) return;
      direction.tickets = tickets;
      direction.updatedAt = nowIso();
      if (direction.status !== 'done') applyStage(s, direction, direction.updatedAt, this.profile);
    });
  }

  /** Statuses and Segment from a Jira poll; a changed status of a known ticket goes to the feed. Returns how many tickets changed */
  async applyJira(issues: readonly JiraIssue[], at: string): Promise<number> {
    const byKey = new Map(issues.map(issue => [issue.key, issue]));
    return this.mutate(s => {
      let changed = 0;
      // by id: a direction that changes column is replaced in s.directions
      for (const id of s.directions.map(d => d.id)) {
        const direction = findDirection(s, id);
        // the example's tickets are fake: no Jira link, no status
        if (direction.status === 'done' || isExample(direction)) continue;
        const ticketEvents: WorkEvent[] = [];
        direction.tickets = direction.tickets.map(ticket => filledTicket(ticket, this.profile));
        for (const ticket of direction.tickets) {
          const issue = byKey.get(ticket.key);
          if (issue === undefined || !jiraChanged(ticket.jira, issue)) continue;
          if (ticket.jira !== undefined && ticket.jira.status !== issue.status) {
            ticketEvents.push({ ...newEvent(`${ticket.key}: ${ticket.jira.status} → ${issue.status}`, 'jira', 'jira-status'), at });
          }
          ticket.jira = { status: issue.status, segments: [...issue.segments], at, ...(issue.subtasks === undefined || issue.subtasks.length === 0 ? {} : { subtasks: issue.subtasks.map(subtask => ({ ...subtask })) }) };
          changed++;
        }
        applyStage(s, direction, at, this.profile, ticketEvents);
      }
      return changed;
    });
  }

  /** ticket key → its merge requests in Jira; marks the tickets of open directions and adds the MRs they lack. Returns how many links were added */
  async applyJiraLinks(found: ReadonlyMap<string, readonly JiraMergeRequest[]>, at: string): Promise<number> {
    return this.mutate(s => {
      let added = 0;
      for (const direction of s.directions) {
        if (direction.status === 'done' || isExample(direction)) continue;
        for (const ticket of direction.tickets) {
          const mergeRequests = found.get(ticket.key);
          if (mergeRequests === undefined || ticket.linksCheckedAt !== undefined) continue;
          ticket.linksCheckedAt = at;
          for (const mr of mergeRequests) {
            const id = mergeRequestNumber(mr.url);
            if (id === null || direction.links.some(link => sameMergeRequest(link.url, mr.url))) continue;
            direction.links.push({ title: `MR !${id}`, url: mr.url, kind: 'mr', ...(mr.title === '' ? {} : { description: mr.title }) });
            added++;
          }
        }
      }
      return added;
    });
  }

  /** direction id → its branches; each MR becomes a link once, the base branch named by the tickets; returns how many links were added or renamed */
  async applyMergeRequests(found: ReadonlyMap<string, readonly DirectionBranch[]>): Promise<number> {
    return this.mutate(s => {
      let added = 0;
      for (const direction of s.directions) {
        const base = directionBranch(direction, this.profile);
        if (direction.status === 'done' || isExample(direction) || base === null) continue;
        for (const branch of found.get(direction.id) ?? []) {
          if (branch.name !== base && !isChildBranch(base, branch.name)) continue;
          const id = branch.mr;
          const url = id === null ? null : mergeRequestUrl(id, this.profile);
          if (id === null || url === null) continue;
          const title = mergeRequestTitle(id, base, branch.name);
          const known = direction.links.find(link => sameMergeRequest(link.url, url));
          // a child branch's MR taken from Jira first gets the branch's tail
          if (known !== undefined && known.title === `MR !${id}` && known.title !== title) {
            known.title = title;
            added++;
          }
          if (known !== undefined) continue;
          direction.links.push({ title, url, kind: 'mr' });
          added++;
        }
      }
      return added;
    });
  }

  /** direction id → the one branch found in origin; only open directions without a branch, with tickets of the profile's projects */
  async applyFoundBranches(found: ReadonlyMap<string, string>): Promise<number> {
    return this.mutate(s => {
      let added = 0;
      for (const direction of s.directions) {
        const name = found.get(direction.id);
        if (name === undefined || direction.branch !== undefined || direction.status === 'done' || isExample(direction)) continue;
        if (templateBranch(direction.tickets, this.profile) === null) continue;
        direction.branch = name;
        added++;
      }
      return added;
    });
  }

  async addLink(id: string, input: { url: string; title?: string; kind?: LinkKind; description?: string }): Promise<Link> {
    const url = withScheme(requireText(input.url, 'Ссылка'));
    const link: Link = { title: optionalText(input.title) ?? url, url, kind: input.kind ?? detectLinkKind(url, this.profile) };
    const description = optionalText(input.description);
    if (description !== undefined) link.description = description;
    return this.mutate(s => {
      const direction = findDirection(s, id);
      const existing = direction.links.find(l => l.url === url);
      if (existing) return existing;
      direction.links.push(link);
      direction.updatedAt = nowIso();
      return link;
    });
  }

  async setLinkDescription(id: string, url: string, description: string | null): Promise<Link> {
    return this.mutate(s => {
      const direction = findDirection(s, id);
      const link = direction.links.find(l => l.url === url);
      if (!link) throw new NotFoundError(`Ссылка не найдена: ${url}`);
      if (applyDescription(link, description)) direction.updatedAt = nowIso();
      return link;
    });
  }

  async removeLink(id: string, url: string): Promise<void> {
    return this.mutate(s => {
      const direction = findDirection(s, id);
      const links = direction.links.filter(l => l.url !== url);
      if (links.length === direction.links.length) return;
      direction.links = links;
      direction.updatedAt = nowIso();
    });
  }

  /** the onboarding example, once, into data that has nothing yet; sidebar links from the profile do not count */
  async seedExample(now: Date = new Date()): Promise<boolean> {
    return this.mutate(s => {
      const onboarding = s.onboarding ?? {};
      if (onboarding.exampleCreatedAt !== undefined || s.directions.length > 0 || s.todos.length > 0 || s.notes.length > 0) return false;
      const at = now.toISOString();
      const { direction, todo, note } = exampleData(this.profile, at, () => newId());
      s.directions.push(direction);
      s.todos.push(todo);
      s.notes.push(note);
      s.onboarding = { ...onboarding, exampleCreatedAt: at };
      return true;
    });
  }

  async setOnboarding(patch: OnboardingPatch, now: Date = new Date()): Promise<Onboarding> {
    return this.mutate(s => {
      const next: Onboarding = { ...(s.onboarding ?? {}) };
      if (patch.tourClosed === true) next.tourClosedAt = now.toISOString();
      else if (patch.tourClosed === false) delete next.tourClosedAt;
      if (patch.stepsHidden === true) next.stepsHidden = true;
      else if (patch.stepsHidden === false) delete next.stepsHidden;
      if (patch.stepsDone === true) next.stepsDoneAt ??= now.toISOString();
      else if (patch.stepsDone === false) delete next.stepsDoneAt;
      if (patch.tabsRead === true) next.tabsReadAt ??= now.toISOString();
      else if (patch.tabsRead === false) delete next.tabsReadAt;
      if (patch.whatsNewSeen !== undefined) next.whatsNewSeen = requireText(patch.whatsNewSeen, 'Выпуск «Что нового»');
      s.onboarding = next;
      return next;
    });
  }

  /** the first step about Chrome tabs; the first time stays */
  async markTabsRead(now: Date = new Date()): Promise<void> {
    return this.mutate(s => {
      const onboarding = s.onboarding ?? {};
      if (onboarding.tabsReadAt !== undefined) return;
      s.onboarding = { ...onboarding, tabsReadAt: now.toISOString() };
    });
  }

  /** everything of `id` moves into `intoId`, which keeps its title, column and own branch; `id` is gone */
  async mergeDirection(id: string, intoId: string): Promise<Direction> {
    if (id === intoId) throw new ValidationError('Направление нельзя объединить с самим собой');
    return this.mutate(s => {
      const from = findDirection(s, id);
      const into = findDirection(s, intoId);
      if (isExample(from) || isExample(into)) throw new ValidationError('Объединять с примером нельзя');
      const keys = new Set(into.tickets.map(ticket => ticket.key));
      into.tickets.push(...from.tickets.filter(ticket => !keys.has(ticket.key)));
      into.links.push(...from.links.filter(link => !into.links.some(other => sameMergeRequest(other.url, link.url))));
      into.events = [...into.events, ...from.events].sort((a, b) => a.at.localeCompare(b.at));
      into.events.push(newEvent(`Объединено с «${from.title}»`, 'system', 'note'));
      if (into.branch === undefined && from.branch !== undefined) into.branch = from.branch;
      into.updatedAt = nowIso();
      const moved = (directionId: string | undefined): boolean => directionId === id;
      for (const todo of s.todos) if (moved(todo.directionId)) todo.directionId = intoId;
      for (const rule of s.repeats) if (moved(rule.directionId)) rule.directionId = intoId;
      for (const agreement of s.agreements) if (moved(agreement.directionId)) agreement.directionId = intoId;
      for (const run of s.runs) if (moved(run.directionId)) run.directionId = intoId;
      const retarget = (ids: string[]): string[] => [...new Set(ids.map(other => (other === id ? intoId : other)))];
      for (const note of s.notes) if (note.directionIds.includes(id)) note.directionIds = retarget(note.directionIds);
      for (const call of s.calls) if (call.directionIds.includes(id)) call.directionIds = retarget(call.directionIds);
      s.directions = s.directions.filter(d => d.id !== id);
      if (into.status !== 'done') applyStage(s, into, into.updatedAt, this.profile);
      return into;
    });
  }

  async deleteDirection(id: string): Promise<void> {
    return this.mutate(s => {
      // the example takes its own todo and note with it: they mean nothing without it
      if (isExample(findDirection(s, id))) {
        const examples = new Set(s.directions.filter(isExample).map(d => d.id));
        s.todos = s.todos.filter(todo => todo.directionId !== id);
        // a note also about an own direction is the user's: it is only unlinked below
        s.notes = s.notes.filter(note => !note.directionIds.includes(id) || note.directionIds.some(other => !examples.has(other)));
      }
      s.directions = s.directions.filter(d => d.id !== id);
      for (const note of s.notes) {
        if (note.directionIds.includes(id)) note.directionIds = note.directionIds.filter(d => d !== id);
      }
      s.todos = s.todos.map(todo => {
        if (todo.directionId !== id) return todo;
        const copy = { ...todo };
        delete copy.directionId;
        return copy;
      });
      for (const rule of s.repeats) if (rule.directionId === id) delete rule.directionId;
      for (const call of s.calls) if (call.directionIds.includes(id)) call.directionIds = call.directionIds.filter(d => d !== id);
      for (const agreement of s.agreements) if (agreement.directionId === id) delete agreement.directionId;
    });
  }

  async createColleague(input: ColleagueInput): Promise<Colleague> {
    const name = requireColleagueName(input.name);
    const birthday = input.birthday === undefined ? undefined : requireBirthday(input.birthday);
    const chat = input.chat === undefined ? undefined : requireChatUrl(input.chat);
    return this.mutate(s => {
      requireUniqueName(s, name, null);
      const at = nowIso();
      const colleague: Colleague = { id: newId(), name, areas: checkedAreas(input.areas ?? []), createdAt: at, updatedAt: at };
      for (const field of COLLEAGUE_TEXT_FIELDS) setColleagueText(colleague, field, optionalText(input[field]) ?? null);
      if (birthday !== undefined) colleague.birthday = birthday;
      if (chat !== undefined && chat !== null) colleague.chat = chat;
      s.colleagues.push(colleague);
      return colleague;
    });
  }

  async updateColleague(id: string, patch: ColleaguePatch): Promise<Colleague> {
    const name = patch.name === undefined ? undefined : requireColleagueName(patch.name);
    const birthday = patch.birthday === undefined || patch.birthday === null ? patch.birthday : requireBirthday(patch.birthday);
    const chat = patch.chat === undefined || patch.chat === null ? patch.chat : requireChatUrl(patch.chat);
    const chatReadAt = patch.chatReadAt === undefined || patch.chatReadAt === null ? patch.chatReadAt : requireMoment(patch.chatReadAt);
    return this.mutate(s => {
      const colleague = findColleague(s, id);
      const before = JSON.stringify(colleague);
      if (name !== undefined) {
        requireUniqueName(s, name, id);
        colleague.name = name;
      }
      for (const field of COLLEAGUE_TEXT_FIELDS) {
        const value = patch[field];
        if (value !== undefined) setColleagueText(colleague, field, trimOrNull(value));
      }
      if (patch.areas !== undefined) colleague.areas = checkedAreas(patch.areas);
      if (birthday === null) delete colleague.birthday;
      else if (birthday !== undefined) colleague.birthday = birthday;
      if (chat === null) delete colleague.chat;
      else if (chat !== undefined) colleague.chat = chat;
      if (chatReadAt === null) delete colleague.chatReadAt;
      else if (chatReadAt !== undefined) colleague.chatReadAt = chatReadAt;
      if (patch.archived === true && colleague.archivedAt === undefined) colleague.archivedAt = nowIso();
      if (patch.archived === false) delete colleague.archivedAt;
      if (JSON.stringify(colleague) !== before) colleague.updatedAt = nowIso();
      return colleague;
    });
  }

  /** only one made by mistake: a participant of a call or an agreement goes to the archive instead */
  async deleteColleague(id: string): Promise<void> {
    return this.mutate(s => {
      const colleague = findColleague(s, id);
      const promised = s.calls.some(c => c.promises.some(p => p.colleagueId === id));
      if (promised || s.calls.some(c => c.participantIds.includes(id)) || s.agreements.some(a => a.participantIds.includes(id))) {
        throw new ConflictError(`${colleague.name} — участник созвонов или договорённостей: отправьте в архив вместо удаления`);
      }
      const unlink = (text: string): string => unlinkMentions(text, colleague);
      for (const item of [...s.todos, ...s.repeats]) {
        item.text = unlink(item.text);
        if (item.requestedBy !== undefined) item.requestedBy = unlink(item.requestedBy);
        if (item.note !== undefined) item.note = unlink(item.note);
      }
      for (const direction of s.directions) {
        if (direction.waitingFor !== undefined) direction.waitingFor = unlink(direction.waitingFor);
        for (const event of direction.events) event.text = unlink(event.text);
      }
      for (const note of s.notes) note.body = unlink(note.body);
      for (const call of s.calls) {
        call.summary = unlink(call.summary);
        call.outcomes = call.outcomes.map(unlink);
        call.forMe = call.forMe.map(unlink);
        call.open = call.open.map(unlink);
        call.next = call.next.map(unlink);
        call.topics = call.topics.map(topic => ({ ...topic, title: unlink(topic.title), text: unlink(topic.text) }));
        call.promises = call.promises.map(promise => ({ ...promise, text: unlink(promise.text) }));
      }
      for (const agreement of s.agreements) agreement.text = unlink(agreement.text);
      s.colleagues = s.colleagues.filter(c => c.id !== id);
    });
  }

  async addAgreement(input: AgreementInput): Promise<Agreement> {
    const text = requireText(input.text, 'Текст договорённости');
    const date = input.date === undefined ? undefined : requireDay(input.date, 'Дата должна');
    const url = input.url === undefined ? undefined : requireUrl(input.url);
    return this.mutate(s => {
      const participantIds = checkedParticipants(s, input.participantIds);
      requireSomeone(participantIds, []);
      if (input.directionId !== undefined) findDirection(s, input.directionId);
      const agreement: Agreement = {
        id: newId(),
        date: date ?? localDate(new Date()),
        text,
        participantIds,
        ...(input.directionId === undefined ? {} : { directionId: input.directionId }),
        ...(url === undefined ? {} : { url }),
        createdAt: nowIso(),
      };
      s.agreements.push(agreement);
      return agreement;
    });
  }

  async updateAgreement(id: string, patch: AgreementPatch): Promise<Agreement> {
    const text = patch.text === undefined ? undefined : requireText(patch.text, 'Текст договорённости');
    const date = patch.date === undefined ? undefined : requireDay(patch.date, 'Дата должна');
    const url = patch.url === undefined || patch.url === null ? patch.url : requireUrl(patch.url);
    return this.mutate(s => {
      const agreement = findById(s.agreements, id, 'Договорённость не найдена');
      if (patch.participantIds !== undefined) {
        const participantIds = checkedParticipants(s, patch.participantIds);
        requireSomeone(participantIds, []);
        agreement.participantIds = participantIds;
      }
      if (patch.directionId !== undefined && patch.directionId !== null) findDirection(s, patch.directionId);
      if (text !== undefined) agreement.text = text;
      if (date !== undefined) agreement.date = date;
      if (patch.directionId === null) delete agreement.directionId;
      else if (patch.directionId !== undefined) agreement.directionId = patch.directionId;
      if (url === null) delete agreement.url;
      else if (url !== undefined) agreement.url = url;
      return agreement;
    });
  }

  async deleteAgreement(id: string): Promise<void> {
    return this.mutate(s => {
      findById(s.agreements, id, 'Договорённость не найдена');
      s.agreements = s.agreements.filter(a => a.id !== id);
    });
  }

  async addCall(input: CallInput): Promise<Call> {
    const startedAt = requireInstant(input.startedAt);
    const durationMin = input.durationMin === undefined ? undefined : requireDuration(input.durationMin);
    const title = optionalText(input.title);
    return this.mutate(s => {
      const participantIds = checkedParticipants(s, input.participantIds);
      const guests = checkedLines(input.guests ?? [], true);
      requireSomeone(participantIds, guests);
      const at = nowIso();
      const call: Call = {
        id: newId(),
        ...(title === undefined ? {} : { title }),
        startedAt,
        ...(durationMin === undefined ? {} : { durationMin }),
        participantIds,
        guests,
        directionIds: checkedDirections(s, input.directionIds ?? []),
        attended: input.attended !== false,
        summary: input.summary?.trim() ?? '',
        forMe: checkedLines(input.forMe ?? []),
        topics: checkedTopics(input.topics ?? []),
        promises: mergePromises([], checkedPromises(s, input.promises ?? []), () => newId()),
        outcomes: checkedLines(input.outcomes ?? []),
        open: checkedLines(input.open ?? []),
        next: checkedLines(input.next ?? []),
        ...(input.recording === undefined || input.recording.trim() === '' ? {} : { recording: input.recording.trim() }),
        frames: [],
        transcript: (input.transcript ?? '').replace(/\r\n/g, '\n').trim(),
        createdAt: at,
        updatedAt: at,
      };
      s.calls.push(call);
      return call;
    });
  }

  async updateCall(id: string, patch: CallPatch): Promise<Call> {
    const startedAt = patch.startedAt === undefined ? undefined : requireInstant(patch.startedAt);
    const durationMin = patch.durationMin === undefined || patch.durationMin === null ? patch.durationMin : requireDuration(patch.durationMin);
    const title = patch.title === undefined ? undefined : trimOrNull(patch.title);
    const recording = patch.recording === undefined ? undefined : trimOrNull(patch.recording);
    if (patch.frames !== undefined) {
      findCall(await this.read(), id);
      await this.checkFrames(id, patch.frames);
    }
    return this.mutate(s => {
      const call = findCall(s, id);
      const before = JSON.stringify(call);
      if (title !== undefined) assignCallText(call, 'title', title);
      if (recording !== undefined) assignCallText(call, 'recording', recording);
      if (startedAt !== undefined) call.startedAt = startedAt;
      if (durationMin === null) delete call.durationMin;
      else if (durationMin !== undefined) call.durationMin = durationMin;
      if (patch.participantIds !== undefined) call.participantIds = checkedParticipants(s, patch.participantIds);
      if (patch.guests !== undefined) call.guests = checkedLines(patch.guests, true);
      requireSomeone(call.participantIds, call.guests);
      if (patch.directionIds !== undefined) call.directionIds = checkedDirections(s, patch.directionIds);
      if (patch.attended !== undefined) {
        call.attended = patch.attended;
        if (patch.attended) delete call.readAt;
      }
      if (patch.summary !== undefined) call.summary = patch.summary.trim();
      if (patch.forMe !== undefined) call.forMe = checkedLines(patch.forMe);
      if (patch.topics !== undefined) call.topics = checkedTopics(patch.topics);
      if (patch.promises !== undefined) call.promises = mergePromises(call.promises, checkedPromises(s, patch.promises), () => newId());
      if (patch.outcomes !== undefined) call.outcomes = checkedLines(patch.outcomes);
      if (patch.open !== undefined) call.open = checkedLines(patch.open);
      if (patch.next !== undefined) call.next = checkedLines(patch.next);
      if (patch.frames !== undefined) call.frames = patch.frames.map(f => ({ ...f, caption: f.caption.trim() }));
      if (patch.transcript !== undefined) call.transcript = patch.transcript.replace(/\r\n/g, '\n').trim();
      if (JSON.stringify(call) !== before) call.updatedAt = nowIso();
      return call;
    });
  }

  async setCallRead(id: string, read: boolean): Promise<Call> {
    return this.mutate(s => {
      const call = findCall(s, id);
      if (call.attended) throw new ValidationError('Созвон, где я был, всегда прочитан');
      if (read === (call.readAt !== undefined)) return call;
      if (read) call.readAt = nowIso();
      else delete call.readAt;
      call.updatedAt = nowIso();
      return call;
    });
  }

  async setCallPromiseDone(callId: string, promiseId: string, done: boolean): Promise<Call> {
    return this.mutate(s => {
      const call = findCall(s, callId);
      const promise = findById(call.promises, promiseId, 'Обещание не найдено');
      if (done === (promise.doneAt !== undefined)) return call;
      if (done) promise.doneAt = nowIso();
      else delete promise.doneAt;
      call.updatedAt = nowIso();
      return call;
    });
  }

  /** frames live next to the call file; they are outside undo, so a deleted call keeps them until the next start */
  callFramesDir(callId: string): string {
    return path.join(this.dataDir, CALLS_DIR, callId);
  }

  /** on start, when undo has nothing left to bring back: folders of deleted calls and frames no call lists; a fresh file may be a frame the CLI is adding right now */
  async dropDailies(): Promise<void> {
    await withLock(this.dataDir, async () => {
      for (const name of OLD_DAILY_PATHS) await rm(path.join(this.dataDir, name), { recursive: true, force: true });
    });
  }

  async pruneCallFolders(): Promise<void> {
    const calls = new Map((await this.read()).calls.map(c => [c.id, new Set(c.frames.map(f => f.file))]));
    const entries = await readdir(path.join(this.dataDir, CALLS_DIR), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(this.dataDir, CALLS_DIR, entry.name);
      const listed = calls.get(entry.name);
      if (listed === undefined) {
        await rm(dir, { recursive: true, force: true });
        continue;
      }
      for (const file of await readdir(dir).catch(() => [])) {
        if (listed.has(file)) continue;
        const info = await stat(path.join(dir, file)).catch(() => null);
        if (info !== null && Date.now() - info.mtimeMs > STRAY_FRAME_AGE_MS) await rm(path.join(dir, file), { recursive: true, force: true });
      }
    }
  }

  private async checkFrames(callId: string, frames: readonly CallFrame[]): Promise<void> {
    if (frames.length > MAX_CALL_FRAMES) throw new ValidationError(`Кадров больше ${MAX_CALL_FRAMES}`);
    for (const frame of frames) {
      if (!FRAME_FILE.test(frame.file)) throw new ValidationError(`Нет файла кадра: ${frame.file}`);
      try {
        await access(path.join(this.callFramesDir(callId), frame.file));
      } catch {
        throw new ValidationError(`Нет файла кадра: ${frame.file}`);
      }
    }
  }

  async deleteCall(id: string): Promise<void> {
    return this.mutate(s => {
      findCall(s, id);
      s.calls = s.calls.filter(c => c.id !== id);
      for (const todo of s.todos) if (todo.callId === id) delete todo.callId;
    });
  }

  async addTodo(input: NewTodoInput): Promise<Todo> {
    const text = requireText(input.text, 'Текст дела');
    const requestedBy = optionalText(input.requestedBy);
    const due = input.due === undefined ? undefined : requireDue(input.due);
    const url = input.url === undefined ? undefined : requireUrl(input.url);
    const time = input.time === undefined ? undefined : requireTime(input.time);
    if (input.onDay === true && due === undefined) throw new ValidationError(NO_DAY_ERROR);
    return this.mutate(s => {
      if (input.directionId !== undefined) findDirection(s, input.directionId);
      if (input.callId !== undefined) findCall(s, input.callId);
      const todo = insertTodo(s, { text, directionId: input.directionId, requestedBy, due, url, time, note: optionalText(input.note), callId: input.callId });
      if (input.onDay !== true || due === undefined) return todo;
      todo.onDay = true;
      // for today or earlier: under the routine at once, as the server would lift it
      s.todos = liftDayTodos(s.todos, localDate(new Date())) ?? s.todos;
      return findTodo(s, todo.id);
    });
  }

  async updateTodo(id: string, patch: TodoPatch): Promise<Todo> {
    const text = patch.text === undefined ? undefined : requireText(patch.text, 'Текст дела');
    const due = patch.due === undefined || patch.due === null ? patch.due : requireDue(patch.due);
    const { url, time } = checkedLinkAndTime(patch);
    const requestedBy = patch.requestedBy === undefined ? undefined : trimOrNull(patch.requestedBy);
    const note = patch.note === undefined ? undefined : trimOrNull(patch.note);
    return this.mutate(s => {
      const todo = findTodo(s, id);
      if (typeof patch.directionId === 'string') findDirection(s, patch.directionId);
      if (typeof patch.callId === 'string') findCall(s, patch.callId);
      if (patch.callId === null) delete todo.callId;
      else if (patch.callId !== undefined) todo.callId = patch.callId;
      // an open todo of a rule is the rule's template: what it says goes to the next todos too; the due date stays its own
      const rule = todo.done || todo.repeatId === undefined ? undefined : s.repeats.find(r => r.id === todo.repeatId);
      for (const target of rule === undefined ? [todo] : [todo, rule]) {
        if (text !== undefined) target.text = text;
        assignOptional(target, 'directionId', patch.directionId);
        assignOptional(target, 'requestedBy', requestedBy);
        assignOptional(target, 'url', url);
        assignOptional(target, 'time', time);
        assignOptional(target, 'note', note);
      }
      assignOptional(todo, 'due', due);
      if (todo.due === undefined) {
        if (patch.onDay === true) throw new ValidationError(NO_DAY_ERROR);
        delete todo.onDay;
        delete todo.liftedOn;
      } else if (patch.onDay === true) todo.onDay = true;
      else if (patch.onDay === false) delete todo.onDay;
      // made «в день» for today or earlier by hand: it stays where it is
      if (todo.onDay && todo.due !== undefined && (patch.onDay === true || due !== undefined) && todo.due <= localDate(new Date())) todo.liftedOn = todo.due;
      if (patch.background === true && todo.backgroundSince === undefined) todo.backgroundSince = nowIso();
      if (patch.background === false) delete todo.backgroundSince;
      if (patch.done !== undefined && patch.done !== todo.done) {
        todo.done = patch.done;
        if (patch.done) todo.doneAt = nowIso();
        else delete todo.doneAt;
      }
      if (todo.done) delete todo.backgroundSince;
      syncDoneEvent(s, todo);
      return todo;
    });
  }

  async setTodoDone(id: string, done: boolean): Promise<Todo> {
    return this.updateTodo(id, { done });
  }

  async addRepeat(input: NewRepeatInput): Promise<RepeatRule> {
    const text = requireText(input.text, 'Текст дела');
    const requestedBy = optionalText(input.requestedBy);
    if (input.days.length === 0) throw new ValidationError('Не указаны дни повтора');
    const url = input.url === undefined ? undefined : requireUrl(input.url);
    const time = input.time === undefined ? undefined : requireTime(input.time);
    return this.mutate(s => {
      if (input.directionId !== undefined) findDirection(s, input.directionId);
      const rule: RepeatRule = {
        id: newId(),
        text,
        days: REPEAT_DAYS.filter(day => input.days.includes(day)),
        ...(input.directionId === undefined ? {} : { directionId: input.directionId }),
        ...(requestedBy === undefined ? {} : { requestedBy }),
        ...(url === undefined ? {} : { url }),
        ...(time === undefined ? {} : { time }),
        createdAt: nowIso(),
      };
      s.repeats.push(rule);
      return rule;
    });
  }

  /** the open todo the rule made changes with it; done ones keep what they had */
  async updateRepeat(id: string, patch: RepeatPatch): Promise<RepeatRule> {
    const { url, time } = checkedLinkAndTime(patch);
    return this.mutate(s => {
      const rule = findById(s.repeats, id, 'Повтор не найден');
      for (const target of [rule, ...s.todos.filter(t => t.repeatId === id && !t.done)]) {
        assignOptional(target, 'url', url);
        assignOptional(target, 'time', time);
      }
      return rule;
    });
  }

  /** a rule made from the todo, its days changed, or (null) the rule removed; today's todo is this one */
  async setTodoRepeat(id: string, days: RepeatDay[] | null, now: Date = new Date()): Promise<Todo> {
    if (days !== null && days.length === 0) throw new ValidationError('Не указаны дни повтора');
    return this.mutate(s => {
      const todo = findTodo(s, id);
      const repeatId = todo.repeatId;
      const rule = repeatId === undefined ? undefined : s.repeats.find(r => r.id === repeatId);
      if (days === null) {
        s.repeats = s.repeats.filter(r => r.id !== repeatId);
        for (const t of s.todos) if (repeatId !== undefined && t.repeatId === repeatId) delete t.repeatId;
        return todo;
      }
      if (todo.done) throw new ValidationError('Выполненное дело не повторить');
      const ordered = REPEAT_DAYS.filter(day => days.includes(day));
      if (rule !== undefined) {
        rule.days = ordered;
        return todo;
      }
      const made: RepeatRule = {
        id: newId(),
        text: todo.text,
        days: ordered,
        ...(todo.directionId === undefined ? {} : { directionId: todo.directionId }),
        ...(todo.requestedBy === undefined ? {} : { requestedBy: todo.requestedBy }),
        ...(todo.url === undefined ? {} : { url: todo.url }),
        ...(todo.time === undefined ? {} : { time: todo.time }),
        ...(todo.note === undefined ? {} : { note: todo.note }),
        createdAt: nowIso(),
        lastOn: localDate(now),
      };
      s.repeats.push(made);
      todo.repeatId = made.id;
      return todo;
    });
  }

  /** the pomodoro state of data/focus.json; null when there has been none */
  async readFocus(): Promise<FocusData | null> {
    return readFocusFile(this.dataDir);
  }

  /** Writes the phases that ended by `now`, and only when there are such */
  async advanceFocus(now: Date = new Date()): Promise<FocusData> {
    const [focus, todos] = await Promise.all([readFocusFile(this.dataDir), readTodos(this.dataDir)]);
    if (focus === null) return EMPTY_FOCUS;
    if (JSON.stringify(advanceFocus(focus, todos, now).data) === JSON.stringify(focus)) return focus;
    return this.mutate(s => {
      const next = advanceFocus(s.focus ?? EMPTY_FOCUS, s.todos, now).data;
      s.focus = next;
      return next;
    });
  }

  async changeFocus(action: FocusAction, todoId: string | undefined, now: Date = new Date()): Promise<FocusData> {
    if (action === 'start' && todoId === undefined) throw new ValidationError(FOCUS_REFUSALS.start);
    return this.mutate(s => {
      if (action === 'start' && todoId !== undefined && findTodo(s, todoId).done) throw new ValidationError('Дело уже выполнено');
      const advanced = advanceFocus(s.focus ?? EMPTY_FOCUS, s.todos, now).data;
      const next = applyFocusAction(advanced, action, todoId, now);
      if (next === advanced && action !== 'clear') throw new ValidationError(FOCUS_REFUSALS[action]);
      s.focus = next;
      return next;
    });
  }

  /** the todos it already made stay as ordinary ones */
  async removeRepeat(id: string): Promise<RepeatRule> {
    return this.mutate(s => {
      const rule = findById(s.repeats, id, 'Повтор не найден');
      s.repeats = s.repeats.filter(r => r.id !== id);
      for (const todo of s.todos) if (todo.repeatId === id) delete todo.repeatId;
      return rule;
    });
  }

  /** Makes today's todo of every rule due today, once a day; an open one from an earlier day moves to today instead. Returns how many rules were applied */
  async applyRepeats(now: Date = new Date()): Promise<number> {
    const today = localDate(now);
    const day = repeatDayOf(now);
    const [repeats, todos] = await Promise.all([readRepeats(this.dataDir), readTodos(this.dataDir)]);
    if (dueRepeats(repeats, todos, today, day).length === 0 && liftDayTodos(todos, today) === null) return 0;
    return this.mutate(s => {
      // the routine goes on top after them
      s.todos = liftDayTodos(s.todos, today) ?? s.todos;
      const steps = dueRepeats(s.repeats, s.todos, today, day);
      for (const { rule, open } of steps) {
        rule.lastOn = today;
        if (open !== undefined) {
          open.due = today;
          continue;
        }
        const todo = insertTodo(s, { text: rule.text, directionId: rule.directionId, requestedBy: rule.requestedBy, due: today, url: rule.url, time: rule.time, note: rule.note });
        todo.repeatId = rule.id;
      }
      return steps.length;
    });
  }

  async moveTodo(id: string, index: number): Promise<void> {
    return this.mutate(s => {
      const from = s.todos.indexOf(findTodo(s, id));
      s.todos = moveInList(s.todos, from, clampIndex(index, s.todos.length));
    });
  }

  async deleteTodo(id: string): Promise<void> {
    return this.mutate(s => {
      findTodo(s, id);
      s.todos = s.todos.filter(t => t.id !== id);
    });
  }

  async addQuickLink(groupTitle: string, link: QuickLink): Promise<QuickLinkGroup> {
    const title = requireText(groupTitle, 'Название группы');
    const quickLink: QuickLink = { title: requireText(link.title, 'Название ссылки'), url: withScheme(requireText(link.url, 'Ссылка')) };
    const description = optionalText(link.description);
    if (description !== undefined) quickLink.description = description;
    return this.mutate(s => {
      let group = s.linkGroups.find(g => g.title === title);
      if (!group) {
        group = { id: newId(), title, links: [] };
        s.linkGroups.push(group);
      }
      if (group.links.some(l => l.url === quickLink.url)) return group;
      group.links.push(quickLink);
      return group;
    });
  }

  /** adds the links whose url is in no group yet; the user's own edits stay as they are */
  /** at start: a profile without Jira (or none) leaves no direction locked to it */
  async releaseJiraStages(): Promise<number> {
    // the lock only when there is something to release
    if (releasedJiraStages((await this.read()).directions, this.profile) === 0) return 0;
    return this.mutate(s => releasedJiraStages(s.directions, this.profile));
  }

  async importQuickLinks(groups: readonly ProfileLinkGroup[]): Promise<{ added: number; present: number }> {
    return this.mutate(s => {
      // an address copied from the browser ends with a slash
      const plain = (url: string): string => url.replace(/\/+$/, '');
      const known = new Set(s.linkGroups.flatMap(group => group.links.map(link => plain(link.url))));
      let added = 0;
      let present = 0;
      for (const source of groups) {
        for (const link of source.links) {
          const url = withScheme(link.url.trim());
          if (known.has(plain(url))) {
            present++;
            continue;
          }
          let group = s.linkGroups.find(g => g.title === source.title);
          if (!group) {
            group = { id: newId(), title: source.title, links: [] };
            s.linkGroups.push(group);
          }
          const quickLink: QuickLink = { title: link.title, url };
          if (link.description !== undefined) quickLink.description = link.description;
          group.links.push(quickLink);
          known.add(plain(url));
          added++;
        }
      }
      return { added, present };
    });
  }

  async setQuickLinkDescription(groupId: string, url: string, description: string | null): Promise<QuickLink> {
    return this.mutate(s => {
      const group = findLinkGroup(s, groupId);
      const link = group.links.find(l => l.url === url);
      if (!link) throw new NotFoundError(`Ссылка не найдена: ${url}`);
      applyDescription(link, description);
      return link;
    });
  }

  async createNote(input: NoteInput): Promise<Note> {
    const title = requireText(input.title, 'Заголовок');
    return this.mutate(s => {
      const at = nowIso();
      const note: Note = {
        id: newId(),
        title,
        body: input.body?.trim() ?? '',
        directionIds: checkedDirectionIds(s, input.directionIds ?? []),
        files: checkedFiles(input.files ?? []),
        urls: checkedUrls(input.urls ?? []),
        ...(input.beforeStage === undefined || input.beforeStage === null ? {} : { beforeStage: input.beforeStage }),
        createdAt: at,
        updatedAt: at,
      };
      s.notes.push(note);
      return note;
    });
  }

  async updateNote(id: string, patch: NotePatch): Promise<Note> {
    const title = patch.title === undefined ? undefined : requireText(patch.title, 'Заголовок');
    return this.mutate(s => {
      const note = findNote(s, id);
      const before = JSON.stringify(note);
      if (title !== undefined) note.title = title;
      if (patch.body !== undefined) note.body = patch.body.trim();
      if (patch.directionIds !== undefined) note.directionIds = checkedDirectionIds(s, patch.directionIds);
      if (patch.files !== undefined) note.files = checkedFiles(patch.files);
      if (patch.urls !== undefined) note.urls = checkedUrls(patch.urls);
      if (patch.beforeStage === null) delete note.beforeStage;
      else if (patch.beforeStage !== undefined) note.beforeStage = patch.beforeStage;
      if (patch.verified === true) note.verifiedAt = nowIso();
      if (JSON.stringify(note) !== before) note.updatedAt = nowIso();
      return note;
    });
  }

  async deleteNote(id: string): Promise<void> {
    return this.mutate(s => {
      findNote(s, id);
      s.notes = s.notes.filter(n => n.id !== id);
    });
  }

  async removeQuickLink(groupId: string, url: string): Promise<void> {
    return this.mutate(s => {
      const group = findLinkGroup(s, groupId);
      group.links = group.links.filter(l => l.url !== url);
    });
  }

  /** the run with the prompt built from the state it was started in */
  async startRun(request: AgentRequest, now: Date = new Date()): Promise<{ run: AgentRun; prompt: string }> {
    const branch = request.branch.trim();
    if (!isBranchName(branch)) throw new ValidationError(`Некорректное имя ветки: ${request.branch}`);
    if (AGENT_TEMPLATES_NEEDING_EXTRA.includes(request.template) && request.extra.trim() === '') {
      throw new ValidationError(`Для «${AGENT_TEMPLATE_LABELS[request.template]}» нужен дополнительный контекст`);
    }
    const aboutNothing = request.directionId === undefined && request.todoId === undefined;
    if ((request.template === 'integration') !== (request.integration !== undefined)) {
      throw new ValidationError(request.integration === undefined ? 'Не указано, какую интеграцию настроить' : 'Интеграция указывается только для её настройки');
    }
    if (DIRECTIONLESS_TEMPLATES.includes(request.template)) {
      if (!aboutNothing) throw new ValidationError('Это поручение не привязано к направлению');
    } else if (aboutNothing) throw new ValidationError('Поручение должно быть о направлении или деле');
    return this.mutate(s => {
      if (request.todoId !== undefined) findTodo(s, request.todoId);
      else if (request.directionId !== undefined) findDirection(s, request.directionId);
      const context = agentContext(s, request);
      if (context.direction !== undefined && isExample(context.direction)) throw new ValidationError('В примере агент не запускается');
      const run: AgentRun = {
        id: newId(),
        ...(request.agent === undefined ? {} : { agent: request.agent }),
        template: request.template,
        ...(request.integration === undefined ? {} : { integration: request.integration }),
        ...(context.direction === undefined ? {} : { directionId: context.direction.id }),
        ...(context.todo === undefined ? {} : { todoId: context.todo.id }),
        branch,
        ...(request.model === undefined || request.model === '' ? {} : { model: request.model }),
        ...(request.effort === undefined || request.effort === '' ? {} : { effort: request.effort }),
        // the terminal tab and the «на фоне» bubble show it as it is
        title: renderMentions(agentRunTitle(context, request.template, request.integration), s.colleagues, 'plain'),
        startedAt: now.toISOString(),
      };
      s.runs.push(run);
      return { run, prompt: agentPrompt(s, { ...request, branch }, run.id, this.profile) };
    });
  }

  /** a finished run keeps its end and failure */
  async finishRun(id: string, now: Date = new Date(), failure?: string): Promise<AgentRun> {
    return this.mutate(s => {
      const run = findRun(s, id);
      if (run.finishedAt !== undefined) return run;
      run.finishedAt = now.toISOString();
      if (failure !== undefined) run.failure = failure;
      return run;
    });
  }

  /** a run whose tab never opened */
  async discardRun(id: string): Promise<void> {
    return this.mutate(s => {
      s.runs = s.runs.filter(run => run.id !== id);
    });
  }

  async removeQuickLinkGroup(groupId: string): Promise<void> {
    return this.mutate(s => {
      findLinkGroup(s, groupId);
      s.linkGroups = s.linkGroups.filter(g => g.id !== groupId);
    });
  }
}

type NotPromise<T> = T extends PromiseLike<unknown> ? never : T;

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (typeof value === 'object' || typeof value === 'function') && value !== null && 'then' in value && typeof value.then === 'function';
}

function assertUniqueDirectionIds(directions: readonly Direction[]): void {
  const seen = new Set<string>();
  for (const { id } of directions) {
    if (seen.has(id)) throw new Error(`Два направления с одним id: ${id}`);
    seen.add(id);
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function jiraChanged(known: TicketJira | undefined, issue: JiraIssue): boolean {
  return known === undefined || known.status !== issue.status || known.segments.join(',') !== issue.segments.join(',') || JSON.stringify(known.subtasks ?? []) !== JSON.stringify(issue.subtasks ?? []);
}

function newEvent(text: string, source: EventSource, kind: WorkEvent['kind']): WorkEvent {
  return { id: newId(), at: nowIso(), text, source, kind };
}

function columnEnd(s: WorklogState, status: Status, id: string): number {
  return s.directions.filter(d => d.status === status && d.id !== id).length;
}

function jiraStageRefusal(direction: Direction): string {
  return `Этап направления «${direction.title}» берётся из Jira (сейчас: ${STATUS_LABELS[directionStage(direction)]}). Можно поставить пометку: wait, parked`;
}

/** directions whose stage came from Jira go back to manual when the profile cannot give them one */
export function releasedJiraStages(directions: Direction[], profile: Profile | null): number {
  let released = 0;
  for (const direction of directions) {
    if (direction.stageFromJira !== true || jiraStage(direction.tickets, directionStage(direction), profile) !== null) continue;
    delete direction.stageFromJira;
    released++;
  }
  return released;
}

/** the stage from the tickets' Jira data: the event to write and the column to move to */
function restage(direction: Direction, at: string, profile: Profile | null): { event: WorkEvent | null; column: Stage | null } {
  const current = directionStage(direction);
  const derived = jiraStage(direction.tickets, current, profile);
  if (derived === null) {
    delete direction.stageFromJira;
    return { event: null, column: null };
  }
  const ledBefore = isJiraLed(direction);
  direction.stageFromJira = true;
  direction.stage = derived;
  if (derived === current) return { event: null, column: null };
  const event = ledBefore ? { ...newEvent(`Статус: ${STATUS_LABELS[derived]}`, 'jira', 'status'), at } : null;
  return { event, column: markOf(direction.status) === null ? derived : null };
}

/** the stage event goes before the ticket events of the same poll; a new column takes the direction at its end */
function applyStage(s: WorklogState, direction: Direction, at: string, profile: Profile | null, ticketEvents: readonly WorkEvent[] = []): void {
  const { event, column } = restage(direction, at, profile);
  if (event !== null) direction.events.push(event);
  direction.events.push(...ticketEvents);
  if (column === null) return;
  if (column === 'done') direction.doneAt = at;
  s.directions = placeDirection(s.directions, direction.id, column, columnEnd(s, column, direction.id));
}

function unmark(s: WorklogState, direction: Direction, index?: number): Direction {
  const mark = markOf(direction.status);
  if (mark === null) return direction;
  const now = nowIso();
  const stage = directionStage(direction);
  direction.events.push(newEvent(markClearedText(mark, direction.waitingFor), 'system', 'status'));
  delete direction.waitingFor;
  direction.stage = stage;
  if (stage === 'done') {
    direction.doneAt = now;
    direction.events.push(newEvent(`Статус: ${STATUS_LABELS.done}`, isJiraLed(direction) ? 'jira' : 'system', 'status'));
  }
  direction.updatedAt = now;
  s.directions = placeDirection(s.directions, direction.id, stage, index ?? columnEnd(s, stage, direction.id));
  return findDirection(s, direction.id);
}

// keeps the todo-done event in step with the todo: text, direction, presence; id and at survive a move
function syncDoneEvent(state: WorklogState, todo: Todo): void {
  const target = todo.done ? state.directions.find(d => d.id === todo.directionId) : undefined;
  const text = todoLabel(todo);
  let moved: WorkEvent | undefined;
  let kept = false;
  for (const direction of state.directions) {
    const index = direction.events.findIndex(e => e.kind === 'todo-done' && e.todoId === todo.id);
    if (index < 0) continue;
    const event = direction.events[index];
    if (direction === target && !kept) {
      kept = true;
      if (event.text === text) continue;
      direction.events[index] = { ...event, text };
    } else {
      moved = moved ?? event;
      direction.events.splice(index, 1);
    }
    direction.updatedAt = nowIso();
  }
  if (!target || kept) return;
  insertByTime(target.events, moved ? { ...moved, text } : { ...newEvent(text, 'system', 'todo-done'), todoId: todo.id });
  target.updatedAt = nowIso();
}

function insertByTime(events: WorkEvent[], event: WorkEvent): void {
  const index = events.findIndex(e => e.at > event.at);
  if (index < 0) events.push(event);
  else events.splice(index, 0, event);
}

function insertTodo(state: WorklogState, input: { text: string; directionId?: string; requestedBy?: string; due?: string; url?: string; time?: string; note?: string; callId?: string }): Todo {
  const todo: Todo = {
    id: newId(),
    text: input.text,
    ...(input.directionId === undefined ? {} : { directionId: input.directionId }),
    ...(input.requestedBy === undefined ? {} : { requestedBy: input.requestedBy }),
    ...(input.due === undefined ? {} : { due: input.due }),
    ...(input.url === undefined ? {} : { url: input.url }),
    ...(input.time === undefined ? {} : { time: input.time }),
    ...(input.note === undefined ? {} : { note: input.note }),
    ...(input.callId === undefined ? {} : { callId: input.callId }),
    done: false,
    createdAt: nowIso(),
  };
  state.todos.unshift(todo);
  return todo;
}

/** `missing` is the message head, such as «Дело не найдено» */
function findById<T extends { id: string }>(list: readonly T[], id: string, missing: string): T {
  const found = list.find(item => item.id === id);
  if (!found) throw new NotFoundError(`${missing}: ${id}`);
  return found;
}

function findColleague(state: WorklogState, id: string): Colleague {
  return findById(state.colleagues, id, 'Коллега не найден');
}

function findCall(state: WorklogState, id: string): Call {
  return findById(state.calls, id, 'Созвон не найден');
}

function requireColleagueName(value: string): string {
  const name = requireText(value, 'Имя').replace(/\s+/g, ' ');
  if (NAME_FORBIDDEN.test(name)) throw new ValidationError('Имя: без квадратных скобок, кавычек и обратной косой черты');
  return name;
}

function requireUniqueName(state: WorklogState, name: string, selfId: string | null): void {
  const lower = name.toLowerCase();
  if (state.colleagues.some(c => c.id !== selfId && c.name.toLowerCase() === lower)) throw new ValidationError(`Коллега с таким именем уже есть: ${name}`);
}

function requireBirthday(value: string): string {
  const birthday = parseBirthday(value);
  if (birthday === null) throw new ValidationError(`День рождения: нужно ММ, ММ-ДД или ГГГГ-ММ-ДД, а не «${value}»`);
  return birthday;
}

function requireChatUrl(value: string): string | null {
  const text = trimOrNull(value);
  if (text === null) return null;
  const valid = URL.canParse(text) && new URL(text).protocol === 'https:';
  if (!valid) throw new ValidationError('Ссылка на переписку — https-ссылка');
  return text;
}

function requireMoment(value: string): string {
  if (Number.isNaN(Date.parse(value))) throw new ValidationError(`Время: нужна дата в формате ISO, а не «${value}»`);
  return value;
}

function setColleagueText(colleague: Colleague, field: ColleagueTextField, value: string | null): void {
  if (value === null) delete colleague[field];
  else colleague[field] = value;
}

/** a comma separates areas everywhere: in the window's field, in the CLI and in old data */
function checkedAreas(areas: readonly string[]): string[] {
  return [...new Set(areas.flatMap(area => area.split(',')).map(area => area.trim()).filter(area => area !== ''))];
}

function checkedOutcomes(outcomes: readonly string[]): string[] {
  return outcomes.map(outcome => outcome.trim()).filter(outcome => outcome !== '');
}

function checkedLines(lines: readonly string[], unique = false): string[] {
  const trimmed = checkedOutcomes(lines);
  return unique ? [...new Set(trimmed)] : trimmed;
}

function checkedDirections(state: WorklogState, ids: readonly string[]): string[] {
  const unique = [...new Set(ids)];
  for (const id of unique) findDirection(state, id);
  return unique;
}

function checkedTopics(topics: readonly CallTopic[]): CallTopic[] {
  return topics
    .map(t => ({ title: t.title.trim(), ...(t.at === undefined ? {} : { at: t.at }), text: t.text.trim() }))
    .filter(t => t.title !== '');
}

function checkedPromises(state: WorklogState, promises: readonly NewCallPromise[]): NewCallPromise[] {
  const result: NewCallPromise[] = [];
  for (const p of promises) {
    const text = p.text.trim();
    if (text === '') continue;
    if (p.colleagueId !== undefined) {
      if (!state.colleagues.some(c => c.id === p.colleagueId)) throw new ValidationError(`Нет коллеги с id ${p.colleagueId}`);
      result.push({ colleagueId: p.colleagueId, text });
    } else {
      const guest = (p.guest ?? '').trim();
      if (guest === '') throw new ValidationError('Обещание: не указано, кто обещал');
      result.push({ guest, text });
    }
  }
  return result;
}

function requireSomeone(participantIds: readonly string[], guests: readonly string[]): void {
  if (participantIds.length === 0 && guests.length === 0) throw new ValidationError('Участники: никого нет');
}

function requireDuration(minutes: number): number {
  if (!Number.isInteger(minutes) || minutes <= 0) throw new ValidationError('Длительность: целое число минут больше нуля');
  return minutes;
}

function assignCallText(call: Call, field: 'title' | 'recording', value: string | null): void {
  if (value === null) delete call[field];
  else call[field] = value;
}

function checkedParticipants(state: WorklogState, ids: readonly string[]): string[] {
  const unique = [...new Set(ids)];
  for (const id of unique) {
    if (!state.colleagues.some(c => c.id === id)) throw new ValidationError(`Нет коллеги с id ${id}`);
  }
  return unique;
}

function requireInstant(value: string): string {
  const time = Date.parse(value);
  if (Number.isNaN(time)) throw new ValidationError(`Время: не понял «${value}»`);
  return new Date(time).toISOString();
}

function findDirection(state: WorklogState, id: string): Direction {
  return findById(state.directions, id, 'Направление не найдено');
}

function findNote(state: WorklogState, id: string): Note {
  return findById(state.notes, id, 'Заметка не найдена');
}

function findLinkGroup(state: WorklogState, id: string): QuickLinkGroup {
  return findById(state.linkGroups, id, 'Группа ссылок не найдена');
}

function checkedDirectionIds(state: WorklogState, ids: readonly string[]): string[] {
  for (const id of ids) findDirection(state, id);
  return [...new Set(ids)];
}

export function checkedNoteFile(file: NoteFile): NoteFile {
  if (!isSafeRelativePath(file.path)) throw new ValidationError(`Путь к файлу должен быть относительным и без «..»: ${file.path}`);
  if (file.line === undefined) return { path: file.path };
  if (!isLineNumber(file.line)) throw new ValidationError(`Номер строки должен быть целым больше нуля: ${file.line}`);
  return { path: file.path, line: file.line };
}

function checkedFiles(files: readonly NoteFile[]): NoteFile[] {
  const result: NoteFile[] = [];
  for (const file of files) {
    const checked = checkedNoteFile({ ...file, path: file.path.trim() });
    if (!result.some(r => r.path === checked.path && r.line === checked.line)) result.push(checked);
  }
  return result;
}

function checkedUrls(urls: readonly NoteUrl[]): NoteUrl[] {
  const result: NoteUrl[] = [];
  for (const item of urls) {
    const url = withScheme(requireText(item.url, 'Ссылка'));
    if (result.some(r => r.url === url)) continue;
    const title = optionalText(item.title);
    result.push(title === undefined ? { url } : { url, title });
  }
  return result;
}

/** true when the description changed; an empty one removes it */
function applyDescription(link: { description?: string }, description: string | null): boolean {
  const next = description === null ? undefined : optionalText(description);
  if (next === link.description) return false;
  if (next === undefined) delete link.description;
  else link.description = next;
  return true;
}

function findRun(state: WorklogState, id: string): AgentRun {
  return findById(state.runs, id, 'Запуск агента не найден');
}

function findTodo(state: WorklogState, id: string): Todo {
  return findById(state.todos, id, 'Дело не найдено');
}

function requireText(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed === '') throw new ValidationError(`${label}: пустое значение`);
  return trimmed;
}

function optionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function trimOrNull(value: string | null): string | null {
  return value === null ? null : (optionalText(value) ?? null);
}

function requireUrl(value: string): string {
  return withScheme(requireText(value, 'Ссылка'));
}

function requireTime(value: string): string {
  const time = parseTime(value);
  if (time === null) throw new ValidationError(`Время должно быть в формате ЧЧ:ММ: ${value}`);
  return time;
}

function checkedLinkAndTime(patch: { url?: string | null; time?: string | null }): { url: string | null | undefined; time: string | null | undefined } {
  return {
    url: patch.url === undefined || patch.url === null ? patch.url : requireUrl(patch.url),
    time: patch.time === undefined || patch.time === null ? patch.time : requireTime(patch.time),
  };
}

/** `subject` with its verb: «Срок должен» */
function requireDay(value: string, subject: string): string {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!DUE_PATTERN.test(value) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new ValidationError(`${subject} быть в формате YYYY-MM-DD: ${value}`);
  }
  return value;
}

function requireDue(value: string): string {
  return requireDay(value, 'Срок должен');
}

/** a ticket added without a profile gets its platform and link once the profile gives them; a stored link stays */
function filledTicket(ticket: Ticket, profile: Profile | null): Ticket {
  if (ticket.url !== '') return ticket;
  const filled = ticketFromKey(ticket.key, profile);
  return filled.url === '' ? ticket : { ...ticket, ...filled };
}

function parseTicketKey(raw: string, profile: Profile | null): Ticket {
  const key = normalizeTicketKey(raw);
  if (!key) throw new ValidationError(`Некорректный ключ задачи: ${raw}`);
  return ticketFromKey(key, profile);
}

function uniqueTickets(tickets: Ticket[]): Ticket[] {
  return tickets.filter((ticket, index) => tickets.findIndex(t => t.key === ticket.key) === index);
}

function applyWaitingFor(direction: Direction, waitingFor: string | null): void {
  const text = waitingFor === null ? undefined : optionalText(waitingFor);
  if (text === undefined) delete direction.waitingFor;
  else direction.waitingFor = text;
}

type TodoOptionalField = 'directionId' | 'requestedBy' | 'due' | 'url' | 'time' | 'note';

const NO_DAY_ERROR = 'Дело «в день» без срока';

function assignOptional(target: Partial<Record<TodoOptionalField, string>>, field: TodoOptionalField, value: string | null | undefined): void {
  if (value === undefined) return;
  if (value === null) delete target[field];
  else target[field] = value;
}

async function readState(dataDir: string): Promise<WorklogState> {
  const [directions, todos, repeats, linkGroups, notes, runs, onboarding, focus, colleagues, calls, agreements] = await Promise.all([
    readRecords(path.join(dataDir, DIRECTIONS_DIR), JSON_EXT, jsonRecord(isDirection)),
    readTodos(dataDir),
    readRepeats(dataDir),
    readJsonFile<QuickLinkGroup[]>(path.join(dataDir, LINKS_FILE), [], isLinkGroupList),
    readRecords(path.join(dataDir, NOTES_DIR), NOTE_EXT, parseNote),
    readRecords(path.join(dataDir, RUNS_DIR), JSON_EXT, jsonRecord(isAgentRun)),
    readJsonFile<Onboarding>(path.join(dataDir, ONBOARDING_FILE), {}, isOnboarding),
    readFocusFile(dataDir),
    readJsonFile<Colleague[]>(path.join(dataDir, COLLEAGUES_FILE), [], arrayOf(isColleague)),
    readRecords(path.join(dataDir, CALLS_DIR), NOTE_EXT, parseCall),
    readJsonFile<Agreement[]>(path.join(dataDir, AGREEMENTS_FILE), [], arrayOf(isAgreement)),
  ]);
  // no onboarding yet reads as the state did before it existed
  return {
    directions,
    todos,
    repeats,
    linkGroups,
    notes,
    runs,
    colleagues: colleagues.map(colleague => ({ ...colleague, areas: checkedAreas(colleague.areas) })),
    calls,
    agreements,
    ...(Object.keys(onboarding).length > 0 ? { onboarding } : {}),
    ...(focus === null ? {} : { focus }),
  };
}

function readFocusFile(dataDir: string): Promise<FocusData | null> {
  return readJsonFile<FocusData | null>(path.join(dataDir, FOCUS_FILE), null, isFocusData);
}

function readTodos(dataDir: string): Promise<Todo[]> {
  return readJsonFile<Todo[]>(path.join(dataDir, TODOS_FILE), [], isTodoList);
}

function readRepeats(dataDir: string): Promise<RepeatRule[]> {
  return readJsonFile<RepeatRule[]>(path.join(dataDir, REPEATS_FILE), [], isRepeatList);
}

/** a record from its file's text, null or a throw when the text is not one with this id */
type RecordParser<T> = (id: string, text: string) => T | null;

function jsonRecord<T extends { id: string }>(guard: Guard<T>): RecordParser<T> {
  return (id, text) => {
    const value: unknown = JSON.parse(text);
    return guard(value) && value.id === id ? value : null;
  };
}

/** one file per record, named by its id */
async function readRecords<T>(dir: string, ext: string, parse: RecordParser<T>): Promise<T[]> {
  const names = (await readdirIfExists(dir)).filter(name => name.endsWith(ext)).sort();
  const records = await Promise.all(
    names.map(async name => {
      const file = path.join(dir, name);
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch (error) {
        // deleted by a concurrent mutate after readdir listed it
        if (isErrorCode(error, 'ENOENT')) return null;
        throw error;
      }
      let record: T | null;
      try {
        record = parse(name.slice(0, -ext.length), text);
      } catch (cause) {
        throw new DataError(`Повреждён файл данных: ${file}`, { cause });
      }
      if (record === null) throw new DataError(`Повреждён файл данных: ${file}`);
      return record;
    }),
  );
  return records.filter(record => record !== null);
}

/** every data file of the state: compact JSON to compare, notes as their file text */
function fileTexts(dataDir: string, state: WorklogState): Map<string, string> {
  const texts = new Map<string, string>();
  const record = (dir: string, value: { id: string }): void => {
    texts.set(path.join(dataDir, dir, `${value.id}${JSON_EXT}`), JSON.stringify(value));
  };
  for (const direction of state.directions) record(DIRECTIONS_DIR, direction);
  texts.set(path.join(dataDir, TODOS_FILE), JSON.stringify(state.todos));
  if (state.repeats.length > 0) texts.set(path.join(dataDir, REPEATS_FILE), JSON.stringify(state.repeats));
  texts.set(path.join(dataDir, LINKS_FILE), JSON.stringify(state.linkGroups));
  for (const run of state.runs) record(RUNS_DIR, run);
  for (const note of state.notes) texts.set(path.join(dataDir, NOTES_DIR, `${note.id}${NOTE_EXT}`), serializeNote(note));
  for (const call of state.calls) texts.set(path.join(dataDir, CALLS_DIR, `${call.id}${NOTE_EXT}`), serializeCall(call));
  if (state.colleagues.length > 0) texts.set(path.join(dataDir, COLLEAGUES_FILE), JSON.stringify(state.colleagues));
  if (state.agreements.length > 0) texts.set(path.join(dataDir, AGREEMENTS_FILE), JSON.stringify(state.agreements));
  if (state.onboarding !== undefined && Object.keys(state.onboarding).length > 0) texts.set(path.join(dataDir, ONBOARDING_FILE), JSON.stringify(state.onboarding));
  if (state.focus !== undefined) texts.set(path.join(dataDir, FOCUS_FILE), JSON.stringify(state.focus));
  return texts;
}

/** a direction file that only the Jira poll changed since: the target with the poll's ticket fields; undefined when anything else changed */
function withJiraOf(now: string | null, expected: string | null, target: string | null): string | null | undefined {
  if (now === null || expected === null) return undefined;
  const current = parseDirectionText(now);
  const wanted = parseDirectionText(expected);
  if (current === null || wanted === null || JSON.stringify(withoutJira(current)) !== JSON.stringify(withoutJira(wanted))) return undefined;
  if (target === null) return null;
  const next = parseDirectionText(target);
  if (next === null) return undefined;
  const polled = new Map(current.tickets.map(ticket => [ticket.key, ticket]));
  return JSON.stringify({ ...next, tickets: next.tickets.map(ticket => ({ ...withoutJiraFields(ticket), ...jiraFieldsOf(polled.get(ticket.key)) })) });
}

function parseDirectionText(text: string): Direction | null {
  try {
    const value: unknown = JSON.parse(text);
    return isDirection(value) ? value : null;
  } catch {
    return null;
  }
}

function withoutJira(direction: Direction): Direction {
  return { ...direction, tickets: direction.tickets.map(withoutJiraFields) };
}

function withoutJiraFields(ticket: Ticket): Ticket {
  const { jira: _jira, linksCheckedAt: _checked, ...rest } = ticket;
  return rest;
}

function jiraFieldsOf(ticket: Ticket | undefined): Pick<Ticket, 'jira' | 'linksCheckedAt'> {
  return { ...(ticket?.jira === undefined ? {} : { jira: ticket.jira }), ...(ticket?.linksCheckedAt === undefined ? {} : { linksCheckedAt: ticket.linksCheckedAt }) };
}

// one by one: a failed write must stop the commit before the lock is released
async function writeFiles(files: readonly { file: string; text: string | null }[]): Promise<void> {
  for (const { file, text } of files) {
    if (text === null) await rm(file, { force: true });
    else if (file.endsWith(NOTE_EXT)) await writeTextAtomic(file, text);
    // formatted only on the way to disk: only the changed files pay for it
    else await writeJsonAtomic(file, JSON.parse(text));
  }
}

const isStatus = oneOf(STATUSES);
const isStage = oneOf(STAGES);
const isLinkKind = oneOf(LINK_KINDS);
const isEventSource = oneOf(EVENT_SOURCES);
const isEventKind = oneOf(EVENT_KINDS);
const isAgentTemplate = oneOf(AGENT_TEMPLATES);
const isIntegrationTask = oneOf(INTEGRATION_TASKS);
const isAgent = oneOf(AGENTS);
const isTodoList = arrayOf(isTodo);
const isRepeatList = arrayOf(isRepeatRule);
const isLinkGroupList = arrayOf(isQuickLinkGroup);

function isTicket(v: unknown): v is Ticket {
  return isRecord(v) && isString(v.key) && isString(v.platform) && isString(v.url) && (v.jira === undefined || isTicketJira(v.jira)) && isOptionalString(v.linksCheckedAt);
}

function isTicketJira(v: unknown): v is TicketJira {
  return isRecord(v) && isString(v.status) && isStringArray(v.segments) && isString(v.at) && (v.subtasks === undefined || (Array.isArray(v.subtasks) && v.subtasks.every(isTicketSubtask)));
}

function isTicketSubtask(v: unknown): v is TicketSubtask {
  return isRecord(v) && isString(v.key) && isString(v.summary) && isString(v.type) && isString(v.status) && typeof v.done === 'boolean';
}

function isLink(v: unknown): v is Link {
  return isRecord(v) && isString(v.title) && isString(v.url) && isLinkKind(v.kind) && isOptionalString(v.description);
}

function isWorkEvent(v: unknown): v is WorkEvent {
  return (
    isRecord(v) &&
    isString(v.id) &&
    isString(v.at) &&
    isString(v.text) &&
    isEventSource(v.source) &&
    isEventKind(v.kind) &&
    isOptionalString(v.todoId)
  );
}

function isFocus(v: unknown): v is Focus {
  return (
    isRecord(v) &&
    isString(v.todoId) &&
    oneOf(FOCUS_PHASES)(v.phase) &&
    (v.endsAt === undefined || (isString(v.endsAt) && !Number.isNaN(Date.parse(v.endsAt)))) &&
    (v.pausedMs === undefined || typeof v.pausedMs === 'number') &&
    typeof v.round === 'number' &&
    (v.longBreak === undefined || typeof v.longBreak === 'boolean')
  );
}

function isFocusData(v: unknown): v is FocusData {
  return (
    isRecord(v) &&
    (v.current === null || isFocus(v.current)) &&
    isRecord(v.counts) &&
    Object.values(v.counts).every(count => typeof count === 'number') &&
    isString(v.day) &&
    typeof v.today === 'number' &&
    (v.nextRound === undefined || typeof v.nextRound === 'number')
  );
}

function isOnboarding(v: unknown): v is Onboarding {
  return isRecord(v) && isOptionalString(v.tourClosedAt) && (v.stepsHidden === undefined || v.stepsHidden === true) && isOptionalString(v.exampleCreatedAt) && isOptionalString(v.tabsReadAt) && isOptionalString(v.stepsDoneAt) && isOptionalString(v.whatsNewSeen);
}

function applyBranch(direction: Direction, branch: string, profile: Profile | null): void {
  if (isExample(direction)) throw new ValidationError('В примере ветку не задать');
  if (profile?.branch === undefined) throw new ValidationError('В профиле нет формата веток');
  if (templateBranch(direction.tickets, profile) === null) {
    throw new ValidationError(`У направления нет задач ${profile.projects.map(project => project.label).join(', ')} — ветку не задать`);
  }
  if (branch === '') delete direction.branch;
  else direction.branch = branch;
}

function isDirection(v: unknown): v is Direction {
  return (
    isRecord(v) &&
    isString(v.id) &&
    isString(v.title) &&
    isStatus(v.status) &&
    isOptionalString(v.waitingFor) &&
    isOptionalString(v.branch) &&
    (v.stage === undefined || isStage(v.stage)) &&
    (v.stageFromJira === undefined || v.stageFromJira === true) &&
    arrayOf(isTicket)(v.tickets) &&
    arrayOf(isLink)(v.links) &&
    arrayOf(isWorkEvent)(v.events) &&
    typeof v.order === 'number' &&
    isString(v.createdAt) &&
    isString(v.updatedAt) &&
    isOptionalString(v.doneAt) &&
    (v.example === undefined || v.example === true)
  );
}

function isTodo(v: unknown): v is Todo {
  return (
    isRecord(v) &&
    isString(v.id) &&
    isString(v.text) &&
    isOptionalString(v.directionId) &&
    isOptionalString(v.requestedBy) &&
    isOptionalString(v.due) &&
    (v.onDay === undefined || v.onDay === true) &&
    isOptionalString(v.liftedOn) &&
    typeof v.done === 'boolean' &&
    isOptionalString(v.doneAt) &&
    isString(v.createdAt) &&
    isOptionalString(v.repeatId) &&
    isOptionalString(v.url) &&
    isOptionalString(v.time) &&
    isOptionalString(v.note) &&
    isOptionalString(v.backgroundSince) &&
    isOptionalString(v.callId)
  );
}

function isColleague(v: unknown): v is Colleague {
  return (
    isRecord(v) &&
    isString(v.id) &&
    isString(v.name) &&
    isOptionalString(v.position) &&
    isOptionalString(v.team) &&
    isStringArray(v.areas) &&
    isOptionalString(v.contact) &&
    isOptionalString(v.birthday) &&
    isOptionalString(v.note) &&
    isOptionalString(v.chat) &&
    isOptionalString(v.chatReadAt) &&
    isOptionalString(v.archivedAt) &&
    isString(v.createdAt) &&
    isString(v.updatedAt)
  );
}

function isAgreement(v: unknown): v is Agreement {
  return (
    isRecord(v) &&
    isString(v.id) &&
    isString(v.date) &&
    isString(v.text) &&
    isStringArray(v.participantIds) &&
    isOptionalString(v.directionId) &&
    isOptionalString(v.url) &&
    isString(v.createdAt)
  );
}

function isRepeatRule(v: unknown): v is RepeatRule {
  return (
    isRecord(v) &&
    isString(v.id) &&
    isString(v.text) &&
    Array.isArray(v.days) &&
    v.days.length > 0 &&
    v.days.every(oneOf(REPEAT_DAYS)) &&
    isOptionalString(v.directionId) &&
    isOptionalString(v.requestedBy) &&
    isOptionalString(v.url) &&
    isOptionalString(v.time) &&
    isOptionalString(v.note) &&
    isString(v.createdAt) &&
    isOptionalString(v.lastOn)
  );
}

function isQuickLink(v: unknown): v is QuickLink {
  return isRecord(v) && isString(v.title) && isString(v.url) && isOptionalString(v.description);
}

function isQuickLinkGroup(v: unknown): v is QuickLinkGroup {
  return isRecord(v) && isString(v.id) && isString(v.title) && arrayOf(isQuickLink)(v.links);
}

function isAgentRun(v: unknown): v is AgentRun {
  return (
    isRecord(v) &&
    isString(v.id) &&
    (v.agent === undefined || isAgent(v.agent)) &&
    isAgentTemplate(v.template) &&
    (v.integration === undefined || isIntegrationTask(v.integration)) &&
    isOptionalString(v.directionId) &&
    isOptionalString(v.todoId) &&
    isString(v.branch) &&
    isString(v.title) &&
    isString(v.startedAt) &&
    isOptionalString(v.finishedAt) &&
    isOptionalString(v.failure) &&
    isOptionalString(v.model) &&
    isOptionalString(v.effort)
  );
}
