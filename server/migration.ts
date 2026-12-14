import { access, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { InstallMode, MigrationView } from '../shared/model.ts';
import { errorMessage, readJsonFile, withLock, writeJsonAtomic } from './fs-utils.ts';
import { isRecord } from './guards.ts';
import { HttpError } from './http.ts';
import type { Route } from './http.ts';

const OK = 200;
const NO_CONTENT = 204;
const UNAVAILABLE = 503;

export const MIGRATION_FILE = 'migration.json';
export const REMIND_AFTER_MS = 7 * 24 * 60 * 60_000;

/** data/migration.json: the clone the data was copied from, when, and when its reminder was hidden */
export interface MigrationRecord {
  clone: string;
  at: string;
  dismissedAt?: string;
}

export interface MigrationOptions {
  dataDir: string;
  mode: InstallMode;
  now?: () => Date;
  log?: (line: string) => void;
}

function isTime(v: unknown): v is string {
  return typeof v === 'string' && Number.isFinite(Date.parse(v));
}

function isMigrationRecord(v: unknown): v is MigrationRecord {
  return isRecord(v) && typeof v.clone === 'string' && v.clone !== '' && isTime(v.at) && (v.dismissedAt === undefined || isTime(v.dismissedAt));
}

function migrationFile(dataDir: string): string {
  return path.join(dataDir, MIGRATION_FILE);
}

function readRecord(dataDir: string): Promise<MigrationRecord | null> {
  return readJsonFile<MigrationRecord | null>(migrationFile(dataDir), null, isMigrationRecord);
}

async function isFolder(dir: string): Promise<boolean> {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

async function hasGit(dir: string): Promise<boolean> {
  return access(path.join(dir, '.git')).then(
    () => true,
    () => false,
  );
}

/** `worklog migration done <clone>`: a fresh record, so a hidden reminder comes again a week later; the real path, so a removed link to the clone does not lose it */
export async function recordMigration(dataDir: string, clonePath: string, now: Date): Promise<MigrationRecord> {
  const given = path.resolve(clonePath);
  if (!(await isFolder(given))) throw new Error(`Нет такой папки: ${given}`);
  const clone = await realpath(given);
  if (!(await hasGit(clone))) throw new Error(`В папке нет .git, это не клон Worklog: ${clone}`);
  const record: MigrationRecord = { clone, at: now.toISOString() };
  await withLock(dataDir, () => writeJsonAtomic(migrationFile(dataDir), record));
  return record;
}

/** the reminder comes in the program a week after the move, while the clone is still there and it was not hidden */
export async function migrationView({ dataDir, mode, now = () => new Date(), log = line => console.error(line) }: MigrationOptions): Promise<MigrationView> {
  let record: MigrationRecord | null;
  try {
    record = await readRecord(dataDir);
  } catch (error) {
    log(`Переезд: ${errorMessage(error)}`);
    return { mode, clone: null, remind: false };
  }
  if (record === null) return { mode, clone: null, remind: false };
  const due = now().getTime() - Date.parse(record.at) >= REMIND_AFTER_MS;
  const remind = mode === 'program' && due && record.dismissedAt === undefined && (await isFolder(record.clone)) && (await hasGit(record.clone));
  return { mode, clone: record.clone, remind };
}

async function dismissMigration(dataDir: string, now: Date): Promise<void> {
  await withLock(dataDir, async () => {
    const record = await readRecord(dataDir);
    if (record !== null) await writeJsonAtomic(migrationFile(dataDir), { ...record, dismissedAt: now.toISOString() });
  });
}

export function createMigrationRoutes(options: MigrationOptions | undefined): Route[] {
  const unavailable = (): never => {
    throw new HttpError(UNAVAILABLE, 'Переезд не настроен');
  };
  return [
    {
      method: 'GET',
      pattern: /^\/api\/migration$/,
      handler: async () => ({ status: OK, body: await migrationView(options ?? unavailable()) }),
    },
    {
      method: 'POST',
      pattern: /^\/api\/migration\/dismiss$/,
      handler: async () => {
        const { dataDir, now = () => new Date() } = options ?? unavailable();
        await dismissMigration(dataDir, now());
        return { status: NO_CONTENT };
      },
    },
  ];
}
