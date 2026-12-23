import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AgentConfig } from './agent-launch.ts';
import { createApiRoutes } from './api.ts';
import type { RecordingOpener } from './api.ts';
import type { BuildRoutesOptions } from './build-routes.ts';
import type { ChatAppOptions } from './chat-app.ts';
import type { AppBundleOptions } from './app-bundle.ts';
import type { MigrationOptions } from './migration.ts';
import type { IntegrationRoutesOptions } from './integration-routes.ts';
import type { CodeConfig } from './code-files.ts';
import type { DataSnapshots } from './data-snapshot.ts';
import { dataSnapshotsFor } from './data-snapshot.ts';
import { STATUS_NOT_FOUND, assertLocalHost, assertSameOrigin, matchRoute, readJsonBody, sendError, sendJson, sendText } from './http.ts';
import type { Route } from './http.ts';
import { serveCallFrame } from './call-frame-http.ts';
import { createFavicons, serveFavicon } from './favicons.ts';
import type { Favicons } from './favicons.ts';
import { History } from './history.ts';
import type { Profile } from '../shared/model.ts';
import { nextFocusChange } from '../shared/model.ts';
import type { JiraClient } from './jira.ts';
import { createJiraPoller } from './jira-poller.ts';
import type { ChatPollerOptions } from './chat-poller.ts';
import { createChatPoller } from './chat-poller.ts';
import type { Bot, BotDeps } from './bot.ts';
import type { BotRoutesOptions } from './bot-routes.ts';
import { createBot } from './bot.ts';
import type { SettingName } from './env-file.ts';
import { createBranches } from './branches.ts';
import type { LsRemote } from './merge-requests.ts';
import { createLiveHub } from './live.ts';
import type { LiveHub } from './live.ts';
import { serveStatic } from './static.ts';
import { Store } from './store.ts';
import type { ReleaseManifest, UpdateFacts } from '../shared/model.ts';
import { createReleaseChecker } from './release-check.ts';
import type { UpdateChecker } from './update-check.ts';
import { createUpdateChecker } from './update-check.ts';
import { updateRunning } from './update-routes.ts';

const HOST = '127.0.0.1';
const API_PREFIX = '/api/';
const LIVE_PATH = '/api/live';
const FAVICON_PATH = '/api/favicon';
const CALL_FRAME_PATH = '/api/call-frame';
const FAVICON_SNAPSHOT_MS = 10 * 60_000;
// how soon after midnight today's repeating todos appear
const REPEAT_CHECK_MS = 5 * 60_000;
// how often the server checks whether today's snapshot of data is due
const SNAPSHOT_CHECK_MS = 60 * 60_000;
// past the end of a phase, so the advance finds it over
const FOCUS_TIMER_SLACK_MS = 50;
// data the server cannot read now is tried again this much later, not in a loop
const FOCUS_RETRY_MS = 60_000;

export interface AppOptions {
  dataDir: string;
  port: number;
  staticDir: string;
  idleMs: number;
  closeMs?: number;
  onIdle?: () => void;
  /** Chrome profile whose favicon cache gives the links their icons; none, no icons */
  chromeProfileDir?: string;
  /** the code the notes link to and the editor that opens it; none, files neither open nor get checked */
  code?: CodeConfig;
  /** how an agent's Warp tab is opened; none, launching answers 503 */
  agent?: AgentConfig;
  repeatCheckMs?: number;
  snapshotCheckMs?: number;
  /** how the daily snapshot of the data is made; none, commits of the data's own git */
  snapshots?: DataSnapshots;
  /** how to build the Jira client and how often to poll; none, Jira is off */
  jira?: { connect: () => Promise<JiraClient | string>; pollMs: number };
  /** the chat bot: answers the allowed people's questions by the code; none, its routes answer 503 */
  bot?: { deps: Omit<BotDeps, 'onChange'>; saveSetting: (name: SettingName, value: string) => Promise<void>; saveStyle: (text: string) => Promise<void> };
  /** the list of direct conversations for «new messages» marks; none, it is not polled */
  chat?: Pick<ChatPollerOptions, 'connect' | 'pollMs'>;
  /** where the directions' branches and their merge requests are looked up and checked out; none, only the base branch shows */
  branches?: { codeRoot: string; pollMs: number; lsRemote?: LsRemote; gitReady?: () => Promise<boolean> };
  /** the company profile; none, no Jira, branches, stands or platforms */
  profile?: Profile | null;
  /** put the onboarding example into empty data on start: the real app does, tests ask for it */
  seedExample?: boolean;
  /** the integrations page; none, it answers 503 */
  integrations?: IntegrationRoutesOptions;
  /** opens a call's video; none, the button answers 503 */
  recordings?: RecordingOpener;
  /** links to the chat open in its desktop app; none, they open in the browser */
  chatApp?: ChatAppOptions;
  /** Jenkins builds of a branch; none, the list is empty and starting answers 503 */
  builds?: BuildRoutesOptions;
  appBundle?: AppBundleOptions;
  /** the install mode the reminder of the old clone needs; none, its routes answer 503 */
  migration?: Omit<MigrationOptions, 'dataDir'>;
  /** the version of the code, stamped by a release; none in a clone */
  contentVersion?: string | null;
  /** the look at GitHub for a newer Worklog and the update by the button; none, both are off; `facts` for a clone, `release` for the installed program */
  update?: {
    facts?: () => Promise<UpdateFacts | null>;
    release?: { latest: () => Promise<ReleaseManifest>; content: string; shell: string | null };
    intervalMs: number;
    version: string | null;
    runFile: string;
    /** starts server/update-main.ts; throws when it could not */
    launch: (startedAt: string, step?: 'shell') => void;
    alive?: (pid: number) => boolean;
    now?: () => Date;
  };
}

