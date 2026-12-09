import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import type { Agent, BranchesState, Call, CallTopic, IntegrationTask, JiraHealth, WorklogState } from '../shared/model.ts';
import { transcriptSnippet, AGENT_CONTEXT_PARTS, AGENT_TEMPLATES, AGENTS, CHECKLIST_STAGES, INTEGRATION_TASKS, FOCUS_ACTIONS, LINK_KINDS, REPEAT_DAYS, STATUSES, summaryRunState } from '../shared/model.ts';
import type { AgentConfig } from './agent-launch.ts';
import { installedAgents } from './agents.ts';
import { branchPlace, launchAgent } from './agent-launch.ts';
import type { CodeConfig } from './code-files.ts';
import { missingFiles, openInEditor } from './code-files.ts';
import type { SummaryConfig } from './daily.ts';
import { startSummary } from './daily.ts';
import { isNoteFile, isNoteUrl, isRecord } from './guards.ts';
import type { History, HistoryResult } from './history.ts';
import type { Branches } from './branches.ts';
import type { JiraPoller } from './jira-poller.ts';
import type { ChatPoller } from './chat-poller.ts';
import { HttpError } from './http.ts';
import type { Route, RouteContext, RouteResult } from './http.ts';
import type { ColleaguePatch, NewCallPromise, NotePatch, TodoPatch } from './store.ts';
import { NotFoundError, Store, ValidationError } from './store.ts';
import type { UpdateOptions } from './update-routes.ts';
import { createUpdateRoutes, updateRunning } from './update-routes.ts';
import type { IntegrationRoutesOptions } from './integration-routes.ts';
import { createIntegrationRoutes } from './integration-routes.ts';
import type { BuildRoutesOptions } from './build-routes.ts';
import { createBuildRoutes } from './build-routes.ts';
import type { ChatAppOptions } from './chat-app.ts';
import { createChatAppRoutes } from './chat-app.ts';
import type { AppBundleOptions } from './app-bundle.ts';
import { createAppBundleRoutes } from './app-bundle.ts';

const OK = 200;
const CREATED = 201;
const NO_CONTENT = 204;
const ACCEPTED = 202;
const CONFLICT = 409;
const UNAVAILABLE = 503;
const DAILY_TEXT = /^\/api\/daily\/text$/;
const UNKNOWN_STATUS = 'неизвестный статус';
const BRANCHES_OFF: BranchesState = { enabled: false, current: null, directions: {} };
const JIRA_OFF: JiraHealth = { state: 'off', message: 'Jira не настроена', checkedAt: null, polling: false };

type Params = Record<string, unknown>;

export interface RecordingOpener {
  open(file: string): Promise<void>;
}

export interface ApiOptions {
  /** opens a call's video in the system player; none, the button answers 503 */
  recordings?: RecordingOpener;
  summary?: SummaryConfig;
  code?: CodeConfig;
  agent?: AgentConfig;
  jira?: JiraPoller;
  chat?: ChatPoller;
  /** the directions' branches: scanned along with the Jira refresh, checked out by the button */
  branches?: Branches;
  /** the update by the button; none, it is off */
  update?: UpdateOptions;
  /** after a change of the pomodoro: the server sets its timer anew */
  onFocus?: () => void;
  /** the integrations page; none, it answers 503 */
  integrations?: IntegrationRoutesOptions;
  chatApp?: ChatAppOptions;
  /** Jenkins builds of a branch; none, the list is empty and starting answers 503 */
  builds?: BuildRoutesOptions;
  /** Worklog.app; none, its routes answer 503 */
  appBundle?: AppBundleOptions;
}

