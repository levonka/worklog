import { readFileSync } from 'node:fs';
import { chmod, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Agent, BotSettings } from '../shared/model.ts';
import { agentModelProblem, AGENTS, BOT_DEFAULTS, EDITORS, INSTALL_MODES, isBranchSeparator, isBranchTemplate, isReleaseUrl, TERMINALS } from '../shared/model.ts';
import { errorMessage, isErrorCode, writeTextAtomic } from './fs-utils.ts';
import { oneOf } from './guards.ts';

/** every setting the env file may hold */
export const SETTINGS = [
  'WORKLOG_NODE',
  'WORKLOG_CODE_ROOT',
  'WORKLOG_AGENT',
  'WORKLOG_CLAUDE_BIN',
  'WORKLOG_CODEX_BIN',
  'WORKLOG_TERMINAL',
  'WORKLOG_EDITOR',
  'WORKLOG_EDITOR_BIN',
  'WORKLOG_GITLAB_USER',
  'WORKLOG_PROFILE',
  'WORKLOG_PROFILE_SOURCE',
  'WORKLOG_DATA_DIR',
  'WORKLOG_PORT',
  'WORKLOG_IDLE_MS',
  'WORKLOG_CLOSE_MS',
  'WORKLOG_CHROME_DIR',
  'WORKLOG_WARP_TAB_DIR',
  'WORKLOG_OPEN_BIN',
  'WORKLOG_OSASCRIPT_BIN',
  'WORKLOG_JIRA',
  'WORKLOG_JIRA_P12',
  'WORKLOG_JIRA_CA',
  'WORKLOG_JIRA_KEYCHAIN',
  'WORKLOG_JIRA_TOKEN_KEYCHAIN',
  'WORKLOG_JIRA_POLL_MS',
  'WORKLOG_CHAT_POLL_MS',
  'WORKLOG_UPDATE_CHECK',
  'WORKLOG_INSTALL_MODE',
  'WORKLOG_HOME',
  'WORKLOG_SHELL_VERSION',
  'WORKLOG_LINKS_BROWSER',
  'WORKLOG_RELEASES_URL',
  'WORKLOG_RELEASE_PUBLIC_KEY',
  'WORKLOG_SECRETS_BIN',
  'WORKLOG_WHISPER_BIN',
  'WORKLOG_WHISPER_MODEL',
  'WORKLOG_WHISPER_LANG',
  'WORKLOG_FFMPEG_BIN',
  'WORKLOG_TALK_URL',
  'WORKLOG_TALK_KEYCHAIN',
  'WORKLOG_CHAT_URL',
  'WORKLOG_CHAT_USER',
  'WORKLOG_CHAT_KEYCHAIN',
  'WORKLOG_BOT',
  'WORKLOG_BOT_PEOPLE',
  'WORKLOG_BOT_TRIGGER',
  'WORKLOG_BOT_MODEL',
  'WORKLOG_BOT_LIMIT',
  'WORKLOG_BOT_PREFIX',
  'WORKLOG_BRANCH_TEMPLATE',
  'WORKLOG_BRANCH_SEPARATOR',
  'WORKLOG_CLAUDE_MODEL',
  'WORKLOG_CLAUDE_EFFORT',
  'WORKLOG_CODEX_MODEL',
  'WORKLOG_CODEX_EFFORT',
  'WORKLOG_BOT_EFFORT',
] as const;
export type SettingName = (typeof SETTINGS)[number];

export const isSettingName = oneOf(SETTINGS);

