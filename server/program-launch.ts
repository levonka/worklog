import { chmod, cp, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { compareVersions, parseUpdateRun, UPDATE_HEALTH_MS, VERSION_PATTERN } from '../shared/model.ts';
import type { ProgramPaths } from './content-dir.ts';
import { missingFiles, NEXT_SUFFIX, readCurrent, versionDir, writeCurrent } from './content-dir.ts';
import type { LinksBrowser } from './env-file.ts';
import { LINKS_BROWSERS } from './env-file.ts';
import { errorMessage, isErrorCode, withLockDir } from './fs-utils.ts';
import { programPaths } from './install-mode.ts';

/** what the shell gets on its stdout: the window address and where links open */
export interface LaunchResult {
  url: string;
  links: LinksBrowser;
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
  health(port: number): Promise<{ version: string | null; pid: number } | null>;
  portBusy(port: number): Promise<boolean>;
  start(versionRoot: string): Promise<void>;
  stop(pid: number): Promise<void>;
  afterDeploy(version: string): Promise<void>;
  now(): Date;
  log(message: string): void;
}

const LOCK_NAME = 'launch.lock';
const LOCK_STALE_MS = 2 * 60_000;
const LOCK_WAIT_MS = 30_000;
const START_WAIT_MS = 10_000;
const UPDATE_WAIT_MS = UPDATE_HEALTH_MS * 2;
const POLL_MS = 100;
const FAILURE_LIMIT = 200;
const UPDATE_RUN_NAME = 'update.json';
const SERVER_LOG_NAME = 'server.log';
const OWNER_WRITE = 0o200;

/** one deployment and one server start at a time: a double double-click, the window and the CLI together */
export async function withLaunchLock<T>(home: string, fn: () => Promise<T>): Promise<T> {
  await mkdir(home, { recursive: true });
  return withLockDir(path.join(home, LOCK_NAME), fn, {
    staleMs: LOCK_STALE_MS,
    timeoutMs: LOCK_WAIT_MS,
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
    await rename(next, target);
  }
  const current = await readCurrent(paths);
  if (current === null || compareVersions(current, version) < 0) await writeCurrent(paths, version);
  return version;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isErrorCode(error, 'EPERM');
  }
}

async function updateRunning(paths: ProgramPaths, now: Date): Promise<boolean> {
  try {
    const raw: unknown = JSON.parse(await readFile(path.join(paths.logs, UPDATE_RUN_NAME), 'utf8'));
    return parseUpdateRun(raw, now, alive)?.phase === 'running';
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

async function startVersion(deps: LaunchDeps, paths: ProgramPaths, version: string): Promise<boolean> {
  deps.log(`Запускаю версию ${version}`);
  try {
    await deps.start(versionDir(paths, version));
  } catch (error) {
    deps.log(`Версия ${version} не запустилась: ${errorMessage(error)}`);
    return false;
  }
  const deadline = deps.now().getTime() + START_WAIT_MS;
  for (;;) {
    const answer = await deps.health(deps.port);
    if (answer?.version === version) return true;
    if (deps.now().getTime() >= deadline) break;
    await sleep(POLL_MS);
  }
  deps.log(`Версия ${version} не ответила за ${START_WAIT_MS / 1000} с`);
  // one that came up late would hold the port against the next try
  const late = await deps.health(deps.port);
  if (late !== null && late.version !== null) await deps.stop(late.pid).catch(error => deps.log(`Не остановлен: ${errorMessage(error)}`));
  return false;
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

async function startCurrent(deps: LaunchDeps, paths: ProgramPaths): Promise<void> {
  const current = await readCurrent(paths);
  if (current === null) throw new Error(`Не прочитана текущая версия Worklog: ${paths.current}`);
  const answer = await deps.health(deps.port);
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
  if (await startVersion(deps, paths, current)) return;
  const fallback = await fallbackVersion(paths, current);
  if (fallback !== null) {
    deps.log(`Версия ${current} не запустилась — перехожу на ${fallback}`);
    await writeCurrent(paths, fallback);
    if (await startVersion(deps, paths, fallback)) return;
  }
  const reason = await startFailure(logFile, offset);
  throw new Error(`${reason || 'Сервер Worklog не запустился.'}\n\nПодробности: ${logFile}`);
}

/** deploys the bundled content, waits out an update, then makes sure the server of app/current answers on the port */
export async function launchProgram(deps: LaunchDeps): Promise<LaunchResult> {
  const paths = programPaths(deps.home);
  const links = LINKS_BROWSERS.find(browser => browser === deps.env.WORKLOG_LINKS_BROWSER) ?? 'system';
  await withLaunchLock(deps.home, async () => {
    await deployBundled(paths, deps.bundled);
    const current = await readCurrent(paths);
    if (current !== null) await deps.afterDeploy(current).catch(error => deps.log(`После развёртывания: ${errorMessage(error)}`));
    await waitForUpdate(deps, paths);
    await startCurrent(deps, paths);
  });
  return { url: `http://localhost:${deps.port}`, links };
}
