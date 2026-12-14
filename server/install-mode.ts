import { existsSync } from 'node:fs';
import path from 'node:path';
import type { InstallMode, Platform } from '../shared/model.ts';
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

type PathApi = typeof path.posix;

export function programPaths(home: string, paths: PathApi = path): { app: string; current: string; data: string; snapshots: string; logs: string; downloads: string } {
  const app = paths.join(home, 'app');
  return {
    app,
    current: paths.join(app, 'current'),
    data: paths.join(home, 'data'),
    snapshots: paths.join(home, 'snapshots'),
    logs: paths.join(home, 'logs'),
    downloads: paths.join(home, 'downloads'),
  };
}

/** WORKLOG_DATA_DIR, otherwise the program folder's data or the clone's own data/ */
export function dataDirOf(mode: InstallMode, rootDir: string, home: string, override: string | undefined, paths: PathApi = path): string {
  return paths.resolve(override || (mode === 'program' ? programPaths(home, paths).data : paths.join(rootDir, 'data')));
}

export interface InstallPlaces {
  mode: InstallMode;
  /** the running content: the clone or the program's app/<version> */
  root: string;
  /** the program folder; null in a clone */
  home: string | null;
  data: string;
  install: string;
}

export interface PlaceSettings {
  installMode?: string;
  home?: string;
  dataDir?: string;
}

/** what `worklog where` reports; Windows paths go through path.win32 */
export function installPlaces(platform: Platform, rootDir: string, settings: PlaceSettings, env: { LOCALAPPDATA?: string }, userHome: string): InstallPlaces {
  const paths = platform === 'win' ? path.win32 : path.posix;
  const mode = installModeOf(rootDir, settings.installMode);
  const home = paths.resolve(programHome(platform === 'win' ? 'win32' : 'darwin', { WORKLOG_HOME: settings.home, LOCALAPPDATA: env.LOCALAPPDATA }, userHome));
  return {
    mode,
    root: rootDir,
    home: mode === 'program' ? home : null,
    data: dataDirOf(mode, rootDir, home, settings.dataDir, paths),
    install: paths.join(rootDir, 'INSTALL.md'),
  };
}
