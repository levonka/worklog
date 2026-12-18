import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import type { Agent, AgentModel, BotSettings, InstallMode, PersonalBranch, Terminal } from '../shared/model.ts';
import { AGENTS, EDITORS, terminalFor, VERSION_PATTERN } from '../shared/model.ts';
import type { AgentSetup } from './agents.ts';
import { resolveAgents } from './agents.ts';
import type { EditorCommand } from './code-files.ts';
import { EDITOR_BINS } from './code-files.ts';
import type { LinksBrowser, SettingName } from './env-file.ts';
import { AGENT_MODEL_SETTINGS, botSettingsIn, envFilePath, readEnvFile, settingIn } from './env-file.ts';
import { dataDirOf, installModeOf, linksBrowserOf, programHome, programPaths } from './install-mode.ts';
import type { Platform } from './platform.ts';
import { chromeDir, openTarget, platformFrom, winSystemBin } from './platform.ts';
import { findProgram } from './win-command.ts';
import type { JiraFiles } from './jira.ts';
import type { SnapshotPlace } from './data-snapshot.ts';
import type { TranscribeConfig } from './transcribe.ts';
import { TALK_TOKEN_SERVICE, talkOrigin } from './talk.ts';
import { CHAT_TOKEN_SERVICE, chatOrigin } from './chat.ts';

const CONFIG_DIR = path.join(homedir(), '.config', 'worklog');
export const ENV_FILE = envFilePath();
const FILE_SETTINGS = readEnvFile(ENV_FILE);

/** the environment first, then ~/.config/worklog/env; empty is unset */
export function setting(name: SettingName): string | undefined {
  return settingIn(FILE_SETTINGS, name);
}

/** WORKLOG_PLATFORM only from the environment, for tests and the demo; otherwise the system's */
export const PLATFORM: Platform = platformFrom(process.env.WORKLOG_PLATFORM, process.platform);
/** Windows Terminal's wt.exe the way PATH finds it; null on the Mac or when it is not installed */
export const WT_BIN: string | null = PLATFORM === 'win' ? await findProgram('win', 'wt.exe') : null;
export const POWERSHELL_BIN = winSystemBin(process.env, 'powershell');
export const CMD_BIN = winSystemBin(process.env, 'cmd');
export const ROOT_DIR = path.resolve(import.meta.dirname, '..');
export const INSTALL_MODE: InstallMode = installModeOf(ROOT_DIR, setting('WORKLOG_INSTALL_MODE'));
/** where links open: WORKLOG_LINKS_BROWSER, otherwise Chrome in a clone and the default browser in the program */
export const LINKS_BROWSER: LinksBrowser = linksBrowserOf(INSTALL_MODE, setting('WORKLOG_LINKS_BROWSER'));
/** the folder of the installed program; in a clone it is not used */
export const PROGRAM_HOME = path.resolve(programHome(process.platform, { WORKLOG_HOME: setting('WORKLOG_HOME'), LOCALAPPDATA: process.env.LOCALAPPDATA }, homedir()));
const PROGRAM = programPaths(PROGRAM_HOME);
export const DATA_DIR = dataDirOf(INSTALL_MODE, ROOT_DIR, PROGRAM_HOME, setting('WORKLOG_DATA_DIR'));
export const LOGS_DIR = INSTALL_MODE === 'program' ? PROGRAM.logs : path.join(ROOT_DIR, 'logs');
/** copies of the data in the program; a clone commits into the data's own git */
export const SNAPSHOT_PLACE: SnapshotPlace = INSTALL_MODE === 'program' ? { installMode: 'program', snapshotsDir: PROGRAM.snapshots } : { installMode: 'clone' };
export const PORT = intSetting('WORKLOG_PORT', 4317);
/** a server waits this long for its first window */
export const IDLE_MS = intSetting('WORKLOG_IDLE_MS', 180_000);
/** and this long after the last window closed: enough for a reload, not for work without a window */
export const CLOSE_MS = intSetting('WORKLOG_CLOSE_MS', 15_000);
const chromeDirSetting = setting('WORKLOG_CHROME_DIR');
export const CHROME_DIR = chromeDirSetting === undefined ? chromeDir(PLATFORM, { LOCALAPPDATA: process.env.LOCALAPPDATA }, homedir()) : path.resolve(chromeDirSetting);
/** worklog-secrets.exe, the Windows Credential Manager helper: the setting, otherwise the program's own copy on Windows; empty in a clone and on the Mac */
export const SECRETS_BIN = setting('WORKLOG_SECRETS_BIN') ?? (INSTALL_MODE === 'program' && PLATFORM === 'win' ? path.win32.join(PROGRAM_HOME, 'bin', 'worklog-secrets.exe') : '');
export const STATIC_DIR = path.join(ROOT_DIR, 'web', 'dist', 'web', 'browser');
const codeRoot = setting('WORKLOG_CODE_ROOT');
/** the work project; none, opening files, the agent and MR links are off */
export const CODE_ROOT = codeRoot === undefined ? undefined : path.resolve(codeRoot);
/** what the «Интеграции» page changes; the server takes it on start, the page reads it anew */
export interface IntegrationSettings {
  jiraOn: boolean;
  transcribe: TranscribeConfig;
  agents: AgentSetup;
  terminal: Terminal;
  editor: EditorCommand | null;
  /** the https origin of the user's Kontur Talk space; the personal key is sent nowhere else */
  talkOrigin: string | null;
  /** the keychain item of the personal key; tests and the demo name one that does not exist */
  talkService: string;
  /** the https origin of the user's Rocket.Chat server; the personal token is sent nowhere else */
  chatOrigin: string | null;
  /** the user's own id in the chat, sent with the token */
  chatUser: string | null;
  /** the keychain item of the personal token; tests and the demo name one that does not exist */
  chatService: string;
  bot: BotSettings;
  /** the personal branch template and separator over the profile's */
  branch: PersonalBranch;
  /** model and effort for each agent's launches; missing — the agent's own */
  models: Partial<Record<Agent, AgentModel>>;
}

