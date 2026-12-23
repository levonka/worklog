import type { AppOptions } from './app.ts';
import { createApp } from './app.ts';
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { UPDATE_CHECK_MS, botDirections, withPersonalBranch } from '../shared/model.ts';
import {
  CHROME_DIR,
  AGENT_SETUP,
  AGENT_MODELS,
  CODE_ROOT,
  DATA_DIR,
  EDITOR,
  ENV_FILE,
  GITLAB_USER,
  integrationSettings,
  IDLE_MS,
  CLOSE_MS,
  INSTALL_MODE,
  JIRA_FILES,
  JIRA_ON,
  JIRA_POLL_MS,
  LOGS_DIR,
  CHAT_POLL_MS,
  CONTENT_VERSION,
  OPEN_BIN,
  OSASCRIPT_BIN,
  PERSONAL_BRANCH,
  PLATFORM,
  PORT,
  POWERSHELL_BIN,
  CMD_BIN,
  PROFILE_PATH,
  PROGRAM_HOME,
  RELEASES_URL,
  ROOT_DIR,
  SECRETS_BIN,
  setting,
  SHELL_VERSION,
  SNAPSHOT_PLACE,
  STATIC_DIR,
  TERMINAL,
  UPDATE_CHECK_ON,
  UPDATE_RUN_FILE,
  WARP_TAB_DIR,
  WT_BIN,
} from './config.ts';
import { appBundlePath, programAppBundle, systemAppBundle } from './app-bundle.ts';
import { rocketChatAppPaths, rocketChatInstalled } from './chat-app.ts';
import type { ChatFetch, ChatSpace } from './chat.ts';
import { chatFetch, fetchChatDirects, fetchChatHistory, fetchChatThread, postChatMessage, updateChatMessage, deleteChatMessage } from './chat.ts';
import { connectChatRealtime } from './chat-realtime.ts';
import type { BotCode } from './bot.ts';
import { BOT_ROUTE_TIMEOUT_MS, botAgentArgs, botRouteArgs, runBotAgent } from './bot-agent.ts';
import { cleanBotCopies, findQuestionBranch, prepareBotCopy } from './bot-code.ts';
import { readBotLog, readBotStyle, saveBotEntry, saveBotStyle } from './bot-log.ts';
import { Store } from './store.ts';
import { setEnvValue } from './env-file.ts';
import { defaultMachine, doctorProbes } from './doctor.ts';
import { chromeProfileDir } from './favicons.ts';
import { findBin } from './integrations.ts';
import { launchRestart, liveNode } from './server-process.ts';
import { isErrorCode } from './fs-utils.ts';
import { createJiraClient, jiraConfig } from './jira.ts';
import { SECURITY_BIN, secretStore } from './secrets.ts';
import { companyTls, createJenkins } from './jenkins.ts';
import { dataSnapshotsFor } from './data-snapshot.ts';
import { gitReadyCheck } from './git-ready.ts';
import { loadProfile } from './profile.ts';
import { fetchLatest, httpText, releaseKeyOf } from './release-check.ts';
import { currentVersion, gitIn, updateFacts } from './update-check.ts';
import { openTarget } from './platform.ts';
import { agentCliCommand } from './program-links.ts';
import { spawnCommand } from './win-command.ts';

const { profile, error: profileError } = await loadProfile(PROFILE_PATH);
if (profileError !== null) console.error(profileError);
const profileJira = profile?.jira;
/** the profile with the personal branch template; the bot keeps the company's, it looks for colleagues' branches */
const ownProfile = withPersonalBranch(profile, PERSONAL_BRANCH);
const clone = gitIn(ROOT_DIR);
/** in the program on a Mac without the developer tools git only opens their install dialog: nothing runs it then */
const gitReady = gitReadyCheck(INSTALL_MODE, PLATFORM);
const secrets = secretStore(PLATFORM, { securityBin: SECURITY_BIN, secretsBin: SECRETS_BIN });
const readSecret = (service: string): Promise<string | null> => secrets.read(service);
const jenkins = createJenkins({ readPassword: readSecret, tls: companyTls(JIRA_FILES, readSecret) });

/** the chat as the settings are now: a chat connected on «Интеграции» works without a restart */
async function chatConnect(): Promise<{ space: ChatSpace; fetch: ChatFetch } | null> {
  const { chatOrigin, chatUser, chatService } = integrationSettings();
  if (chatOrigin === null || chatUser === null) return null;
  const token = await secrets.read(chatService);
  return token === null || token === '' ? null : { space: { origin: chatOrigin, userId: chatUser, token }, fetch: chatFetch };
}

