import { access, constants } from 'node:fs/promises';
import path from 'node:path';
import type { InstallMode, Platform } from '../shared/model.ts';
import type { Run } from './port-owner.ts';
import { execRun } from './port-owner.ts';

/** Homebrew's own git works without the Command Line Tools */
export const HOMEBREW_GITS = ['/opt/homebrew/bin/git', '/usr/local/bin/git'] as const;
const XCODE_SELECT = '/usr/bin/xcode-select';

export interface GitReadyProbes {
  /** the `git` that PATH gives first; null: none */
  gitOnPath(): Promise<string | null>;
  run: Run;
}

async function isExecutable(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** the program by name in the absolute folders of a POSIX PATH, the way execFile finds it */
export async function firstOnPath(name: string, pathValue: string, executable: (file: string) => Promise<boolean> = isExecutable): Promise<string | null> {
  for (const dir of pathValue.split(path.posix.delimiter)) {
    if (!path.posix.isAbsolute(dir)) continue;
    const file = path.posix.join(dir, name);
    if (await executable(file)) return file;
  }
  return null;
}

export function systemGitProbes(env: NodeJS.ProcessEnv = process.env): GitReadyProbes {
  return { gitOnPath: () => firstOnPath('git', env.PATH ?? ''), run: execRun };
}

/**
 * whether running git opens nothing: on a Mac without the Command Line Tools /usr/bin/git only offers to install them,
 * so the program asks `xcode-select -p` first; a clone and Windows run git as before
 */
export async function gitReady(mode: InstallMode, platform: Platform, probes: GitReadyProbes = systemGitProbes()): Promise<boolean> {
  if (mode !== 'program' || platform !== 'mac') return true;
  const git = await probes.gitOnPath();
  if (git !== null && HOMEBREW_GITS.some(brew => brew === git)) return true;
  return (await probes.run(XCODE_SELECT, ['-p'])).code === 0;
}

/** a found git stays found; until then every call looks again, so tools installed later need no restart */
export function gitReadyCheck(mode: InstallMode, platform: Platform, probes?: GitReadyProbes): () => Promise<boolean> {
  let ready = false;
  return async () => (ready ||= await gitReady(mode, platform, probes));
}