function integrationSettingsIn(file: Record<string, string>): IntegrationSettings {
  const get = (name: SettingName): string | undefined => settingIn(file, name);
  const editor = EDITORS.find(name => name === get('WORKLOG_EDITOR'));
  return {
    jiraOn: get('WORKLOG_JIRA') !== 'off',
    transcribe: { whisperBin: get('WORKLOG_WHISPER_BIN'), model: get('WORKLOG_WHISPER_MODEL'), lang: get('WORKLOG_WHISPER_LANG') || 'auto', ffmpegBin: get('WORKLOG_FFMPEG_BIN') || 'ffmpeg', tmpDir: tmpdir() },
    agents: resolveAgents({ agent: get('WORKLOG_AGENT'), claudeBin: get('WORKLOG_CLAUDE_BIN'), codexBin: get('WORKLOG_CODEX_BIN') }),
    // setting() has already refused a value outside the list; the other system's terminal reads as unset
    terminal: terminalFor(PLATFORM, get('WORKLOG_TERMINAL'), WT_BIN !== null),
    // none unless an editor is named: file links of notes then do not open
    editor: editor === undefined ? null : { name: editor, bin: get('WORKLOG_EDITOR_BIN') || EDITOR_BINS[PLATFORM][editor] },
    talkOrigin: talkOrigin(get('WORKLOG_TALK_URL') ?? ''),
    talkService: get('WORKLOG_TALK_KEYCHAIN') || TALK_TOKEN_SERVICE,
    chatOrigin: chatOrigin(get('WORKLOG_CHAT_URL') ?? ''),
    chatUser: get('WORKLOG_CHAT_USER')?.trim() || null,
    branch: { template: get('WORKLOG_BRANCH_TEMPLATE'), separator: get('WORKLOG_BRANCH_SEPARATOR') },
    models: Object.fromEntries(
      AGENTS.map(agent => {
        const model = get(AGENT_MODEL_SETTINGS[agent].model);
        const effort = get(AGENT_MODEL_SETTINGS[agent].effort);
        return [agent, { ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) }];
      }),
    ),
    chatService: get('WORKLOG_CHAT_KEYCHAIN') || CHAT_TOKEN_SERVICE,
    bot: botSettingsIn(get),
  };
}