/** WORKLOG_EDITOR=none: no editor, note file links do not open */
export const NO_EDITOR = 'none';
/** WORKLOG_JIRA=off: Jira is put off, nothing polls it */
export const JIRA_SWITCH = ['on', 'off'] as const;
/** WORKLOG_UPDATE_CHECK=off: no look at GitHub for a newer Worklog (tests, the demo) */
export const UPDATE_CHECK_SWITCH = ['on', 'off'] as const;
/** WORKLOG_BOT=on: the chat bot answers, and comes back after a restart */
export const BOT_SWITCH = ['on', 'off'] as const;
/** WORKLOG_LINKS_BROWSER: where the window opens links — the default browser or Chrome */
export const LINKS_BROWSERS = ['system', 'chrome'] as const;
export type LinksBrowser = (typeof LINKS_BROWSERS)[number];
const BOT_LIMIT_MAX = 1000;
const CHOICES: Partial<Record<SettingName, readonly string[]>> = {
  WORKLOG_TERMINAL: TERMINALS,
  WORKLOG_EDITOR: [...EDITORS, NO_EDITOR],
  WORKLOG_AGENT: AGENTS,
  WORKLOG_JIRA: JIRA_SWITCH,
  WORKLOG_UPDATE_CHECK: UPDATE_CHECK_SWITCH,
  WORKLOG_INSTALL_MODE: INSTALL_MODES,
  WORKLOG_BOT: BOT_SWITCH,
  WORKLOG_LINKS_BROWSER: LINKS_BROWSERS,
};
const NUMBERS: Partial<Record<SettingName, number>> = {
  WORKLOG_PORT: 65535,
  WORKLOG_IDLE_MS: Number.MAX_SAFE_INTEGER,
  WORKLOG_CLOSE_MS: Number.MAX_SAFE_INTEGER,
  WORKLOG_JIRA_POLL_MS: Number.MAX_SAFE_INTEGER,
  WORKLOG_BOT_LIMIT: BOT_LIMIT_MAX,
};

/** where each agent's model and effort for its launches are kept */
export const AGENT_MODEL_SETTINGS = {
  claude: { model: 'WORKLOG_CLAUDE_MODEL', effort: 'WORKLOG_CLAUDE_EFFORT' },
  codex: { model: 'WORKLOG_CODEX_MODEL', effort: 'WORKLOG_CODEX_EFFORT' },
} as const satisfies Record<Agent, { model: SettingName; effort: SettingName }>;

function agentModelSettingProblem(name: SettingName, value: string): string | null | undefined {
  for (const agent of AGENTS) {
    if (name === AGENT_MODEL_SETTINGS[agent].model) return agentModelProblem(agent, { model: value });
    if (name === AGENT_MODEL_SETTINGS[agent].effort) return agentModelProblem(agent, { effort: value });
  }
  // the bot is Claude Code
  if (name === 'WORKLOG_BOT_EFFORT') return agentModelProblem('claude', { effort: value });
  return undefined;
}

/** why the value does not fit the setting, or null; both reading the settings and `config set` ask here */
export function settingProblem(name: SettingName, value: string): string | null {
  const choices = CHOICES[name];
  if (choices !== undefined) return choices.includes(value) ? null : choices.join(', ');
  const max = NUMBERS[name];
  if (max !== undefined) return /^\d+$/.test(value) && Number(value) <= max ? null : max === Number.MAX_SAFE_INTEGER ? 'нужно целое число' : `нужно целое число до ${max}`;
  if (name === 'WORKLOG_CODE_ROOT' && !path.isAbsolute(value)) return 'нужен полный путь';
  if (name === 'WORKLOG_RELEASES_URL' && !isReleaseUrl(value)) return 'нужен адрес https:// (или http://127.0.0.1)';
  if (name === 'WORKLOG_BRANCH_TEMPLATE' && !isBranchTemplate(value)) return 'шаблон кончается на {keys}, до него — префикс ветки';
  if (name === 'WORKLOG_BRANCH_SEPARATOR' && !isBranchSeparator(value)) return '1–3 символа: буквы, цифры, . _ -';
  return agentModelSettingProblem(name, value) ?? null;
}

