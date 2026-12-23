import { spawn } from 'node:child_process';
import { chmod, cp, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { compareVersions, parseUpdateRun, UPDATE_HEALTH_MS, VERSION_PATTERN } from '../shared/model.ts';
import type { ProgramPaths } from './content-dir.ts';
import { missingFiles, NEXT_SUFFIX, readCurrent, versionDir, writeCurrent } from './content-dir.ts';
import type { LinksBrowser } from './env-file.ts';
import { LINKS_BROWSERS } from './env-file.ts';
import { errorMessage, lockOwner, processAlive, renameWithRetry, withLockDir } from './fs-utils.ts';
import { isRecord } from './guards.ts';
import { linksBrowserOf, programPaths } from './install-mode.ts';
import { SHELL_APP_ENV } from './shell-system.ts';

/** what the shell gets on its stdout: the window address and where links open */
export interface LaunchResult {
  url: string;
  links: LinksBrowser;
}

/** a server process the launcher started */
export interface StartedServer {
  /** it ended: a crash, not a slow start */
  exited(): boolean;
}

/** everything the launch does outside the program folder, so tests can stand in for the server */
export interface LaunchDeps {
  home: string;
  /** the content inside the shell, maybe on a read-only path */
  bundled: string;
  shellVersion: string;
  port: number;
  nodePath: string;
  /** the launcher's environment with its settings resolved */
  env: NodeJS.ProcessEnv;
  /** null when nothing on the port answers as Worklog */
  /** clients: the windows open on it, when the server tells */
  health(port: number): Promise<{ version: string | null; pid: number; clients?: number } | null>;
  portBusy(port: number): Promise<boolean>;
  start(versionRoot: string): Promise<StartedServer>;
  stop(pid: number): Promise<void>;
  afterDeploy(version: string): Promise<void>;
  now(): Date;
  log(message: string): void;
}

export const LAUNCH_LOCK_NAME = 'launch.lock';
/** --shell-bin as the bundled launcher hands it to the launcher of the current version */
export const SHELL_BIN_ENV = 'WORKLOG_SHELL_BIN';
const LOCK_STALE_MS = 2 * 60_000;
const LOCK_WAIT_MS = 30_000;
const START_WAIT_MS = 30_000;
const UPDATE_WAIT_MS = UPDATE_HEALTH_MS * 2;
/** the worst of stopServer: SIGTERM, then SIGKILL, ten seconds each */
const STOP_WAIT_MS = 20_000;
/** above the worst case of a whole launch: the lock, an update, the stop of an old server and two starts */
/** a clone's server whose last window closed stops by itself after WORKLOG_CLOSE_MS (15 s) */
const CLONE_EXIT_WAIT_MS = 30_000;
export const HANDOFF_TIMEOUT_MS = LOCK_WAIT_MS + UPDATE_WAIT_MS + STOP_WAIT_MS + CLONE_EXIT_WAIT_MS + 2 * START_WAIT_MS + 10_000;
const POLL_MS = 100;
const FAILURE_LIMIT = 200;
const UPDATE_RUN_NAME = 'update.json';
const SERVER_LOG_NAME = 'server.log';
const OWNER_WRITE = 0o200;

/** the environment of the program's server; its tools may be scripts that need node, and the shell starts with a bare PATH */
export function programServerEnv(env: NodeJS.ProcessEnv, opts: { home: string; shellVersion: string; nodePath: string; shellApp?: string | null }): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {
    ...env,
    WORKLOG_INSTALL_MODE: 'program',
    WORKLOG_HOME: opts.home,
    WORKLOG_SHELL_VERSION: opts.shellVersion,
    PATH: `${path.dirname(opts.nodePath)}${path.delimiter}${env.PATH ?? ''}`,
  };
  // where the update finds the program to replace; never what an older launch left
  if (opts.shellApp) result[SHELL_APP_ENV] = opts.shellApp;
  else delete result[SHELL_APP_ENV];
  // the shell's folder is for the launcher only
  delete result[SHELL_BIN_ENV];
  return result;
}

