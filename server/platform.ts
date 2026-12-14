import path from 'node:path';

export const PLATFORMS = ['mac', 'win'] as const;
export type Platform = (typeof PLATFORMS)[number];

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

/** the secret store refused to save; never quotes the value */
export function secretRefused(platform: Platform, service: string): string {
  return platform === 'win' ? `Диспетчер учётных данных Windows не принял значение (${service})` : `Связка ключей не приняла значение (${service})`;
}

/** Chrome's profiles folder */
export function chromeDir(platform: Platform, env: { LOCALAPPDATA?: string }, home: string): string {
  if (platform === 'win') return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), 'Google', 'Chrome', 'User Data');
  return path.posix.join(home, 'Library', 'Application Support', 'Google', 'Chrome');
}

/** hands a link, a file or a `rocketchat://` link to the system; explorer.exe ends with 1 even when it opened */
export function openTarget(platform: Platform): { bin: string; args(target: string): string[]; trustsExitCode: boolean } {
  if (platform === 'win') return { bin: 'explorer.exe', args: target => [target], trustsExitCode: false };
  return { bin: '/usr/bin/open', args: target => [target], trustsExitCode: true };
}
