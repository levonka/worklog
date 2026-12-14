import path from 'node:path';
import type { Platform } from '../shared/model.ts';
import { PLATFORMS } from '../shared/model.ts';

export type { Platform };

/** where the secrets are kept, for texts like «нет токена в …» */
export const SECRET_STORE_LABEL: Record<Platform, string> = { mac: 'связке ключей', win: 'Диспетчере учётных данных Windows' };

export function platformOf(nodePlatform: NodeJS.Platform): Platform {
  return nodePlatform === 'win32' ? 'win' : 'mac';
}

/** WORKLOG_PLATFORM (tests and the demo), otherwise the system's; a value outside the list throws */
export function platformFrom(value: string | undefined, nodePlatform: NodeJS.Platform): Platform {
  if (value === undefined || value === '') return platformOf(nodePlatform);
  const platform = PLATFORMS.find(name => name === value);
  if (platform === undefined) throw new Error(`Некорректное значение WORKLOG_PLATFORM: ${value} (${PLATFORMS.join(', ')})`);
  return platform;
}

function winPathKey(file: string): string {
  const normal = path.win32.normalize(file.replaceAll('/', '\\').replace(/^\\\\\?\\/, ''));
  return (normal.length > 3 ? normal.replace(/\\+$/, '') : normal).toLowerCase();
}

/** one folder or file: on Windows whatever the case, the slashes, a trailing separator or the \\?\ prefix */
export function samePath(platform: Platform, a: string, b: string): boolean {
  return platform === 'win' ? winPathKey(a) === winPathKey(b) : path.posix.resolve(a) === path.posix.resolve(b);
}

/** the secret store refused to save; never quotes the value */
export function secretRefused(platform: Platform, service: string): string {
  return platform === 'win' ? `Диспетчер учётных данных Windows не принял значение (${service})` : `Связка ключей не приняла значение (${service})`;
}

/** Chrome's profiles folder */
export function chromeDir(platform: Platform, env: { LOCALAPPDATA?: string }, home: string): string {
  if (platform === 'win') return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), 'Google', 'Chrome', 'User Data');
  return path.posix.join(home, 'Library', 'Application Support', 'Google', 'Chrome');
}

/** where Chrome's program can lie: chrome.exe in the machine-wide folders and in the user's */
export function chromeApps(platform: Platform, env: { ProgramFiles?: string; 'ProgramFiles(x86)'?: string; LOCALAPPDATA?: string }, home: string): string[] {
  if (platform !== 'win') return ['/Applications/Google Chrome.app', path.posix.join(home, 'Applications', 'Google Chrome.app')];
  const folders = [env.ProgramFiles || 'C:\\Program Files', env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local')];
  return folders.map(folder => path.win32.join(folder, 'Google', 'Chrome', 'Application', 'chrome.exe'));
}

export interface WinSystemEnv {
  ComSpec?: string;
  SystemRoot?: string;
}

const WIN_SYSTEM_PATHS = { taskkill: ['System32', 'taskkill.exe'], netstat: ['System32', 'netstat.exe'], tasklist: ['System32', 'tasklist.exe'], explorer: ['explorer.exe'], powershell: ['System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'] } as const;

/** Windows' own programs by full path: a bare name is looked up in the child's folder before PATH */
export function winSystemBin(env: WinSystemEnv, name: 'cmd' | keyof typeof WIN_SYSTEM_PATHS): string {
  const root = env.SystemRoot || 'C:\\Windows';
  if (name === 'cmd') return env.ComSpec || path.win32.join(root, 'System32', 'cmd.exe');
  return path.win32.join(root, ...WIN_SYSTEM_PATHS[name]);
}

/** hands a link, a file or a `rocketchat://` link to the system; explorer.exe ends with 1 even when it opened */
export function openTarget(platform: Platform, env: WinSystemEnv): { bin: string; args(target: string): string[]; trustsExitCode: boolean } {
  if (platform === 'win') return { bin: winSystemBin(env, 'explorer'), args: target => [target], trustsExitCode: false };
  return { bin: '/usr/bin/open', args: target => [target], trustsExitCode: true };
}