/** the env file as it is now: an agent may have connected something since the start */
export function integrationSettings(): IntegrationSettings {
  return integrationSettingsIn(readEnvFile(ENV_FILE));
}

const START = integrationSettingsIn(FILE_SETTINGS);
export const EDITOR: EditorCommand | null = START.editor;
export const TERMINAL: Terminal = START.terminal;
export const TALK_ORIGIN: string | null = START.talkOrigin;
export const TALK_SERVICE: string = START.talkService;
export const CHAT_ORIGIN: string | null = START.chatOrigin;
export const CHAT_USER: string | null = START.chatUser;
export const CHAT_SERVICE: string = START.chatService;
export const WARP_TAB_DIR = path.resolve(setting('WORKLOG_WARP_TAB_DIR') || path.join(homedir(), '.warp', 'tab_configs'));
export const OPEN_BIN = setting('WORKLOG_OPEN_BIN') || openTarget(PLATFORM, process.env).bin;
export const OSASCRIPT_BIN = setting('WORKLOG_OSASCRIPT_BIN') || '/usr/bin/osascript';
export const AGENT_SETUP: AgentSetup = START.agents;
export const PERSONAL_BRANCH: PersonalBranch = START.branch;
export const AGENT_MODELS: Partial<Record<Agent, AgentModel>> = START.models;

export const PROFILE_PATH = path.resolve(setting('WORKLOG_PROFILE') || path.join(CONFIG_DIR, 'profile.json'));
/** where the profile was fetched from: a GitLab file link or a full path */
export const PROFILE_SOURCE = setting('WORKLOG_PROFILE_SOURCE');
export const GITLAB_USER = setting('WORKLOG_GITLAB_USER');
export const JIRA_FILES: JiraFiles = {
  p12Path: path.resolve(setting('WORKLOG_JIRA_P12') || path.join(CONFIG_DIR, 'jira.p12')),
  caPath: path.resolve(setting('WORKLOG_JIRA_CA') || path.join(CONFIG_DIR, 'jira-ca.crt')),
  keychainService: setting('WORKLOG_JIRA_KEYCHAIN') || 'worklog-jira-p12',
  tokenService: setting('WORKLOG_JIRA_TOKEN_KEYCHAIN') || 'worklog-jira-token',
};
export const JIRA_POLL_MS = intSetting('WORKLOG_JIRA_POLL_MS', 300_000);
export const CHAT_POLL_MS = intSetting('WORKLOG_CHAT_POLL_MS', 300_000);
export const JIRA_ON = START.jiraOn;
/** the releases of the public repository, where the installed program looks for a newer version */
export const RELEASES_URL = setting('WORKLOG_RELEASES_URL') ?? 'https://github.com/levonka/worklog/releases';
/** the shell around the program, told by the shell itself; null when it does not say */
export const SHELL_VERSION = setting('WORKLOG_SHELL_VERSION') ?? null;
/** the version of the code the server runs, stamped into package.json by a release; null in a clone */
export const CONTENT_VERSION = contentVersionIn(ROOT_DIR);
export const UPDATE_CHECK_ON = setting('WORKLOG_UPDATE_CHECK') !== 'off';
export const TRANSCRIBE: TranscribeConfig = START.transcribe;
/** the last update by the button: written by server/update-main.ts, read by the server after its restart */
export const UPDATE_RUN_FILE = path.join(LOGS_DIR, 'update.json');

/** a number setting; setting() has already refused anything but digits within the limit */
function intSetting(name: SettingName, fallback: number): number {
  const raw = setting(name);
  return raw === undefined ? fallback : Number(raw);
}

function contentVersionIn(root: string): string | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    const version = typeof raw === 'object' && raw !== null && 'version' in raw ? raw.version : null;
    return typeof version === 'string' && VERSION_PATTERN.test(version) ? version : null;
  } catch {
    return null;
  }
}