/** the bot's copies of the code beside the project; none without a project folder or a branch in the profile */
function botCode(): BotCode | null {
  if (CODE_ROOT === undefined || profile?.branch === undefined) return null;
  const opts = { platform: PLATFORM, codeRoot: CODE_ROOT, base: profile.branch.base, branchPrefix: profile.branch.prefix };
  const withGit = async <T>(work: () => Promise<T>): Promise<T> => {
    if (!(await gitReady())) throw new Error('git не найден');
    return work();
  };
  return {
    base: opts.base,
    find: (texts, keys) => withGit(() => findQuestionBranch(opts, texts, keys)),
    prepare: branch => withGit(() => prepareBotCopy(opts, branch)),
    clean: () => withGit(() => cleanBotCopies(opts)),
  };
}

const claudeBin = AGENT_SETUP.bins.claude ?? null;

/** the program looks at the releases of the public repository, a clone at its git remote */
async function updateOptions(): Promise<NonNullable<AppOptions['update']>> {
  const common = { intervalMs: UPDATE_CHECK_MS, runFile: UPDATE_RUN_FILE, launch: launchUpdate };
  if (INSTALL_MODE === 'clone') return { ...common, facts: () => updateFacts(clone), version: await currentVersion(clone) };
  const key = releaseKeyOf(RELEASES_URL, setting('WORKLOG_RELEASE_PUBLIC_KEY'));
  return { ...common, release: { latest: () => fetchLatest(httpText, RELEASES_URL, key), content: CONTENT_VERSION ?? '', shell: SHELL_VERSION }, version: CONTENT_VERSION };
}

/** where a detached helper looks for a surviving copy of Node: the program's runtime folder */
const NODE_HOME = INSTALL_MODE === 'program' ? PROGRAM_HOME : null;

/** server/update-main.ts, detached: it outlives this server, stops it and starts the new version */
function launchUpdate(startedAt: string, step?: 'shell'): void {
  mkdirSync(LOGS_DIR, { recursive: true });
  const out = openSync(path.join(LOGS_DIR, 'update.log'), 'a');
  try {
    const args = [path.join(ROOT_DIR, 'server', 'update-main.ts'), '--pid', String(process.pid), '--started-at', startedAt, ...(step === undefined ? [] : [`--${step}`])];
    const child = spawn(liveNode(process.execPath, NODE_HOME, PLATFORM), args, { cwd: ROOT_DIR, env: process.env, detached: true, windowsHide: true, stdio: ['ignore', out, out] });
    // a node binary removed by an upgrade fails the spawn: the live server must not crash on it
    child.on('error', error => console.error('Обновление не запустилось:', error.message));
    if (child.pid === undefined) throw new Error('процесс обновления не запустился');
    child.unref();
  } finally {
    closeSync(out);
  }
}

