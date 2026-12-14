import { existsSync } from 'node:fs';
import path from 'node:path';
import type { InstallMode } from '../shared/model.ts';
import { INSTALL_MODES } from '../shared/model.ts';
import type { LinksBrowser } from './env-file.ts';
import { LINKS_BROWSERS } from './env-file.ts';

/** a folder with .git is a clone; without it the server runs as an installed program; the setting overrides both */
export function installModeOf(rootDir: string, override?: string): InstallMode {
  const forced = INSTALL_MODES.find(mode => mode === override);
  if (forced !== undefined) return forced;
  return existsSync(path.join(rootDir, '.git')) ? 'clone' : 'program';
}

/** where the window opens links: the setting, otherwise Chrome in a clone and the default browser in the program */
export function linksBrowserOf(mode: InstallMode, override?: string): LinksBrowser {
  return LINKS_BROWSERS.find(browser => browser === override) ?? (mode === 'program' ? 'system' : 'chrome');
}

/** where the installed program keeps its versions, data, snapshots and logs */
export function programHome(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string {
  if (env.WORKLOG_HOME) return env.WORKLOG_HOME;
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Application Support', 'Worklog');
  if (platform === 'win32') return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), 'Worklog');
  return path.posix.join(home, '.local', 'share', 'worklog');
}

export function programPaths(home: string): { app: string; current: string; data: string; snapshots: string; logs: string; downloads: string } {
  const app = path.join(home, 'app');
  return {
    app,
    current: path.join(app, 'current'),
    data: path.join(home, 'data'),
    snapshots: path.join(home, 'snapshots'),
    logs: path.join(home, 'logs'),
    downloads: path.join(home, 'downloads'),
  };
}