/** one deployment and one server start at a time: a double double-click, the window and the CLI together */
export async function withLaunchLock<T>(home: string, fn: () => Promise<T>): Promise<T> {
  await mkdir(home, { recursive: true });
  return withLockDir(path.join(home, LAUNCH_LOCK_NAME), fn, {
    staleMs: LOCK_STALE_MS,
    timeoutMs: LOCK_WAIT_MS,
    ownerPid: true,
    timeoutMessage: 'Worklog всё ещё запускается — откройте его снова через минуту',
  });
}

async function bundledVersion(bundled: string): Promise<string> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path.join(bundled, 'package.json'), 'utf8'));
  } catch (error) {
    throw new Error(`Не прочитано встроенное содержимое Worklog: ${errorMessage(error)}`);
  }
  const version = typeof raw === 'object' && raw !== null && 'version' in raw ? raw.version : undefined;
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) throw new Error('Во встроенном содержимом Worklog нет версии');
  return version;
}

// a copy of a read-only bundle is read-only too: the update could not remove it later
async function addOwnerWrite(dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  for (const file of [dir, ...entries.filter(entry => !entry.isSymbolicLink()).map(entry => path.join(entry.parentPath, entry.name))]) {
    const { mode } = await stat(file);
    if ((mode & OWNER_WRITE) === 0) await chmod(file, mode | OWNER_WRITE);
  }
}

/** the content of the shell as app/<its version>, and app/current at least that version; the caller holds the launch lock */
export async function deployBundled(paths: ProgramPaths, bundled: string): Promise<string> {
  const version = await bundledVersion(bundled);
  const target = versionDir(paths, version);
  if ((await missingFiles(target)).length > 0) {
    const [missing] = await missingFiles(bundled);
    if (missing !== undefined) throw new Error(`Во встроенном содержимом Worklog нет ${missing}`);
    const next = `${target}${NEXT_SUFFIX}`;
    await rm(next, { recursive: true, force: true });
    await mkdir(paths.app, { recursive: true });
    await cp(bundled, next, { recursive: true });
    await addOwnerWrite(next);
    await rm(target, { recursive: true, force: true });
    await renameWithRetry(next, target);
  }
  const current = await readCurrent(paths);
  if (current === null || compareVersions(current, version) < 0) await writeCurrent(paths, version);
  return version;
}

async function updateRunning(paths: ProgramPaths, now: Date): Promise<boolean> {
  try {
    const raw: unknown = JSON.parse(await readFile(path.join(paths.logs, UPDATE_RUN_NAME), 'utf8'));
    const run = parseUpdateRun(raw, now, processAlive);
    return run?.phase === 'running' && run.downloading !== true;
  } catch {
    return false;
  }
}

// the update stops the server, switches app/current and starts the new one: a second server now would take its port
async function waitForUpdate(deps: LaunchDeps, paths: ProgramPaths): Promise<void> {
  if (!(await updateRunning(paths, deps.now()))) return;
  deps.log('Идёт обновление — жду сервер новой версии');
  const deadline = deps.now().getTime() + UPDATE_WAIT_MS;
  while (deps.now().getTime() < deadline) {
    await sleep(POLL_MS);
    const answer = await deps.health(deps.port);
    if (answer !== null && answer.version === (await readCurrent(paths))) return;
    if (!(await updateRunning(paths, deps.now()))) return;
  }
  deps.log('Обновление не закончилось вовремя — запускаю как обычно');
}

/** waits out a running update, then deploys the bundled content: the update writes app/<v>.next and app/current too. The caller holds the launch lock */
export async function deployAfterUpdate(deps: LaunchDeps): Promise<string> {
  const paths = programPaths(deps.home);
  await waitForUpdate(deps, paths);
  return deployBundled(paths, deps.bundled);
}

type StartOutcome = 'up' | 'crashed' | 'silent';