/** the environment first, then the env file; empty is unset; a value that does not fit throws */
export function settingIn(file: Record<string, string>, name: SettingName): string | undefined {
  const raw = process.env[name] || file[name] || undefined;
  const problem = raw === undefined ? null : settingProblem(name, raw);
  if (problem !== null) throw new Error(`Некорректное значение ${name}: ${raw} (${problem})`);
  return raw;
}

export function envFilePath(): string {
  return path.resolve(process.env.WORKLOG_ENV_FILE || path.join(homedir(), '.config', 'worklog', 'env'));
}

const LINE = /^(WORKLOG_[A-Z0-9_]+)=(.*)$/;
// a line meant as a setting that the format would otherwise drop without a word
const MEANT_AS_SETTING = /^\s*(export\s|WORKLOG_)/;
const QUOTED = /^(['"])(.*)\1$/;

function value(raw: string): string {
  const unquoted = QUOTED.exec(raw)?.[2] ?? raw;
  return unquoted.startsWith('~/') ? path.join(homedir(), unquoted.slice(2)) : unquoted;
}

/** `WORKLOG_NAME=value` lines; the value is everything after the first =, without one pair of quotes, ~/ is the home folder; the last line of a name wins */
export function parseEnvFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  text.split('\n').forEach((raw, index) => {
    const line = raw.replace(/\r$/, '');
    const match = LINE.exec(line);
    if (match !== null) values[match[1]] = value(match[2]);
    else if (MEANT_AS_SETTING.test(line)) throw new Error(`Не понял строку ${index + 1} файла настроек: ${line} (нужно WORKLOG_ИМЯ=значение)`);
  });
  return values;
}

export function readEnvFile(file: string): Record<string, string> {
  try {
    return parseEnvFile(readFileSync(file, 'utf8'));
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) return {};
    throw new Error(`${file}: ${errorMessage(error)}`);
  }
}

/** the text with one line for the setting: the first one replaced, its repeats dropped; empty removes it */
export function withEnvValue(text: string, name: SettingName, value: string): string {
  if (/[\r\n]/.test(value)) throw new Error(`Значение ${name} не может содержать перенос строки`);
  // a value the reader would unquote goes into the other pair of quotes
  const written = QUOTED.test(value) ? (value.startsWith('"') ? `'${value}'` : `"${value}"`) : value;
  const lines = text === '' ? [] : text.replace(/\n$/, '').split('\n');
  const result: string[] = [];
  let found = false;
  for (const line of lines) {
    if (!line.startsWith(`${name}=`)) result.push(line);
    else if (!found) {
      found = true;
      if (value !== '') result.push(`${name}=${written}`);
    }
  }
  if (!found && value !== '') result.push(`${name}=${written}`);
  return result.length === 0 ? '' : `${result.join('\n')}\n`;
}

export async function setEnvValue(file: string, name: SettingName, value: string): Promise<void> {
  let text = '';
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (!isErrorCode(error, 'ENOENT')) throw error;
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  }
  await writeTextAtomic(file, withEnvValue(text, name, value));
  await chmod(file, 0o600);
}

/** the bot's settings; without anyone to answer it stays off */
export function botSettingsIn(get: (name: SettingName) => string | undefined): BotSettings {
  const people = (get('WORKLOG_BOT_PEOPLE') ?? '')
    .split(',')
    .map(login => login.trim())
    .filter(login => login !== '');
  const limit = get('WORKLOG_BOT_LIMIT');
  return {
    on: get('WORKLOG_BOT') === 'on' && people.length > 0,
    people,
    trigger: get('WORKLOG_BOT_TRIGGER')?.trim() || BOT_DEFAULTS.trigger,
    model: get('WORKLOG_BOT_MODEL')?.trim() || BOT_DEFAULTS.model,
    effort: get('WORKLOG_BOT_EFFORT') || null,
    limit: limit === undefined ? BOT_DEFAULTS.limit : Number(limit),
    prefix: get('WORKLOG_BOT_PREFIX')?.trim() || BOT_DEFAULTS.prefix,
  };
}
