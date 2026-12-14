import { execFile } from 'node:child_process';
import { lstat, stat, symlink } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { quietGitEnv } from './git-env.ts';
import type { Platform } from './platform.ts';

const run = promisify(execFile);
const FETCH_TIMEOUT_MS = 60_000;
// linked into a new worktree when the code root has them: a fresh checkout cannot build without
const SHARED_DIRS = ['node_modules'] as const;

async function git(codeRoot: string, args: readonly string[], timeout = 0): Promise<string> {
  return (await run('git', ['-C', codeRoot, ...args], { env: quietGitEnv(), timeout, windowsHide: true })).stdout;
}

export async function hasRef(codeRoot: string, ref: string): Promise<boolean> {
  try {
    await git(codeRoot, ['show-ref', '--verify', '--quiet', ref]);
    return true;
  } catch {
    return false;
  }
}

async function exists(file: string): Promise<boolean> {
  return lstat(file).then(
    () => true,
    () => false,
  );
}

/** the folder of the worktree that has the branch checked out */
export async function checkedOutAt(codeRoot: string, branch: string): Promise<string | null> {
  const blocks = (await git(codeRoot, ['worktree', 'list', '--porcelain'])).split('\n\n');
  for (const block of blocks) {
    const lines = block.split('\n');
    if (!lines.includes(`branch refs/heads/${branch}`)) continue;
    const folder = lines.find(line => line.startsWith('worktree '));
    if (folder !== undefined) return folder.slice('worktree '.length);
  }
  return null;
}

async function freeFolder(codeRoot: string, name: string): Promise<string> {
  const first = `${codeRoot}-${name}`;
  let folder = first;
  for (let n = 2; await exists(folder); n++) folder = `${first}-${n}`;
  return folder;
}

async function linkShared(codeRoot: string, folder: string, platform: Platform, link: typeof symlink): Promise<void> {
  for (const name of SHARED_DIRS) {
    const source = path.join(codeRoot, name);
    const isDir = await stat(source).then(
      info => info.isDirectory(),
      () => false,
    );
    // a folder link on Windows needs the developer mode, a junction does not
    if (isDir && !(await exists(path.join(folder, name)))) await (platform === 'win' ? link(source, path.join(folder, name), 'junction') : link(source, path.join(folder, name)));
  }
}

const lastSegment = (branch: string): string => branch.slice(branch.lastIndexOf('/') + 1);

/** a worktree beside the code root for the agent's session: the task branch, or a detached fresh base */
export async function prepareWorktree(codeRoot: string, branch: string, base: string, runId: string, platform: Platform, link: typeof symlink = symlink): Promise<string> {
  await git(codeRoot, ['rev-parse', '--git-dir']);
  // offline the local refs will do
  await git(codeRoot, ['fetch', '--quiet', 'origin', base], FETCH_TIMEOUT_MS).catch(() => undefined);
  const start = (await hasRef(codeRoot, `refs/remotes/origin/${base}`)) ? `origin/${base}` : base;
  if (branch !== base) {
    const existing = await checkedOutAt(codeRoot, branch);
    if (existing !== null) return existing;
  }
  const folder = await freeFolder(codeRoot, branch === base ? `${lastSegment(base)}-${runId}` : lastSegment(branch));
  if (branch === base) await git(codeRoot, ['worktree', 'add', '--quiet', '--detach', folder, start]);
  else if (await hasRef(codeRoot, `refs/heads/${branch}`)) await git(codeRoot, ['worktree', 'add', '--quiet', folder, branch]);
  else if (await hasRef(codeRoot, `refs/remotes/origin/${branch}`)) await git(codeRoot, ['worktree', 'add', '--quiet', '--track', '-b', branch, folder, `origin/${branch}`]);
  else await git(codeRoot, ['worktree', 'add', '--quiet', '--no-track', '-b', branch, folder, start]);
  await linkShared(codeRoot, folder, platform, link);
  return folder;
}