async function startVersion(deps: LaunchDeps, paths: ProgramPaths, version: string): Promise<StartOutcome> {
  deps.log(`Запускаю версию ${version}`);
  let server: StartedServer;
  try {
    server = await deps.start(versionDir(paths, version));
  } catch (error) {
    deps.log(`Версия ${version} не запустилась: ${errorMessage(error)}`);
    return 'crashed';
  }
  const deadline = deps.now().getTime() + START_WAIT_MS;
  for (;;) {
    if ((await deps.health(deps.port))?.version === version) return 'up';
    if (server.exited()) {
      deps.log(`Сервер версии ${version} завершился при запуске`);
      return 'crashed';
    }
    // a slow start is no reason to stop it or to try another version
    if (deps.now().getTime() >= deadline) {
      deps.log(`Сервер версии ${version} не ответил за ${START_WAIT_MS / 1000} с`);
      return 'silent';
    }
    await sleep(POLL_MS);
  }
}

/** the newest full version in app/ other than the one that failed */
async function fallbackVersion(paths: ProgramPaths, failed: string): Promise<string | null> {
  const versions = (await readdir(paths.app)).filter(name => VERSION_PATTERN.test(name) && name !== failed).sort((a, b) => compareVersions(b, a));
  for (const version of versions) if ((await missingFiles(versionDir(paths, version))).length === 0) return version;
  return null;
}

async function sizeOf(file: string): Promise<number> {
  return stat(file).then(
    info => info.size,
    () => 0,
  );
}

/** what the server printed after `offset`: its error line, else its last line, up to 200 characters (as start_failure of scripts/serve.sh) */
async function startFailure(logFile: string, offset: number): Promise<string> {
  const text = await readFile(logFile).then(
    data => data.subarray(offset).toString('utf8'),
    () => '',
  );
  let error = '';
  let last = '';
  for (const line of text.split('\n')) {
    if (/^[A-Za-z]*Error[^:]*: /.test(line)) error = line;
    if (line.trim() !== '' && !/^Node\.js v/.test(line)) last = line;
  }
  return [...(error || last)].slice(0, FAILURE_LIMIT).join('');
}

/** a clone's server without windows is on its way out: wait for it; what answers on the port then */
async function cloneGone(deps: LaunchDeps, answer: Awaited<ReturnType<LaunchDeps['health']>>): Promise<Awaited<ReturnType<LaunchDeps['health']>>> {
  if (answer === null || answer.version !== null || answer.clients !== 0) return answer;
  deps.log(`На порту сервер клона без окон — жду, пока он завершится (pid ${answer.pid})`);
  const deadline = deps.now().getTime() + CLONE_EXIT_WAIT_MS;
  let last = answer;
  while (deps.now().getTime() < deadline) {
    await sleep(POLL_MS);
    const next = await deps.health(deps.port);
    if (next === null || next.version !== null || next.clients !== 0) return next;
    last = next;
  }
  return last;
}

async function startCurrent(deps: LaunchDeps, paths: ProgramPaths): Promise<void> {
  const current = await readCurrent(paths);
  if (current === null) throw new Error(`Не прочитана текущая версия Worklog: ${paths.current}`);
  const answer = await cloneGone(deps, await deps.health(deps.port));
  if (answer !== null && answer.version === current) {
    deps.log(`Сервер версии ${current} уже работает`);
    return;
  }
  // a server without a version is not of a program: the clone's, it is not ours to stop
  if (answer !== null && answer.version === null) throw new Error(`На порту ${deps.port} работает другой Worklog, не эта программа — закройте его и откройте Worklog снова`);
  if (answer !== null) {
    deps.log(`Работает сервер версии ${answer.version} — останавливаю (pid ${answer.pid})`);
    await deps.stop(answer.pid).catch(error => {
      throw new Error(`Не удалось остановить прежний сервер Worklog: ${errorMessage(error)}`);
    });
  }
  if (await deps.portBusy(deps.port)) throw new Error(`Порт ${deps.port} занят другой программой`);

  const logFile = path.join(paths.logs, SERVER_LOG_NAME);
  const offset = await sizeOf(logFile);
  const outcome = await startVersion(deps, paths, current);
  if (outcome === 'up') return;
  if (outcome === 'silent') throw new Error(`Сервер Worklog запущен, но не ответил за ${START_WAIT_MS / 1000} с — откройте Worklog снова через минуту.\n\nПодробности: ${logFile}`);
  // for this launch only: the new version may have converted the data already, the older code must not stay on it for good
  const fallback = await fallbackVersion(paths, current);
  if (fallback !== null) {
    deps.log(`Версия ${current} падает при запуске — на этот раз запускаю ${fallback}, app/current не меняю`);
    if ((await startVersion(deps, paths, fallback)) === 'up') return;
  }
  const reason = await startFailure(logFile, offset);
  throw new Error(`${reason || 'Сервер Worklog не запустился.'}\n\nПодробности: ${logFile}`);
}