try {
  const app = await createApp({
    profile: ownProfile,
    seedExample: true,
    dataDir: DATA_DIR,
    snapshots: dataSnapshotsFor(DATA_DIR, SNAPSHOT_PLACE),
    port: PORT,
    staticDir: STATIC_DIR,
    idleMs: IDLE_MS,
    closeMs: CLOSE_MS,
    onIdle: () => process.exit(0),
    chromeProfileDir: await chromeProfileDir(CHROME_DIR),
    ...(CODE_ROOT === undefined
      ? {}
      : {
          code: { root: CODE_ROOT, editor: EDITOR, platform: PLATFORM },
          agent: {
            runsDir: path.join(DATA_DIR, 'runs'),
            codeRoot: CODE_ROOT,
            bins: AGENT_SETUP.bins,
            defaultAgent: AGENT_SETUP.main,
            platform: PLATFORM,
            models: AGENT_MODELS,
            terminal: TERMINAL,
            warpTabDir: WARP_TAB_DIR,
            openBin: OPEN_BIN,
            osascriptBin: OSASCRIPT_BIN,
            cliCommand: agentCliCommand(PLATFORM, INSTALL_MODE, PROGRAM_HOME),
            windows: { wtBin: WT_BIN, powershellBin: POWERSHELL_BIN, cmdBin: CMD_BIN },
          },
          ...(profile?.branch === undefined ? {} : { branches: { codeRoot: CODE_ROOT, pollMs: JIRA_POLL_MS, gitReady } }),
        }),
    jira: profileJira === undefined || !JIRA_ON ? undefined : { connect: () => createJiraClient(jiraConfig(profileJira, JIRA_FILES, PLATFORM), readSecret), pollMs: JIRA_POLL_MS },
    chat: { connect: chatConnect, pollMs: CHAT_POLL_MS },
    bot: {
      deps: {
        settings: () => integrationSettings().bot,
        chat: chatConnect,
        realtime: connectChatRealtime,
        directs: chat => fetchChatDirects(chat.space, chat.fetch),
        thread: (chat, id) => fetchChatThread(id, chat.space, chat.fetch),
        history: (chat, roomId, since) => fetchChatHistory({ path: 'direct', name: roomId }, chat.space, chat.fetch, since),
        code: botCode(),
        runAgent: ({ prompt, cwd, diffDir, model, effort, signal, session }) => runBotAgent({ platform: PLATFORM, bin: claudeBin ?? 'claude', args: botAgentArgs({ model, effort, diffDir, session }), prompt, cwd, signal }),
        post: (chat, message) => postChatMessage(chat.space, chat.fetch, message),
        update: (chat, message) => updateChatMessage(chat.space, chat.fetch, message),
        remove: (chat, message) => deleteChatMessage(chat.space, chat.fetch, message),
        log: { read: () => readBotLog(DATA_DIR), save: entry => saveBotEntry(DATA_DIR, entry) },
        style: () => readBotStyle(DATA_DIR),
        route: async ({ prompt, model, effort, signal }) => {
          const result = await runBotAgent({ platform: PLATFORM, bin: claudeBin ?? 'claude', args: botRouteArgs({ model, effort }), prompt, cwd: tmpdir(), signal, timeoutMs: BOT_ROUTE_TIMEOUT_MS });
          return result.ok ? result.text : null;
        },
        directions: async () => botDirections((await new Store(DATA_DIR, { profile }).read()).directions),
        profile,
        claudeBin,
        platform: PLATFORM,
      },
      saveSetting: (name, value) => setEnvValue(ENV_FILE, name, value),
      saveStyle: text => saveBotStyle(DATA_DIR, text),
    },
    recordings: { open: file => openWithSystem(file, 'запись') },
    chatApp: { origin: () => integrationSettings().chatOrigin, installed: rocketChatInstalled(rocketChatAppPaths(PLATFORM, process.env, homedir())), open: link => openWithSystem(link, 'переписка') },
    builds: { jenkins, profile },
    appBundle: INSTALL_MODE === 'program' ? programAppBundle() : systemAppBundle(ROOT_DIR, appBundlePath(), app => openWithSystem(app, 'программа Worklog')),
    migration: { mode: INSTALL_MODE },
    integrations: {
      env: () => ({
        ...integrationSettings(),
        profile,
        profilePath: PROFILE_PATH,
        gitlabUser: GITLAB_USER,
        envFile: ENV_FILE,
        jiraFiles: JIRA_FILES,
        jenkins,
        platform: PLATFORM,
        terminalApps: defaultMachine(ROOT_DIR, ENV_FILE, PLATFORM, WT_BIN).apps.terminals,
        home: homedir(),
        probes: { ...doctorProbes(PLATFORM, secrets), findBin },
      }),
      writeSecret: (service, secret) => secrets.write(service, secret),
      restart: () => launchRestart(ROOT_DIR, LOGS_DIR, PLATFORM, process.pid, NODE_HOME),
    },
    update: UPDATE_CHECK_ON ? await updateOptions() : undefined,
    contentVersion: CONTENT_VERSION,
  });
  console.log(`Worklog: http://localhost:${new URL(app.url).port}`);
} catch (error) {
  if (!isErrorCode(error, 'EADDRINUSE')) throw error;
  console.error(`Worklog уже запущен на порту ${PORT}`);
  process.exit(1);
}

/** the system player for a call's video or the chat app for a link; the window waits only for the launch */
function openWithSystem(file: string, what: string): Promise<void> {
  const opener = openTarget(PLATFORM, process.env);
  return new Promise((resolve, reject) => {
    const child = spawnCommand(PLATFORM, OPEN_BIN, opener.args(file), { stdio: 'ignore' });
    child.on('error', error => reject(new Error(`Не открылась ${what}: ${error.message}`)));
    child.on('close', code => (code === 0 || !opener.trustsExitCode ? resolve() : reject(new Error(`Не открылась ${what}: open завершился с кодом ${code}`))));
  });
}
