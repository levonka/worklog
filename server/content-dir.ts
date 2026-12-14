import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { VERSION_PATTERN } from '../shared/model.ts';
import { isErrorCode, writeTextAtomic } from './fs-utils.ts';
import type { programPaths } from './install-mode.ts';

export type ProgramPaths = ReturnType<typeof programPaths>;

/** the unpacking of a version before it gets its own name */
export const NEXT_SUFFIX = '.next';

export function versionDir(paths: ProgramPaths, version: string): string {
  return path.join(paths.app, version);
}

/** the version app/current names; null when there is none or it is not a version */
export async function readCurrent(paths: ProgramPaths): Promise<string | null> {
  try {
    const version = (await readFile(paths.current, 'utf8')).trim();
    return VERSION_PATTERN.test(version) ? version : null;
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) return null;
    throw error;
  }
}

/** a temp file renamed over app/current: the shell reads either the old version or the new one */
export async function writeCurrent(paths: ProgramPaths, version: string): Promise<void> {
  if (!VERSION_PATTERN.test(version)) throw new Error(`${version} — не версия Worklog`);
  await writeTextAtomic(paths.current, `${version}\n`);
}

/** removes the versions not kept and unpackings left by a crash; the current version stays whatever `keep` says */
export async function pruneVersions(paths: ProgramPaths, keep: string[]): Promise<void> {
  const current = await readCurrent(paths);
  const kept = new Set(current === null ? keep : [...keep, current]);
  const entries = await readdir(paths.app, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const version = entry.name.endsWith(NEXT_SUFFIX) ? entry.name.slice(0, -NEXT_SUFFIX.length) : entry.name;
    if (!VERSION_PATTERN.test(version) || (version === entry.name && kept.has(version))) continue;
    await rm(path.join(paths.app, entry.name), { recursive: true, force: true });
  }
}