/** waits out an update, deploys the bundled content, then makes sure a server of app/current answers on the port */
export async function launchProgram(deps: LaunchDeps): Promise<LaunchResult> {
  const paths = programPaths(deps.home);
  const links = linksBrowserOf('program', deps.env.WORKLOG_LINKS_BROWSER);
  await withLaunchLock(deps.home, async () => {
    await deployAfterUpdate(deps);
    const current = await readCurrent(paths);
    if (current !== null) await deps.afterDeploy(current).catch(error => deps.log(`После развёртывания: ${errorMessage(error)}`));
    await startCurrent(deps, paths);
  });
  return { url: `http://localhost:${deps.port}`, links };
}

/** one line of JSON with a url and a known browser, nothing else on stdout */
export function parseLaunchResult(stdout: string): LaunchResult | null {
  if (!stdout.endsWith('\n') || stdout.slice(0, -1).includes('\n')) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!isRecord(raw) || typeof raw.url !== 'string' || raw.url === '') return null;
  const links = LINKS_BROWSERS.find(browser => browser === raw.links);
  return links === undefined ? null : { url: raw.url, links };
}

export interface HandOffOutcome {
  /** null when the launcher of that version failed: then the bundled one launches itself */
  result: LaunchResult | null;
  problem: string;
  stderr: string;
}

/** the environment of the launcher of the current version: the shell's folder in a variable, which an older launcher never reads; an unknown option would fail its strict parseArgs */
export function handOffEnv(env: NodeJS.ProcessEnv, shellBin: string | undefined): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...env, [SHELL_BIN_ENV]: shellBin };
  if (shellBin === undefined) delete result[SHELL_BIN_ENV];
  return result;
}

/** runs the launcher of the current version with --from-current; a broken one never keeps the program from starting */
export function handOff(opts: { nodePath: string; launcher: string; args: string[]; env: NodeJS.ProcessEnv; home: string; timeoutMs: number }): Promise<HandOffOutcome> {
  return new Promise(resolve => {
    const child = spawn(opts.nodePath, [opts.launcher, ...opts.args, '--from-current'], { env: opts.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, opts.timeoutMs);
    child.on('error', error => {
      clearTimeout(timer);
      resolve({ result: null, problem: errorMessage(error), stderr });
    });
    child.on('close', async code => {
      clearTimeout(timer);
      if (timedOut) {
        // it held the launch lock when it was killed
        const lockDir = path.join(opts.home, LAUNCH_LOCK_NAME);
        if ((await lockOwner(lockDir)) === child.pid) await rm(lockDir, { recursive: true, force: true }).catch(() => undefined);
        resolve({ result: null, problem: `не ответил за ${Math.round(opts.timeoutMs / 1000)} с`, stderr });
        return;
      }
      if (code !== 0) {
        resolve({ result: null, problem: `код ${code ?? 'без кода'}`, stderr });
        return;
      }
      const result = parseLaunchResult(stdout);
      resolve(result === null ? { result: null, problem: `непонятный ответ: ${stdout.slice(0, FAILURE_LIMIT)}`, stderr } : { result, problem: '', stderr });
    });
  });
}