export function createApiRoutes(store: Store, history: History, clientCount: () => number, { summary, code, agent, jira, chat, branches, update, onFocus, integrations, recordings, chatApp, appBundle, builds }: ApiOptions = {}): Route[] {
  const routes = [
    route('GET', /^\/api\/health$/, async () => ({ status: OK, body: { ok: true, clients: clientCount() } })),
    route('GET', /^\/api\/state$/, async () => ({ status: OK, body: windowState(await store.read()) })),
    route('GET', /^\/api\/calls\/([^/]+)$/, async ctx => {
      const call = (await store.read()).calls.find(c => c.id === ctx.params[0]);
      if (call === undefined) throw new NotFoundError(`Созвон не найден: ${ctx.params[0]}`);
      return { status: OK, body: call };
    }),
    route('GET', /^\/api\/call-search$/, async ctx => {
      const query = ctx.query.get('q') ?? '';
      const hits = (await store.read()).calls.flatMap(call => {
        const snippet = transcriptSnippet(call.transcript, query);
        return snippet === null ? [] : [{ id: call.id, snippet }];
      });
      return { status: OK, body: hits };
    }),
    route('GET', /^\/api\/profile$/, async () => ({ status: OK, body: { profile: store.profile } })),

    route('POST', /^\/api\/directions$/, async ctx => {
      const body = await readObject(ctx);
      const direction = await store.createDirection({
        title: requiredString(body, 'title'),
        status: optionalOneOf(body, 'status', STATUSES, UNKNOWN_STATUS),
        ticketKeys: optionalStringArray(body, 'tickets'),
        waitingFor: optionalString(body, 'waitingFor'),
      });
      return { status: CREATED, body: direction };
    }),
    route('PATCH', /^\/api\/directions\/([^/]+)$/, async ctx => {
      const [id] = ctx.params;
      const body = await readObject(ctx);
      const direction = await store.patchDirection(id, {
        title: optionalString(body, 'title'),
        waitingFor: nullableString(body, 'waitingFor'),
      });
      return { status: OK, body: direction };
    }),
    route('POST', /^\/api\/directions\/([^/]+)\/status$/, async ctx => {
      const [id] = ctx.params;
      const body = await readObject(ctx);
      const status = requiredOneOf(body, 'status', STATUSES, UNKNOWN_STATUS);
      const direction = await store.setStatus(id, status, {
        waitingFor: nullableString(body, 'waitingFor'),
        index: optionalInteger(body, 'index'),
      });
      return { status: OK, body: direction };
    }),
    route('POST', /^\/api\/directions\/([^/]+)\/unmark$/, async ctx => ({ status: OK, body: await store.clearMark(ctx.params[0]) })),
    route('DELETE', /^\/api\/directions\/([^/]+)$/, async ctx => {
      await store.deleteDirection(ctx.params[0]);
      return { status: NO_CONTENT };
    }),
    route('POST', /^\/api\/directions\/([^/]+)\/events$/, async ctx => {
      const body = await readObject(ctx);
      const event = await store.addEvent(ctx.params[0], requiredString(body, 'text'), 'manual');
      return { status: CREATED, body: event };
    }),
    route('POST', /^\/api\/directions\/([^/]+)\/tickets$/, async ctx => {
      const body = await readObject(ctx);
      const ticket = await store.addTicket(ctx.params[0], requiredString(body, 'key'));
      return { status: CREATED, body: ticket };
    }),
    route('DELETE', /^\/api\/directions\/([^/]+)\/tickets\/([^/]+)$/, async ctx => {
      await store.removeTicket(ctx.params[0], ctx.params[1]);
      return { status: NO_CONTENT };
    }),
    route('POST', /^\/api\/directions\/([^/]+)\/links$/, async ctx => {
      const body = await readObject(ctx);
      const link = await store.addLink(ctx.params[0], {
        url: requiredString(body, 'url'),
        title: optionalString(body, 'title'),
        kind: optionalOneOf(body, 'kind', LINK_KINDS, 'неизвестный вид ссылки'),
        description: optionalString(body, 'description'),
      });
      return { status: CREATED, body: link };
    }),
    route('PATCH', /^\/api\/directions\/([^/]+)\/links$/, async ctx => {
      const body = await readObject(ctx);
      const link = await store.setLinkDescription(ctx.params[0], requiredString(body, 'url'), requiredDescription(body));
      return { status: OK, body: link };
    }),
    route('DELETE', /^\/api\/directions\/([^/]+)\/links$/, async ctx => {
      await store.removeLink(ctx.params[0], requiredQuery(ctx, 'url'));
      return { status: NO_CONTENT };
    }),

    route('POST', /^\/api\/todos$/, async ctx => {
      const body = await readObject(ctx);
      const todo = await store.addTodo({
        text: requiredString(body, 'text'),
        directionId: optionalString(body, 'directionId'),
        requestedBy: optionalString(body, 'requestedBy'),
        due: optionalString(body, 'due'),
        url: optionalString(body, 'url'),
        time: optionalString(body, 'time'),
        callId: optionalString(body, 'callId'),
      });
      return { status: CREATED, body: todo };
    }),
    route('PATCH', /^\/api\/todos\/([^/]+)$/, async ctx => {
      const [id] = ctx.params;
      const body = await readObject(ctx);
      const patch: TodoPatch = {
        done: optionalBoolean(body, 'done'),
        text: optionalString(body, 'text'),
        directionId: nullableString(body, 'directionId'),
        requestedBy: nullableString(body, 'requestedBy'),
        due: nullableString(body, 'due'),
        url: nullableString(body, 'url'),
        time: nullableString(body, 'time'),
        note: nullableString(body, 'note'),
        background: optionalBoolean(body, 'background'),
      };
      return { status: OK, body: await store.updateTodo(id, patch) };
    }),
    route('PUT', /^\/api\/todos\/([^/]+)\/repeat$/, async ctx => {
      const body = await readObject(ctx);
      const days = (optionalStringArray(body, 'days') ?? []).map(day => oneOfValue(day, 'days', REPEAT_DAYS, 'нет такого дня'));
      return { status: OK, body: await store.setTodoRepeat(ctx.params[0], days) };
    }),
    route('DELETE', /^\/api\/todos\/([^/]+)\/repeat$/, async ctx => ({ status: OK, body: await store.setTodoRepeat(ctx.params[0], null) })),
    route('POST', /^\/api\/todos\/([^/]+)\/move$/, async ctx => {
      const body = await readObject(ctx);
      await store.moveTodo(ctx.params[0], requiredInteger(body, 'index'));
      return { status: NO_CONTENT };
    }),
    route('DELETE', /^\/api\/todos\/([^/]+)$/, async ctx => {
      await store.deleteTodo(ctx.params[0]);
      return { status: NO_CONTENT };
    }),

    route('POST', /^\/api\/link-groups$/, async ctx => {
      const body = await readObject(ctx);
      const group = await store.addQuickLink(requiredString(body, 'groupTitle'), {
        title: requiredString(body, 'title'),
        url: requiredString(body, 'url'),
        description: optionalString(body, 'description'),
      });
      return { status: CREATED, body: group };
    }),
    route('PATCH', /^\/api\/link-groups\/([^/]+)\/links$/, async ctx => {
      const body = await readObject(ctx);
      const link = await store.setQuickLinkDescription(ctx.params[0], requiredString(body, 'url'), requiredDescription(body));
      return { status: OK, body: link };
    }),

    route('POST', /^\/api\/notes$/, async ctx => {
      const body = await readObject(ctx);
      const note = await store.createNote({ ...notePatch(body), title: requiredString(body, 'title') });
      return { status: CREATED, body: note };
    }),
    route('PATCH', /^\/api\/notes\/([^/]+)$/, async ctx => ({ status: OK, body: await store.updateNote(ctx.params[0], notePatch(await readObject(ctx))) })),
    route('DELETE', /^\/api\/notes\/([^/]+)$/, async ctx => {
      await store.deleteNote(ctx.params[0]);
      return { status: NO_CONTENT };
    }),
    route('POST', /^\/api\/colleagues$/, async ctx => {
      const body = await readObject(ctx);
      const colleague = await store.createColleague({
        name: requiredString(body, 'name'),
        position: optionalString(body, 'position'),
        team: optionalString(body, 'team'),
        areas: optionalStringArray(body, 'areas'),
        contact: optionalString(body, 'contact'),
        birthday: optionalString(body, 'birthday'),
        note: optionalString(body, 'note'),
        chat: optionalString(body, 'chat'),
      });
      return { status: CREATED, body: colleague };
    }),
    route('PATCH', /^\/api\/colleagues\/([^/]+)$/, async ctx => ({ status: OK, body: await store.updateColleague(ctx.params[0], colleaguePatch(await readObject(ctx))) })),
    route('POST', /^\/api\/agreements$/, async ctx => {
      const body = await readObject(ctx);
      const agreement = await store.addAgreement({
        text: requiredString(body, 'text'),
        participantIds: optionalStringArray(body, 'participantIds') ?? [],
        date: optionalString(body, 'date'),
        directionId: optionalString(body, 'directionId'),
        url: optionalString(body, 'url'),
      });
      return { status: CREATED, body: agreement };
    }),
    route('DELETE', /^\/api\/agreements\/([^/]+)$/, async ctx => {
      await store.deleteAgreement(ctx.params[0]);
      return { status: NO_CONTENT };
    }),
    route('PATCH', /^\/api\/calls\/([^/]+)$/, async ctx => {
      const body = await readObject(ctx);
      return {
        status: OK,
        body: windowCall(
          await store.updateCall(ctx.params[0], {
            title: nullableString(body, 'title'),
            attended: optionalBoolean(body, 'attended'),
            summary: optionalString(body, 'summary'),
            forMe: optionalStringArray(body, 'forMe'),
            topics: optionalTopics(body, 'topics'),
            promises: optionalPromises(body, 'promises'),
            outcomes: optionalStringArray(body, 'outcomes'),
            open: optionalStringArray(body, 'open'),
            next: optionalStringArray(body, 'next'),
          }),
        ),
      };
    }),
    route('POST', /^\/api\/calls\/([^/]+)\/read$/, async ctx => {
      const body = await readObject(ctx);
      return { status: OK, body: windowCall(await store.setCallRead(ctx.params[0], requiredBoolean(body, 'read'))) };
    }),
    route('POST', /^\/api\/calls\/([^/]+)\/promises\/([^/]+)$/, async ctx => {
      const body = await readObject(ctx);
      return { status: OK, body: windowCall(await store.setCallPromiseDone(ctx.params[0], ctx.params[1], requiredBoolean(body, 'done'))) };
    }),
    route('POST', /^\/api\/calls\/([^/]+)\/recording$/, async ctx => {
      const call = (await store.read()).calls.find(c => c.id === ctx.params[0]);
      if (call === undefined) throw new NotFoundError(`Созвон не найден: ${ctx.params[0]}`);
      if (call.recording === undefined) throw new NotFoundError('У созвона нет записи');
      if (recordings === undefined) throw new HttpError(UNAVAILABLE, 'Открытие записи не настроено');
      if (!/^https:\/\//.test(call.recording)) {
        try {
          await access(call.recording);
        } catch {
          throw new NotFoundError(`Файл записи не найден: ${call.recording}`);
        }
      }
      await recordings.open(call.recording);
      return { status: NO_CONTENT };
    }),
    route('DELETE', /^\/api\/calls\/([^/]+)$/, async ctx => {
      await store.deleteCall(ctx.params[0]);
      return { status: NO_CONTENT };
    }),
    route('DELETE', /^\/api\/link-groups\/([^/]+)\/links$/, async ctx => {
      await store.removeQuickLink(ctx.params[0], requiredQuery(ctx, 'url'));
      return { status: NO_CONTENT };
    }),

    route('PUT', DAILY_TEXT, async ctx => {
      const body = await readObject(ctx);
      const text = body.text === null ? null : requiredString(body, 'text');
      return { status: OK, body: await store.setDraftText(requiredString(body, 'periodStart'), text) };
    }),
    route('DELETE', /^\/api\/daily\/items\/([^/]+)$/, async ctx => {
      await store.removeSummaryItem(ctx.params[0]);
      return { status: NO_CONTENT };
    }),
    route('PATCH', /^\/api\/daily\/items\/([^/]+)$/, async ctx => {
      const body = await readObject(ctx);
      const directionId = body.directionId === null ? null : requiredString(body, 'directionId');
      return { status: OK, body: await store.setSummaryItemDirection(ctx.params[0], directionId) };
    }),
    route('POST', /^\/api\/daily\/candidates\/([^/]+)\/accept$/, async ctx => ({ status: CREATED, body: await store.acceptCandidate(ctx.params[0]) })),
    route('DELETE', /^\/api\/daily\/candidates\/([^/]+)$/, async ctx => {
      await store.dismissCandidate(ctx.params[0]);
      return { status: NO_CONTENT };
    }),
    route('POST', /^\/api\/agent\/runs\/([^/]+)\/finish$/, async ctx => ({ status: OK, body: await store.finishRun(ctx.params[0]) })),
    route('POST', /^\/api\/daily\/held$/, async ctx => {
      const body = await readObject(ctx);
      const daily = await store.holdDaily({ periodStart: requiredString(body, 'periodStart'), text: requiredString(body, 'text') });
      return { status: CREATED, body: daily };
    }),
  ];
  return [
    ...routes.map(item => route(item.method, item.pattern, ctx => history.track(() => item.handler(ctx), item.pattern === DAILY_TEXT ? 'daily-text' : null))),
    // outside history: undo must not take back the «running» mark of a run still in progress
    route('POST', /^\/api\/daily\/summary$/, async () => {
      if (summary === undefined) throw new HttpError(UNAVAILABLE, 'Выжимка из сессий не настроена');
      // the restart at the end of an update would cut the agent off
      if (await updateRunning(update)) throw new HttpError(CONFLICT, 'Идёт обновление Worklog');
      await startSummary(store, summary);
      return { status: ACCEPTED, body: { started: true } };
    }),
    ...createUpdateRoutes(update, async () => summaryRunState((await store.read()).draft?.run ?? null, new Date()) === 'running'),
    ...createIntegrationRoutes(integrations, async () => {
      if (summaryRunState((await store.read()).draft?.run ?? null, new Date()) === 'running') return 'Идёт сборка дейлика из сессий — поменяйте после неё';
      return (await updateRunning(update)) ? 'Идёт обновление Worklog' : null;
    }),
    ...createChatAppRoutes(chatApp),
    // outside history: a build started is not the user's data to undo
    ...createBuildRoutes(builds),
    ...createAppBundleRoutes(appBundle),
    // outside history: a pomodoro is no change of the user's data, and undo must not stop or restart one
    route('POST', /^\/api\/focus$/, async ctx => {
      const body = await readObject(ctx);
      const focus = await store.changeFocus(requiredOneOf(body, 'action', FOCUS_ACTIONS, 'нет такого действия'), optionalString(body, 'todoId'));
      onFocus?.();
      return { status: OK, body: focus };
    }),
    // outside history as well: undo must not bring the tour back
    route('PATCH', /^\/api\/onboarding$/, async ctx => {
      const body = await readObject(ctx);
      const tourClosed = optionalBoolean(body, 'tourClosed');
      const stepsHidden = optionalBoolean(body, 'stepsHidden');
      const stepsDone = optionalBoolean(body, 'stepsDone');
      const tabsRead = optionalBoolean(body, 'tabsRead');
      const whatsNewSeen = optionalString(body, 'whatsNewSeen');
      return {
        status: OK,
        body: await store.setOnboarding({
          ...(tourClosed === undefined ? {} : { tourClosed }),
          ...(stepsHidden === undefined ? {} : { stepsHidden }),
          ...(stepsDone === undefined ? {} : { stepsDone }),
          ...(tabsRead === undefined ? {} : { tabsRead }),
          ...(whatsNewSeen === undefined ? {} : { whatsNewSeen }),
        }),
      };
    }),
    // outside history as well: undo cannot close the Warp tab
    route('POST', /^\/api\/agent\/runs$/, async ctx => {
      if (agent === undefined) throw new HttpError(UNAVAILABLE, 'Запуск агента не настроен');
      const body = await readObject(ctx);
      const run = await launchAgent(store, agent, {
        template: requiredOneOf(body, 'template', AGENT_TEMPLATES, 'неизвестный шаблон'),
        ...integrationOf(body),
        directionId: optionalString(body, 'directionId'),
        todoId: optionalString(body, 'todoId'),
        include: (optionalStringArray(body, 'include') ?? []).map(part => oneOfValue(part, 'include', AGENT_CONTEXT_PARTS, 'неизвестная часть контекста')),
        extra: optionalString(body, 'extra') ?? '',
        branch: requiredString(body, 'branch'),
        ...agentOf(body),
      });
      return { status: CREATED, body: run };
    }),
    route('GET', /^\/api\/agent\/launcher$/, async () => {
      if (agent === undefined) throw new HttpError(UNAVAILABLE, 'Запуск агента не настроен');
      return { status: OK, body: { terminal: agent.terminal, codeRoot: homeShortened(agent.codeRoot), agents: installedAgents(agent.bins), defaultAgent: agent.defaultAgent } };
    }),
    route('GET', /^\/api\/agent\/branch$/, async ctx => {
      if (agent === undefined) throw new HttpError(UNAVAILABLE, 'Запуск агента не настроен');
      return { status: OK, body: { place: await branchPlace(agent.codeRoot, requiredQuery(ctx, 'name')) } };
    }),
    route('POST', /^\/api\/open-file$/, async ctx => {
      if (code === undefined) throw new HttpError(UNAVAILABLE, 'Открытие файлов не настроено');
      if (code.editor === null) throw new HttpError(UNAVAILABLE, 'Редактор не выбран: worklog config set WORKLOG_EDITOR jetbrains|vscode|cursor');
      const body = await readObject(ctx);
      const line = optionalInteger(body, 'line');
      await openInEditor(code.root, code.editor, line === undefined ? { path: requiredString(body, 'path') } : { path: requiredString(body, 'path'), line });
      return { status: NO_CONTENT };
    }),
    route('GET', /^\/api\/note-files\/missing$/, async () => ({
      status: OK,
      body: { missing: code === undefined ? [] : await missingFiles(code.root, (await store.read()).notes), openable: code !== undefined && code.editor !== null },
    })),
    route('GET', /^\/api\/chat\/directs$/, async () => ({ status: OK, body: chat?.current() ?? { origin: null, directs: [], checkedAt: null, error: null } })),
    route('GET', /^\/api\/jira$/, async () => ({ status: OK, body: jira?.health() ?? JIRA_OFF })),
    // outside history: statuses from Jira are not the user's change to take back
    route('POST', /^\/api\/jira\/refresh$/, async () => {
      const [health] = await Promise.all([jira === undefined ? JIRA_OFF : jira.refresh(), branches?.scan()]);
      return { status: OK, body: health };
    }),
    route('GET', /^\/api\/branches$/, async () => ({ status: OK, body: branches === undefined ? BRANCHES_OFF : await branches.state() })),
    // outside history: the checked-out branch is not Worklog's data
    route('POST', /^\/api\/branches\/checkout$/, async ctx => {
      if (branches === undefined) throw new HttpError(UNAVAILABLE, 'Папка проекта не настроена');
      return { status: OK, body: await branches.checkout(requiredString(await readObject(ctx), 'branch')) };
    }),
    route('POST', /^\/api\/undo$/, async () => historyAnswer(await history.undo(store), 'Нельзя отменить: эти данные изменились после этого')),
    route('POST', /^\/api\/redo$/, async () => historyAnswer(await history.redo(store), 'Нельзя повторить: эти данные изменились после отмены')),
  ];
}

