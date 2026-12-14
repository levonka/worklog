import { execFile } from 'node:child_process';
import { mkdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { ticketKeysIn } from '../shared/model.ts';
import { quietGitEnv } from './git-env.ts';
import type { LsRemote } from './merge-requests.ts';
import type { Platform } from './platform.ts';
import { samePath } from './platform.ts';
import { gitLsRemote } from './merge-requests.ts';

const run = promisify(execFile);
const FETCH_TIMEOUT_MS = 60_000;
const MAX_DIFF_BYTES = 64 * 1024 * 1024;
/** a branch copy unused this long goes */
const COPY_KEEP_MS = 7 * 86_400_000;
const BRANCH_HEAD = 'refs/heads/';

export type GitRun = (cwd: string, args: readonly string[], timeout?: number) => Promise<string>;

export interface BotCodeOptions {
  /** git for Windows prints its worktrees as C:/…, the folders here are C:\… */
  platform: Platform;
  codeRoot: string;
  base: string;
  /** the profile's branch prefix: only such branches are looked at */
  branchPrefix: string;
  lsRemote?: LsRemote;
  git?: GitRun;
  now?: () => Date;
}

export interface QuestionBranch {
  branch: string | null;
  /** a ticket of the question that has no branch in origin */
  missingKey: string | null;
}

export interface BotCopy {
  folder: string;
  ref: string;
  diffFile: string | null;
  diffDir: string | null;
}

const systemGit: GitRun = async (cwd, args, timeout = 0) => (await run('git', ['-C', cwd, ...args], { env: quietGitEnv(), timeout, maxBuffer: MAX_DIFF_BYTES, windowsHide: true })).stdout;
const gitOf = (opts: BotCodeOptions): GitRun => opts.git ?? systemGit;

const lastSegment = (branch: string): string => branch.slice(branch.lastIndexOf('/') + 1);
/** the bot's own folder beside the project: «.bot» never comes out of a task's «<project>-<segment>» */
const botRoot = (codeRoot: string): string => `${codeRoot}.bot`;
const baseCopy = (codeRoot: string): string => path.join(botRoot(codeRoot), 'base');
const branchesOf = (codeRoot: string): string => path.join(botRoot(codeRoot), 'branches');
const branchCopy = (codeRoot: string, branch: string): string => path.join(branchesOf(codeRoot), lastSegment(branch));
const diffDirOf = (codeRoot: string): string => path.join(botRoot(codeRoot), 'diffs');

/** the project's worktrees with no branch checked out: only such folders are the bot's to reuse or remove */
async function detachedWorktrees(opts: BotCodeOptions): Promise<string[]> {
  const listed = await gitOf(opts)(opts.codeRoot, ['worktree', 'list', '--porcelain']);
  const detached: string[] = [];
  for (const block of listed.split('\n\n')) {
    const lines = block.split('\n');
    const folder = lines.find(line => line.startsWith('worktree '))?.slice('worktree '.length);
    if (folder !== undefined && lines.includes('detached')) detached.push(folder);
  }
  return detached;
}

/** a fetch of these branches of origin: full refspecs, so no name is read as a flag */
const fetchArgs = (names: readonly string[]): string[] => ['fetch', '--quiet', 'origin', ...names.map(name => `+${BRANCH_HEAD}${name}:refs/remotes/origin/${name}`)];

/** the branch name as a whole word of the text: not the start of a longer name */
function namedIn(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^\\w./-])${escaped}(?:$|[^\\w/-]|\\.(?![\\w/-]))`).test(text);
}

/** the branches of origin under the prefix: pushed work only */
async function remoteBranches(opts: BotCodeOptions): Promise<string[]> {
  const output = await (opts.lsRemote ?? gitLsRemote)(opts.codeRoot, [`${BRANCH_HEAD}${opts.branchPrefix}*`]);
  return output
    .split('\n')
    .map(line => line.split('\t')[1] ?? '')
    .filter(ref => ref.startsWith(BRANCH_HEAD))
    .map(ref => ref.slice(BRANCH_HEAD.length));
}

/** of several branches, the one with the latest commit */
async function newest(opts: BotCodeOptions, names: readonly string[]): Promise<string> {
  const git = gitOf(opts);
  const [first] = names;
  if (first === undefined) throw new Error('Нет веток');
  if (names.length === 1) return first;
  await git(opts.codeRoot, fetchArgs(names), FETCH_TIMEOUT_MS);
  let best = first;
  let bestAt = -1;
  for (const name of [...names].sort()) {
    const at = Number((await git(opts.codeRoot, ['log', '-1', '--format=%ct', `origin/${name}`])).trim());
    if (at > bestAt) {
      best = name;
      bestAt = at;
    }
  }
  return best;
}

/** the branch the question is about: named in the texts, else by a ticket key; the base when none */
export async function findQuestionBranch(opts: BotCodeOptions, texts: readonly string[], keys: readonly string[]): Promise<QuestionBranch> {
  const heads = await remoteBranches(opts);
  const named = heads.filter(name => texts.some(text => namedIn(text, name)));
  if (named.length > 0) return { branch: await newest(opts, named), missingKey: null };
  for (const key of keys) {
    const matching = heads.filter(name => ticketKeysIn(name).includes(key));
    if (matching.length > 0) return { branch: await newest(opts, matching), missingKey: null };
  }
  return { branch: null, missingKey: keys[0] ?? null };
}

async function isDir(folder: string): Promise<boolean> {
  return stat(folder).then(
    info => info.isDirectory(),
    () => false,
  );
}

/** a copy of origin's code beside the project: detached, never the user's folder, nothing untracked; for a branch also its diff against the base */
export async function prepareBotCopy(opts: BotCodeOptions, branch: string | null): Promise<BotCopy> {
  const { codeRoot, base } = opts;
  const git = gitOf(opts);
  const ref = branch ?? base;
  await git(codeRoot, fetchArgs(branch === null ? [base] : [base, branch]), FETCH_TIMEOUT_MS);
  const folder = branch === null ? baseCopy(codeRoot) : branchCopy(codeRoot, branch);
  if (await isDir(folder)) {
    if (!(await detachedWorktrees(opts)).some(listed => samePath(opts.platform, listed, folder))) throw new Error(`Папка копии занята: ${folder}`);
    await git(folder, ['checkout', '--quiet', '--force', '--detach', `origin/${ref}`]);
  } else {
    await git(codeRoot, ['worktree', 'prune']);
    await git(codeRoot, ['worktree', 'add', '--quiet', '--detach', folder, `origin/${ref}`]);
  }
  const now = (opts.now ?? (() => new Date()))();
  await utimes(folder, now, now);
  if (branch === null) return { folder, ref, diffFile: null, diffDir: null };
  const diffDir = diffDirOf(codeRoot);
  const diffFile = path.join(diffDir, `${lastSegment(branch)}.diff`);
  await mkdir(diffDir, { recursive: true });
  await writeFile(diffFile, await git(codeRoot, ['diff', `origin/${base}...origin/${branch}`]));
  return { folder, ref, diffFile, diffDir };
}

/** branch copies unused for a week or whose branch left origin go, with their diffs; the base copy and other worktrees stay */
export async function cleanBotCopies(opts: BotCodeOptions): Promise<void> {
  const { codeRoot, platform } = opts;
  const now = (opts.now ?? (() => new Date()))().getTime();
  // win32 reads both separators of git's output
  const listedPath = platform === 'win' ? path.win32 : path.posix;
  const copies = (await detachedWorktrees(opts)).filter(folder => samePath(platform, listedPath.dirname(folder), branchesOf(codeRoot)));
  if (copies.length === 0) return;
  const alive = new Set((await remoteBranches(opts)).map(lastSegment));
  for (const folder of copies) {
    const segment = listedPath.basename(folder);
    const usedAt = await stat(folder).then(
      info => info.mtimeMs,
      () => 0,
    );
    if (alive.has(segment) && now - usedAt <= COPY_KEEP_MS) continue;
    await gitOf(opts)(codeRoot, ['worktree', 'remove', '--force', folder]);
    await rm(path.join(diffDirOf(codeRoot), `${segment}.diff`), { force: true });
  }
}
