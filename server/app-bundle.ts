import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, readdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { AppBundleState } from '../shared/model.ts';
import { HttpError } from './http.ts';
import type { Route } from './http.ts';

const OK = 200;
const NO_CONTENT = 204;
const CONFLICT = 409;
const FAILED = 500;
const UNAVAILABLE = 503;
const BUILD_TIMEOUT_MS = 2 * 60_000;

export const APP_BUNDLE_ID = 'local.worklog.app';

/** where scripts/build-launcher.sh puts the app */
export function appBundlePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.WORKLOG_APP_DIR || path.join(homedir(), 'Applications'), 'Worklog.app');
}

export interface AppBundleOptions {
  state(): Promise<AppBundleState>;
  /** scripts/build-launcher.sh; its stderr is the error */
  build(): Promise<void>;
  open(): Promise<void>;
  /** set where the app cannot be opened or built (the program itself): every open is refused with this text */
  refusal?: string;
}

export interface AppBundleProbes {
  readPlist(app: string, key: string): Promise<string | null>;
  exists(file: string): Promise<boolean>;
  hasSwiftc(): Promise<boolean>;
}

/** the hash build-launcher.sh writes into Info.plist: the clone path, then each file of launcher/ by name, C order */
export async function launcherSourceHash(rootDir: string): Promise<string> {
  const dir = path.join(rootDir, 'launcher');
  const names = (await readdir(dir, { withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => entry.name)
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const hash = createHash('sha256').update(`${rootDir}\n`);
  for (const name of names) hash.update(`${name}\n`).update(await readFile(path.join(dir, name)));
  return hash.digest('hex');
}

/** ours: Worklog.app built from this clone; other: another clone's or a foreign app in its place */
export async function appBundleState(app: string, rootDir: string, probes: AppBundleProbes): Promise<AppBundleState> {
  const id = await probes.readPlist(app, 'CFBundleIdentifier');
  if (id !== null) return id === APP_BUNDLE_ID && (await probes.readPlist(app, 'WorklogRoot')) === rootDir ? 'ours' : 'other';
  if (await probes.exists(app)) return 'other';
  return (await probes.hasSwiftc()) ? 'missing' : 'no-swiftc';
}

function runCommand(bin: string, args: string[], timeout = BUILD_TIMEOUT_MS): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    execFile(bin, args, { timeout, windowsHide: true }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
      resolve({ code, stdout, stderr: stderr || (error?.message ?? '') });
    });
  });
}

export const systemProbes: AppBundleProbes = {
  readPlist: async (app, key) => {
    const result = await runCommand('plutil', ['-extract', key, 'raw', '-o', '-', path.join(app, 'Contents', 'Info.plist')]);
    return result.code === 0 ? result.stdout.trimEnd() : null;
  },
  exists: file =>
    access(file).then(
      () => true,
      () => false,
    ),
  hasSwiftc: async () => (await runCommand('swiftc', ['--version'])).code === 0,
};

/** the real Worklog.app in ~/Applications next to this clone's scripts */
export function systemAppBundle(rootDir: string, app: string, open: (file: string) => Promise<void>, probes: AppBundleProbes = systemProbes): AppBundleOptions {
  return {
    // build-launcher.sh writes the clone path with symlinks resolved
    state: async () => appBundleState(app, await realpath(rootDir), probes),
    build: async () => {
      const result = await runCommand('zsh', [path.join(rootDir, 'scripts', 'build-launcher.sh')]);
      if (result.code !== 0) throw new Error(result.stderr.trim() || `build-launcher.sh завершился с кодом ${result.code}`);
    },
    open: () => open(app),
  };
}

/** the program is itself the app: no strip (other hides it), never a build, never another app opened */
export function programAppBundle(): AppBundleOptions {
  const refusal = 'Это и есть программа Worklog';
  return {
    state: async () => 'other',
    build: () => Promise.reject(new Error(refusal)),
    open: () => Promise.reject(new Error(refusal)),
    refusal,
  };
}

/** the window in Chrome moves to the app: opens it, building it first when there is none */
export function createAppBundleRoutes(options: AppBundleOptions | undefined): Route[] {
  let running: Promise<void> | null = null;
  const openApp = async (bundle: AppBundleOptions): Promise<void> => {
    if (bundle.refusal !== undefined) throw new HttpError(CONFLICT, bundle.refusal);
    const state = await bundle.state();
    if (state === 'other') throw new HttpError(CONFLICT, 'Worklog.app собрано из другой папки');
    if (state === 'no-swiftc') throw new HttpError(CONFLICT, 'Нет swiftc: xcode-select --install');
    if (state === 'missing') {
      try {
        await bundle.build();
      } catch (error) {
        throw new HttpError(FAILED, error instanceof Error ? error.message : String(error));
      }
    }
    await bundle.open();
  };
  return [
    {
      method: 'GET',
      pattern: /^\/api\/app$/,
      handler: async () => {
        if (options === undefined) throw new HttpError(UNAVAILABLE, 'Приложение Worklog не настроено');
        return { status: OK, body: { state: await options.state() } };
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/app\/open$/,
      handler: async () => {
        if (options === undefined) throw new HttpError(UNAVAILABLE, 'Приложение Worklog не настроено');
        // a second click while it builds waits for the same build
        running ??= openApp(options).finally(() => {
          running = null;
        });
        await running;
        return { status: NO_CONTENT };
      },
    },
  ];
}