function historyAnswer(result: HistoryResult, conflict: string): RouteResult {
  if (result === 'conflict') throw new HttpError(CONFLICT, conflict);
  return { status: OK, body: { applied: result === 'applied' } };
}

/** ~/Projects/app instead of /Users/me/Projects/app */
function homeShortened(folder: string): string {
  const home = homedir();
  return folder === home || folder.startsWith(`${home}/`) ? `~${folder.slice(home.length)}` : folder;
}

function route(method: string, pattern: RegExp, handler: (ctx: RouteContext) => Promise<RouteResult>): Route {
  return { method, pattern, handler };
}

async function readObject(ctx: RouteContext): Promise<Params> {
  const body = await ctx.readBody();
  if (body === undefined) return {};
  if (!isRecord(body)) throw new ValidationError('Тело запроса должно быть JSON-объектом');
  return Object.fromEntries(Object.entries(body));
}

function wrongType(key: string, expected: string): ValidationError {
  return new ValidationError(`Поле ${key}: ожидается ${expected}`);
}

function requiredString(body: Params, key: string): string {
  const value = body[key];
  if (typeof value !== 'string') throw wrongType(key, 'строка');
  return value;
}

function optionalString(body: Params, key: string): string | undefined {
  return body[key] === undefined ? undefined : requiredString(body, key);
}

