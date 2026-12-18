import { randomBytes } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename as fsRename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const LOCK_RETRY_MS = 25;
const LOCK_STALE_MS = 10_000;
const LOCK_TIMEOUT_MARGIN_MS = 5_000;
/** a living holder keeps its lock this long at most: a hung process must not block every launch for good */
export const LIVE_LOCK_MAX_MS = 10 * 60_000;
const RENAME_ATTEMPTS = 10;
const RENAME_FIRST_PAUSE_MS = 100;
const RENAME_MAX_PAUSE_MS = 1_000;
/** on Windows a file held open by another process (antivirus, indexer, a running Node) fails the rename for a moment */
const RENAME_BUSY_CODES = ['EPERM', 'EBUSY', 'EACCES'];
const LOCK_NAME = '.lock';
const LOCK_BREAKER_NAME = '.lock-breaker';

export const LOCK_DIR_NAMES = [LOCK_NAME, LOCK_BREAKER_NAME] as const;
/** in the name of a file being written atomically */
export const TMP_MARKER = '.tmp-';

export class DataError extends Error {}

export interface LockOptions {
  staleMs?: number;
  timeoutMs?: number;
  /** the error when the lock is not got in time */
  timeoutMessage?: string;
  /** the holder writes its pid into the lock: a lock of a process that is gone is stale at once, of a living one after LIVE_LOCK_MAX_MS */
  ownerPid?: boolean;
}

/** the file in a lock folder that names its holder */
const LOCK_PID_FILE = 'pid';

interface LockSpec {
  lockDir: string;
  breakerDir: string;
  staleMs: number;
  timeoutMs: number;
  timeoutMessage: string;
  ownerPid: boolean;
}

/** the text of anything thrown */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

export async function withLock<T>(dataDir: string, fn: () => Promise<T>, opts: LockOptions = {}): Promise<T> {
  await mkdir(dataDir, { recursive: true });
  return lockedBy(path.join(dataDir, LOCK_NAME), path.join(dataDir, LOCK_BREAKER_NAME), fn, opts);
}

/** the same lock as a named folder, its breaker beside it; the parent folder must exist */
export function withLockDir<T>(lockDir: string, fn: () => Promise<T>, opts: LockOptions = {}): Promise<T> {
  return lockedBy(lockDir, `${lockDir}-breaker`, fn, opts);
}

async function lockedBy<T>(lockDir: string, breakerDir: string, fn: () => Promise<T>, opts: LockOptions): Promise<T> {
  const staleMs = opts.staleMs ?? LOCK_STALE_MS;
  await acquireLock({
    lockDir,
    breakerDir,
    staleMs,
    // a waiter has to outlast a lock abandoned by a crash
    timeoutMs: opts.timeoutMs ?? staleMs + LOCK_TIMEOUT_MARGIN_MS,
    timeoutMessage: opts.timeoutMessage ?? `Не удалось получить блокировку данных: ${lockDir}`,
    ownerPid: opts.ownerPid === true,
  });
  let result: T;
  try {
    result = await fn();
  } catch (error) {
    await removeDir(lockDir).catch(() => undefined);
    throw error;
  }
  await removeDir(lockDir);
  return result;
}

async function acquireLock(lock: LockSpec): Promise<void> {
  const deadline = Date.now() + lock.timeoutMs;
  for (;;) {
    if (await tryCreateDir(lock.lockDir)) {
      if (lock.ownerPid) {
        await writeFile(path.join(lock.lockDir, LOCK_PID_FILE), String(process.pid)).catch(async error => {
          await removeDir(lock.lockDir);
          throw error;
        });
      }
      return;
    }
    if ((await isLockStale(lock)) && (await breakStaleLock(lock))) continue;
    if (Date.now() >= deadline) throw new DataError(lock.timeoutMessage);
    await sleep(LOCK_RETRY_MS);
  }
}

