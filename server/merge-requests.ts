import { execFile } from 'node:child_process';
import { quietGitEnv } from './git-env.ts';
import { promisify } from 'node:util';
import { isChildBranch } from '../shared/model.ts';
import type { DirectionBranch } from '../shared/model.ts';

const run = promisify(execFile);
const MR_HEADS = 'refs/merge-requests/*/head';
const MR_HEAD = /^refs\/merge-requests\/(\d+)\/head$/;
const BRANCH_HEAD = 'refs/heads/';
const TIMEOUT_MS = 30_000;

/** `git ls-remote origin <patterns>` in the code root: `<sha>\t<ref>` lines */
export type LsRemote = (codeRoot: string, patterns: readonly string[]) => Promise<string>;

export const gitLsRemote: LsRemote = async (codeRoot, patterns) => {
  return (await run('git', ['-C', codeRoot, 'ls-remote', 'origin', ...patterns], { env: quietGitEnv(), timeout: TIMEOUT_MS, windowsHide: true })).stdout;
};

/** base → the base, then its children in origin by name; an MR goes to the base when it shares the head, else to a branch alone at that head */
export function scanOutput(output: string, bases: readonly string[]): Map<string, DirectionBranch[]> {
  const heads = new Map<string, string>();
  const newestAt = new Map<string, number>();
  for (const line of output.split('\n')) {
    const [sha, ref] = line.split('\t');
    if (sha === undefined || ref === undefined) continue;
    if (ref.startsWith(BRANCH_HEAD)) heads.set(ref.slice(BRANCH_HEAD.length), sha);
    const id = MR_HEAD.exec(ref)?.[1];
    if (id !== undefined) newestAt.set(sha, Math.max(Number(id), newestAt.get(sha) ?? 0));
  }
  const found = new Map<string, DirectionBranch[]>();
  for (const base of bases) {
    const children = [...heads.keys()].filter(name => isChildBranch(base, name)).sort();
    const names = [base, ...children];
    const mrOf = (name: string): number | null => {
      const sha = heads.get(name);
      const id = sha === undefined ? undefined : newestAt.get(sha);
      if (sha === undefined || id === undefined) return null;
      const sharing = names.filter(other => heads.get(other) === sha);
      return name === base || (!sharing.includes(base) && sharing.length === 1) ? id : null;
    };
    found.set(base, names.map(name => ({ name, mr: mrOf(name) })));
  }
  return found;
}

/** all heads of origin and the MR heads in one call: the bases with their children and MRs, and every branch name for the search */
export async function scanBranches(codeRoot: string, bases: readonly string[], lsRemote: LsRemote = gitLsRemote): Promise<{ byBase: Map<string, DirectionBranch[]>; heads: string[] }> {
  const output = await lsRemote(codeRoot, [`${BRANCH_HEAD}*`, MR_HEADS]);
  const heads = output.split('\n').flatMap(line => {
    const ref = line.split('\t')[1];
    return ref?.startsWith(BRANCH_HEAD) === true ? [ref.slice(BRANCH_HEAD.length)] : [];
  });
  return { byBase: scanOutput(output, bases), heads };
}