function nullableString(body: Params, key: string): string | null | undefined {
  return body[key] === null ? null : optionalString(body, key);
}

function optionalStringArray(body: Params, key: string): string[] | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw wrongType(key, 'массив строк');
  return value.map(item => {
    if (typeof item !== 'string') throw wrongType(key, 'массив строк');
    return item;
  });
}

function requiredInteger(body: Params, key: string): number {
  const value = body[key];
  if (typeof value !== 'number' || !Number.isInteger(value)) throw wrongType(key, 'целое число');
  return value;
}

function optionalInteger(body: Params, key: string): number | undefined {
  return body[key] === undefined ? undefined : requiredInteger(body, key);
}

function optionalBoolean(body: Params, key: string): boolean | undefined {
  return body[key] === undefined ? undefined : requiredBoolean(body, key);
}

function requiredBoolean(body: Params, key: string): boolean {
  const value = body[key];
  if (typeof value !== 'boolean') throw wrongType(key, 'true или false');
  return value;
}

function optionalTopics(body: Params, key: string): CallTopic[] | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw wrongType(key, 'массив тем');
  return value.map(item => {
    if (!isRecord(item) || typeof item.title !== 'string' || typeof item.text !== 'string') throw wrongType(key, 'массив тем { title, at?, text }');
    if (item.at !== undefined && (typeof item.at !== 'number' || !Number.isInteger(item.at) || item.at < 0)) throw wrongType(key, 'массив тем { title, at?, text }');
    return { title: item.title, ...(typeof item.at === 'number' ? { at: item.at } : {}), text: item.text };
  });
}

