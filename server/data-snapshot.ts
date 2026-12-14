import { cp, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { InstallMode } from '../shared/model.ts';
import { localDate } from '../shared/model.ts';
import { LOCK_DIR_NAMES, TMP_MARKER, isErrorCode } from './fs-utils.ts';
import { commitData, snapshotData } from './data-git.ts';

export const SNAPSHOT_KEEP = 14;

const GIT_DIR = '.git';
/** `YYYY-MM-DDTHH-mm-ss`, no colons for Windows; `-N` when two fall in one second */
const SNAPSHOT_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(-\d+)?$/;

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

export async function takeSnapshot(dataDir: string, snapshotsDir: string, now: Date): Promise<string> {
  await mkdir(snapshotsDir, { recursive: true });
  const target = path.join(snapshotsDir, await freeName(snapshotsDir, snapshotName(now)));
  const partial = `${target}${TMP_MARKER}copy`;
  try {
    await cp(dataDir, partial, { recursive: true, filter: copied });
    await rename(partial, target);
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    throw error;
  }
  const names = await listSnapshots(snapshotsDir);
  for (const old of names.slice(0, Math.max(0, names.length - SNAPSHOT_KEEP))) await rm(path.join(snapshotsDir, old), { recursive: true, force: true });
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

/** the data folder, except `.git` and the locks, becomes the snapshot; true when something was different */
export async function restoreSnapshot(snapshot: string, dataDir: string): Promise<boolean> {
  if (!(await differs(snapshot, dataDir))) return false;
  await mkdir(dataDir, { recursive: true });
  for (const entry of await readdir(dataDir)) {
    if (entry !== GIT_DIR && !isLock(entry)) await rm(path.join(dataDir, entry), { recursive: true, force: true });
  }
  for (const entry of await readdir(snapshot)) await cp(path.join(snapshot, entry), path.join(dataDir, entry), { recursive: true });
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
export function dataSnapshotsFor(mode: InstallMode, dataDir: string, snapshotsDir: string): DataSnapshots {
  if (mode === 'program') {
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