export interface App {
  url: string;
  close(): Promise<void>;
}

export async function createApp(opts: AppOptions): Promise<App> {
  // before the store that records undo history: this conversion is not the user's step to undo; broken data answers 500 later, not here
  const setup = new Store(opts.dataDir, { profile: opts.profile ?? null });
  await setup.releaseJiraStages().catch(() => 0);
  if (opts.seedExample === true) await setup.seedExample().catch(() => false);
  const live = createLiveHub({ dataDir: opts.dataDir, idleMs: opts.idleMs, closeMs: opts.closeMs, onIdle: opts.onIdle ?? (() => {}) });
  const history = new History();
  const store = new Store(opts.dataDir, { onCommit: changes => history.record(changes), profile: opts.profile ?? null });
  const jira = opts.jira === undefined ? undefined : createJiraPoller({ store, connect: opts.jira.connect, pollMs: opts.jira.pollMs, onHealth: live.notify });
  const chat = opts.chat === undefined ? undefined : createChatPoller({ connect: opts.chat.connect, pollMs: opts.chat.pollMs, onChange: live.notify });
  const bot = opts.bot === undefined ? undefined : createBot({ ...opts.bot.deps, onChange: live.notify });
  const branches = opts.branches === undefined ? undefined : createBranches({ store, codeRoot: opts.branches.codeRoot, lsRemote: opts.branches.lsRemote, gitReady: opts.branches.gitReady, onChange: live.notify });
  // a change of what the check found reaches the windows like a change of data
  const checks = (source: NonNullable<AppOptions['update']>): { checker: UpdateChecker; page?: () => string | null } | undefined => {
    const common = { intervalMs: source.intervalMs, onChange: live.notify, busy: (): Promise<boolean> => updateRunning(update) };
    if (source.release !== undefined) {
      const checker = createReleaseChecker({ ...common, ...source.release });
      return { checker, page: () => checker.manifest()?.page ?? null };
    }
    return source.facts === undefined ? undefined : { checker: createUpdateChecker({ ...common, facts: source.facts }) };
  };
  const found = opts.update === undefined ? undefined : checks(opts.update);
  const update = opts.update === undefined || found === undefined ? undefined : { ...opts.update, ...found, notify: live.notify };
  // the end of a pomodoro or a break is written when it comes, so the count is right without an open window
  let focusTimer: NodeJS.Timeout | undefined;
  let focusClosed = false;
  const scheduleFocus = (): void => {
    store
      .readFocus()
      .then(focus => {
        const next = focus === null ? null : nextFocusChange(focus);
        armFocus(next === null ? null : Date.parse(next) - Date.now() + FOCUS_TIMER_SLACK_MS);
      })
      .catch(error => {
        console.error('Помидоры:', error);
        armFocus(FOCUS_RETRY_MS);
      });
  };
  const armFocus = (delayMs: number | null): void => {
    clearTimeout(focusTimer);
    if (delayMs === null || focusClosed) return;
    focusTimer = setTimeout(
      () => {
        store.advanceFocus().then(scheduleFocus, error => {
          console.error('Помидоры:', error);
          armFocus(FOCUS_RETRY_MS);
        });
      },
      Math.max(0, delayMs),
    );
    focusTimer.unref();
  };
  const routes = createApiRoutes(store, history, live.clientCount, { code: opts.code, agent: opts.agent, jira, chat, branches, update, onFocus: scheduleFocus, integrations: opts.integrations, recordings: opts.recordings, chatApp: opts.chatApp, appBundle: opts.appBundle, migration: opts.migration === undefined ? undefined : { ...opts.migration, dataDir: opts.dataDir }, builds: opts.builds, bot: botRoutes(opts.bot, bot), contentVersion: opts.contentVersion, windowCount: live.windowCount });
  const favicons = createFavicons({ profileDir: opts.chromeProfileDir ?? null, snapshotMs: FAVICON_SNAPSHOT_MS });
  let port = 0;
  const server = createServer((req, res) => {
    handle(req, res, { routes, live, favicons, store, staticDir: opts.staticDir, port: () => port }).catch(error => sendError(res, error));
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(opts.port, HOST, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    live.close();
    await favicons.close();
    throw error;
  }

  const address = server.address();
  if (address === null || typeof address === 'string') {
    live.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await favicons.close();
    throw new Error('Сервер не получил TCP-порт');
  }

  port = address.port;
  store.dropDailies().catch(error => console.error('Старые дейлики:', error));
  const applyRepeats = (): void => {
    store.applyRepeats().catch(error => console.error('Повторяющиеся дела:', error));
  };
  applyRepeats();
  store.pruneCallFolders().catch(error => console.error('Папки созвонов:', error));
  store.advanceFocus().then(scheduleFocus, error => {
    console.error('Помидоры:', error);
    armFocus(FOCUS_RETRY_MS);
  });
  const repeatTimer = setInterval(applyRepeats, opts.repeatCheckMs ?? REPEAT_CHECK_MS);
  repeatTimer.unref();
  const snapshots = opts.snapshots ?? dataSnapshotsFor(opts.dataDir, { installMode: 'clone' });
  const snapshot = (): void => {
    snapshots.daily(new Date()).catch(error => console.error('Снимок данных:', error));
  };
  snapshot();
  const snapshotTimer = setInterval(snapshot, opts.snapshotCheckMs ?? SNAPSHOT_CHECK_MS);
  snapshotTimer.unref();
  jira?.start();
  chat?.start();
  void bot?.sync();
  found?.checker.start();
  let branchTimer: NodeJS.Timeout | undefined;
  if (opts.branches !== undefined && branches !== undefined) {
    void branches.scan();
    branchTimer = setInterval(() => void branches.scan(), opts.branches.pollMs);
    branchTimer.unref();
  }

  return {
    url: `http://${HOST}:${address.port}`,
    close: async () => {
      clearInterval(repeatTimer);
      focusClosed = true;
      clearTimeout(focusTimer);
      clearInterval(snapshotTimer);
      jira?.close();
      chat?.close();
      bot?.close();
      found?.checker.close();
      clearInterval(branchTimer);
      await new Promise<void>((resolve, reject) => {
        live.close();
        server.close(error => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
      await favicons.close();
    },
  };
}

interface HandlerContext {
  routes: readonly Route[];
  live: LiveHub;
  favicons: Favicons;
  store: Store;
  staticDir: string;
  port(): number;
}

async function handle(req: IncomingMessage, res: ServerResponse, ctx: HandlerContext): Promise<void> {
  assertLocalHost(req, ctx.port());
  assertSameOrigin(req, ctx.port());
  ctx.live.touch();
  const method = req.method ?? 'GET';
  const url = new URL(req.url ?? '/', `http://${HOST}`);

  if (method === 'GET' && url.pathname === LIVE_PATH) {
    ctx.live.handle(req, res);
    return;
  }

  if (method === 'GET' && url.pathname === FAVICON_PATH) {
    await serveFavicon(req, res, url.searchParams, ctx.favicons);
    return;
  }

  if (method === 'GET' && url.pathname === CALL_FRAME_PATH) {
    await serveCallFrame(req, res, url.searchParams, ctx.store);
    return;
  }

  if (url.pathname.startsWith(API_PREFIX)) {
    const matched = matchRoute(ctx.routes, method, url.pathname);
    if (!matched) {
      sendJson(res, STATUS_NOT_FOUND, { error: `Маршрут не найден: ${method} ${url.pathname}` });
      return;
    }
    const result = await matched.route.handler({
      params: matched.params,
      query: url.searchParams,
      readBody: () => readJsonBody(req),
    });
    sendJson(res, result.status, result.body);
    return;
  }

  if (method === 'GET') await serveStatic(ctx.staticDir, url.pathname, res);
  else sendText(res, STATUS_NOT_FOUND, 'Не найдено');
}

function botRoutes(options: AppOptions['bot'], bot: Bot | undefined): BotRoutesOptions | undefined {
  if (options === undefined || bot === undefined) return undefined;
  const { deps } = options;
  return {
    bot,
    settings: deps.settings,
    ready: async () => ({ chat: (await deps.chat().catch(() => null)) !== null, claude: deps.claudeBin !== null, code: deps.code !== null }),
    log: () => deps.log.read(),
    style: () => deps.style(),
    saveStyle: options.saveStyle,
    saveSetting: options.saveSetting,
  };
}