function optionalPromises(body: Params, key: string): NewCallPromise[] | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw wrongType(key, 'массив обещаний');
  return value.map(item => {
    const shape = 'массив обещаний { colleagueId или guest, text }';
    if (!isRecord(item) || typeof item.text !== 'string') throw wrongType(key, shape);
    if (typeof item.colleagueId === 'string') return { colleagueId: item.colleagueId, text: item.text };
    if (typeof item.guest === 'string') return { guest: item.guest, text: item.text };
    throw wrongType(key, shape);
  });
}

function requiredOneOf<T extends string>(body: Params, key: string, values: readonly T[], noun: string): T {
  return oneOfValue(requiredString(body, key), key, values, noun);
}

function oneOfValue<T extends string>(value: string, key: string, values: readonly T[], noun: string): T {
  const found = values.find(v => v === value);
  if (found === undefined) throw new ValidationError(`Поле ${key}: ${noun} ${value}`);
  return found;
}

function optionalOneOf<T extends string>(body: Params, key: string, values: readonly T[], noun: string): T | undefined {
  return body[key] === undefined ? undefined : requiredOneOf(body, key, values, noun);
}

function requiredDescription(body: Params): string | null {
  const value = nullableString(body, 'description');
  if (value === undefined) throw wrongType('description', 'строка или null');
  return value;
}