/** true when this waiter removed something and may retry at once */
async function breakStaleLock(lock: LockSpec): Promise<boolean> {
  if (!(await tryCreateDir(lock.breakerDir))) {
    // a breaker that is itself abandoned means its owner crashed while breaking
    if (!(await isStale(lock.breakerDir, lock.staleMs))) return false;
    await removeDir(lock.breakerDir);
    return true;
  }
  try {
    // another waiter may have broken the lock and someone taken it anew since the first check
    if (await isLockStale(lock)) await removeDir(lock.lockDir);
  } finally {
    await removeDir(lock.breakerDir);
  }
  return true;
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isErrorCode(error, 'EPERM');
  }
}

/** the pid the holder wrote into the lock; null when there is none */
export async function lockOwner(lockDir: string): Promise<number | null> {
  const pid = Number(await readFile(path.join(lockDir, LOCK_PID_FILE), 'utf8').catch(() => ''));
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

// a living holder keeps its lock up to LIVE_LOCK_MAX_MS; staleMs only counts while no pid is to be read
async function isLockStale(lock: LockSpec): Promise<boolean> {
  if (lock.ownerPid) {
    const owner = await lockOwner(lock.lockDir);
    if (owner !== null) return !processAlive(owner) || (await isStale(lock.lockDir, LIVE_LOCK_MAX_MS));
  }
  return isStale(lock.lockDir, lock.staleMs);
}

async function tryCreateDir(dir: string): Promise<boolean> {
  try {
    await mkdir(dir);
    return true;
  } catch (error) {
    if (isErrorCode(error, 'EEXIST')) return false;
    // on Windows a folder another holder is still deleting refuses mkdir with EPERM: it is taken, try again
    if (process.platform === 'win32' && isErrorCode(error, 'EPERM')) return false;
    throw error;
  }
}

function removeDir(dir: string): Promise<void> {
  return rm(dir, { recursive: true, force: true });
}

async function isStale(dir: string, staleMs: number): Promise<boolean> {
  try {
    return Date.now() - (await stat(dir)).mtimeMs > staleMs;
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) return false;
    throw error;
  }
}

export interface RenameOps {
  rename?: (from: string, to: string) => Promise<void>;
  sleep?: (ms: number) => Promise<unknown>;
}

/** rename that waits out a file another process holds for a moment: up to 10 tries, 100 ms growing to 1 s, then the first error */
export async function renameWithRetry(from: string, to: string, ops: RenameOps = {}): Promise<void> {
  const move = ops.rename ?? fsRename;
  const pause = ops.sleep ?? sleep;
  let wait = RENAME_FIRST_PAUSE_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      return await move(from, to);
    } catch (error) {
      if (attempt >= RENAME_ATTEMPTS || !RENAME_BUSY_CODES.some(code => isErrorCode(error, code))) throw error;
    }
    await pause(wait);
    wait = Math.min(wait * 2, RENAME_MAX_PAUSE_MS);
  }
}

export function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  return writeTextAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

export interface AtomicWriteOptions extends RenameOps {
  /** wait out a busy target: only Windows holds files open against a rename, elsewhere the error comes at once */
  retryRename?: boolean;
}

export async function writeTextAtomic(file: string, text: string, opts: AtomicWriteOptions = {}): Promise<void> {
  const tmp = `${file}${TMP_MARKER}${process.pid}-${randomBytes(4).toString('hex')}`;
  await mkdir(path.dirname(file), { recursive: true });
  try {
    const handle = await open(tmp, 'w');
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (opts.retryRename ?? process.platform === 'win32') await renameWithRetry(tmp, file, opts);
    else await (opts.rename ?? fsRename)(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}

export async function readJsonFile<T>(file: string, fallback: T, guard: (v: unknown) => v is T): Promise<T> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) return fallback;
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new DataError(`Повреждён файл данных: ${file}`, { cause });
  }
  if (!guard(value)) throw new DataError(`Повреждён файл данных: ${file}`);
  return value;
}

export async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/** the names in the directory, none when it does not exist */
export async function readdirIfExists(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) return [];
    throw error;
  }
}
