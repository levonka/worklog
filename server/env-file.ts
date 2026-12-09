import { readFileSync } from 'node:fs';
import { chmod, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { AGENTS, EDITORS, SUMMARY_STALE_MS, TERMINALS } from '../shared/model.ts';
import { errorMessage, isErrorCode, writeTextAtomic } from './fs-utils.ts';
import { oneOf } from './guards.ts';

/** every setting the env file may hold */
export const SETTINGS = [
  'WORKLOG_NODE',
  'WORKLOG_CODE_ROOT',
  'WORKLOG_AGENT',
  'WORKLOG_CLAUDE_BIN',
  'WORKLOG_CODEX_BIN',
  'WORKLOG_CODEX_SESSIONS_DIR',
  'WORKLOG_TERMINAL',
  'WORKLOG_EDITOR',
  'WORKLOG_EDITOR_BIN',
  'WORKLOG_GITLAB_USER',
  'WORKLOG_PROFILE',
  'WORKLOG_PROFILE_SOURCE',
  'WORKLOG_DATA_DIR',
  'WORKLOG_PORT',
  'WORKLOG_IDLE_MS',
  'WORKLOG_CHROME_DIR',
  'WORKLOG_CLAUDE_PROJECTS_DIR',
  'WORKLOG_WARP_TAB_DIR',
  'WORKLOG_OPEN_BIN',
  'WORKLOG_OSASCRIPT_BIN',
  'WORKLOG_SUMMARY_MODEL',
  'WORKLOG_SUMMARY_TIMEOUT_MS',
  'WORKLOG_JIRA',
  'WORKLOG_JIRA_P12',
  'WORKLOG_JIRA_CA',
  'WORKLOG_JIRA_KEYCHAIN',
  'WORKLOG_JIRA_TOKEN_KEYCHAIN',
  'WORKLOG_JIRA_POLL_MS',
  'WORKLOG_CHAT_POLL_MS',
  'WORKLOG_UPDATE_CHECK',
  'WORKLOG_WHISPER_BIN',
  'WORKLOG_WHISPER_MODEL',
  'WORKLOG_WHISPER_LANG',
  'WORKLOG_FFMPEG_BIN',
  'WORKLOG_TALK_URL',
  'WORKLOG_TALK_KEYCHAIN',
  'WORKLOG_CHAT_URL',
  'WORKLOG_CHAT_USER',
  'WORKLOG_CHAT_KEYCHAIN',
] as const;
export type SettingName = (typeof SETTINGS)[number];

export const isSettingName = oneOf(SETTINGS);

// a longer summary run would look stale to the screen and a second one could start beside it
export const MAX_SUMMARY_TIMEOUT_MS = SUMMARY_STALE_MS - 60_000;
/** WORKLOG_EDITOR=none: no editor, note file links do not open */
export const NO_EDITOR = 'none';
/** WORKLOG_JIRA=off: Jira is put off, nothing polls it */
export const JIRA_SWITCH = ['on', 'off'] as const;
/** WORKLOG_UPDATE_CHECK=off: no look at GitHub for a newer Worklog (tests, the demo) */
export const UPDATE_CHECK_SWITCH = ['on', 'off'] as const;
const CHOICES: Partial<Record<SettingName, readonly string[]>> = {
  WORKLOG_TERMINAL: TERMINALS,
  WORKLOG_EDITOR: [...EDITORS, NO_EDITOR],
  WORKLOG_AGENT: AGENTS,
  WORKLOG_JIRA: JIRA_SWITCH,
  WORKLOG_UPDATE_CHECK: UPDATE_CHECK_SWITCH,
};
const NUMBERS: Partial<Record<SettingName, number>> = {
  WORKLOG_PORT: 65535,
  WORKLOG_IDLE_MS: Number.MAX_SAFE_INTEGER,
  WORKLOG_SUMMARY_TIMEOUT_MS: MAX_SUMMARY_TIMEOUT_MS,
  WORKLOG_JIRA_POLL_MS: Number.MAX_SAFE_INTEGER,
};

/** why the value does not fit the setting, or null; both reading the settings and `config set` ask here */
export function settingProblem(name: SettingName, value: string): string | null {
  const choices = CHOICES[name];
  if (choices !== undefined) return choices.includes(value) ? null : choices.join(', ');
  const max = NUMBERS[name];
  if (max !== undefined) return /^\d+$/.test(value) && Number(value) <= max ? null : max === Number.MAX_SAFE_INTEGER ? 'нужно целое число' : `нужно целое число до ${max}`;
  if (name === 'WORKLOG_CODE_ROOT' && !path.isAbsolute(value)) return 'нужен полный путь';
  return null;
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
