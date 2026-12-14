import { cp, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { localDate } from '../shared/model.ts';
import { LOCK_DIR_NAMES, TMP_MARKER, isErrorCode, renameWithRetry } from './fs-utils.ts';
import { commitData, snapshotData } from './data-git.ts';

export const SNAPSHOT_KEEP = 14;
const PARTIAL_STALE_MS = 3_600_000;

const GIT_DIR = '.git';
/** `YYYY-MM-DDTHH-mm-ss`, no colons for Windows; `-N` when two fall in one second */
const SNAPSHOT_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(-\d+)?$/;

/** where snapshots of the data go: commits of the data's own git in a clone, copies in `snapshotsDir` in the program */
export type SnapshotPlace = { installMode: 'program'; snapshotsDir: string } | { installMode?: 'clone'; snapshotsDir?: undefined };

export interface DataSnapshots {
  /** the path or hash of today's snapshot, or null when the day already has one */
  daily(now: Date): Promise<string | null>;
  /** a snapshot now; null when git has nothing new to commit */
  take(label: string, now: Date): Promise<string | null>;
}

const isLock = (name: string): boolean => LOCK_DIR_NAMES.some(lock => lock === name);
const pad = (value: number): string => String(value).padStart(2, '0');

function snapshotName(now: Date): string {
  return `${localDate(now)}T${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
}

/** what a snapshot keeps: not git, not the store's locks, not half-written files */
function copied(source: string): boolean {
  const name = path.basename(source);
  return name !== GIT_DIR && !isLock(name) && !name.includes(TMP_MARKER);
}

/** the snapshot folder names, oldest first */
export async function listSnapshots(snapshotsDir: string): Promise<string[]> {
  const entries = await readdir(snapshotsDir, { withFileTypes: true }).catch((error: unknown) => {
    if (isErrorCode(error, 'ENOENT')) return [];
    throw error;
  });
  return entries
    .filter(entry => entry.isDirectory() && SNAPSHOT_NAME.test(entry.name))
    .map(entry => entry.name)
    .sort();
}

async function freeName(snapshotsDir: string, base: string): Promise<string> {
  const taken = new Set(await listSnapshots(snapshotsDir));
  let name = base;
  for (let n = 1; taken.has(name); n++) name = `${base}-${n}`;
  return name;
}

/** a copy abandoned by a crash; a fresh one may belong to a snapshot being taken right now */
async function removeStalePartials(snapshotsDir: string): Promise<void> {
  for (const entry of await readdir(snapshotsDir)) {
    if (!entry.includes(TMP_MARKER)) continue;
    const full = path.join(snapshotsDir, entry);
    const info = await stat(full).catch(() => null);
    if (info !== null && Date.now() - info.mtimeMs > PARTIAL_STALE_MS) await rm(full, { recursive: true, force: true });
  }
}

export async function takeSnapshot(dataDir: string, snapshotsDir: string, now: Date): Promise<string> {
  await mkdir(snapshotsDir, { recursive: true });
  await removeStalePartials(snapshotsDir);
  const target = path.join(snapshotsDir, await freeName(snapshotsDir, snapshotName(now)));
  const partial = `${target}${TMP_MARKER}copy`;
  try {
    await cp(dataDir, partial, { recursive: true, filter: copied });
    await renameWithRetry(partial, target);
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    throw error;
  }
  // the new one stays even when the clock went back and its name sorts first
  const others = (await listSnapshots(snapshotsDir)).filter(name => name !== path.basename(target));
  for (const old of others.slice(0, Math.max(0, others.length - (SNAPSHOT_KEEP - 1)))) await rm(path.join(snapshotsDir, old), { recursive: true, force: true });
  return target;
}

async function filesIn(root: string, include: (name: string) => boolean, dir = root): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!include(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await filesIn(root, include, full)));
    else found.push(path.relative(root, full));
  }
  return found.sort();
}

async function sameContent(a: string, b: string): Promise<boolean> {
  if ((await stat(a)).size !== (await stat(b)).size) return false;
  return (await readFile(a)).equals(await readFile(b));
}

async function differs(snapshot: string, dataDir: string): Promise<boolean> {
  const [wanted, present] = await Promise.all([filesIn(snapshot, () => true), filesIn(dataDir, copied).catch(() => [])]);
  if (wanted.length !== present.length || wanted.some((file, index) => file !== present[index])) return true;
  for (const file of wanted) if (!(await sameContent(path.join(snapshot, file), path.join(dataDir, file)))) return true;
  return false;
}

const isStaged = (name: string): boolean => name === GIT_DIR || isLock(name) || name.includes(TMP_MARKER);

export interface RestoreOps {
  copy?: (from: string, to: string) => Promise<void>;
  rename?: (from: string, to: string) => Promise<void>;
}

/**
 * the data folder, except `.git`, the locks and half-written files, becomes the snapshot; true when something was different.
 * The server must be stopped. The snapshot is copied aside first, so a failure leaves the current data in place
 */
export async function restoreSnapshot(snapshot: string, dataDir: string, ops: RestoreOps = {}): Promise<boolean> {
  const copy = ops.copy ?? ((from: string, to: string) => cp(from, to, { recursive: true }));
  const move = ops.rename ?? renameWithRetry;
  if (!SNAPSHOT_NAME.test(path.basename(snapshot)) || !(await stat(snapshot).then(info => info.isDirectory(), () => false))) {
    throw new Error(`${snapshot} — не снимок данных`);
  }
  if (!(await differs(snapshot, dataDir))) return false;
  await mkdir(dataDir, { recursive: true });
  const staging = `${dataDir}.restore${TMP_MARKER}${process.pid}`;
  const backup = `${dataDir}.before-restore${TMP_MARKER}${process.pid}`;
  const clean = (): Promise<unknown> => Promise.all([rm(staging, { recursive: true, force: true }), rm(backup, { recursive: true, force: true })]);
  await clean();
  const wanted = (await readdir(snapshot)).filter(name => !isStaged(name));
  const current = (await readdir(dataDir)).filter(name => !isStaged(name));
  const taken: string[] = [];
  const placed: string[] = [];
  try {
    await mkdir(staging);
    for (const name of wanted) await copy(path.join(snapshot, name), path.join(staging, name));
    await mkdir(backup);
    for (const name of current) {
      await move(path.join(dataDir, name), path.join(backup, name));
      taken.push(name);
    }
    for (const name of wanted) {
      await move(path.join(staging, name), path.join(dataDir, name));
      placed.push(name);
    }
  } catch (error) {
    for (const name of placed) await rm(path.join(dataDir, name), { recursive: true, force: true });
    for (const name of taken) await renameWithRetry(path.join(backup, name), path.join(dataDir, name));
    await clean();
    throw error;
  }
  await clean();
  return true;
}

/** null when the day (by local date) has a snapshot or there is no data folder yet */
export async function dailySnapshot(dataDir: string, snapshotsDir: string, now: Date): Promise<string | null> {
  const today = localDate(now);
  if ((await listSnapshots(snapshotsDir)).some(name => name.startsWith(today))) return null;
  if (!(await stat(dataDir).then(() => true, () => false))) return null;
  return takeSnapshot(dataDir, snapshotsDir, now);
}

/** a clone keeps its snapshots as commits of the data's own git, the program as copies */
export function dataSnapshotsFor(dataDir: string, place: SnapshotPlace): DataSnapshots {
  if (place.installMode === 'program') {
    const { snapshotsDir } = place;
    return {
      daily: now => dailySnapshot(dataDir, snapshotsDir, now),
      take: (_label, now) => takeSnapshot(dataDir, snapshotsDir, now),
    };
  }
  return {
    daily: now => snapshotData(dataDir, localDate(now)),
    take: label => commitData(dataDir, label),
  };
}