/** transcripts stay out: the window asks for one when it opens the call */
function windowCall(call: Call): Call {
  return { ...call, transcript: '', transcriptChars: call.transcript.length };
}

function windowState(state: WorklogState): WorklogState {
  return { ...state, calls: state.calls.map(windowCall) };
}

function colleaguePatch(body: Params): ColleaguePatch {
  return {
    name: optionalString(body, 'name'),
    position: nullableString(body, 'position'),
    team: nullableString(body, 'team'),
    areas: optionalStringArray(body, 'areas'),
    contact: nullableString(body, 'contact'),
    birthday: nullableString(body, 'birthday'),
    note: nullableString(body, 'note'),
    chat: nullableString(body, 'chat'),
    archived: optionalBoolean(body, 'archived'),
  };
}

function notePatch(body: Params): NotePatch {
  return {
    title: optionalString(body, 'title'),
    body: optionalString(body, 'body'),
    directionIds: optionalStringArray(body, 'directionIds'),
    files: optionalList(body, 'files', 'список {path, line?}', isNoteFile),
    urls: optionalList(body, 'urls', 'список {url, title?}', isNoteUrl),
    beforeStage: body.beforeStage === null ? null : optionalOneOf(body, 'beforeStage', CHECKLIST_STAGES, 'неизвестный этап чек-листа'),
    ...(body.verified === true ? { verified: true } : {}),
  };
}

function optionalList<T>(body: Params, key: string, expected: string, guard: (v: unknown) => v is T): T[] | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every(guard)) throw wrongType(key, expected);
  return value;
}

function requiredQuery(ctx: RouteContext, key: string): string {
  const value = ctx.query.get(key);
  if (value === null) throw new ValidationError(`Параметр ${key} обязателен`);
  return value;
}

function integrationOf(body: Record<string, unknown>): { integration?: IntegrationTask } {
  const name = optionalString(body, 'integration');
  return name === undefined ? {} : { integration: oneOfValue(name, 'integration', INTEGRATION_TASKS, 'неизвестная интеграция') };
}

function agentOf(body: Record<string, unknown>): { agent?: Agent } {
  const name = optionalString(body, 'agent');
  return name === undefined ? {} : { agent: oneOfValue(name, 'agent', AGENTS, 'неизвестный агент') };
}
