import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { quietGitEnv } from './git-env.ts';
import { HttpError } from './http.ts';
import { gitLsRemote, scanBranches } from './merge-requests.ts';
import type { LsRemote } from './merge-requests.ts';
import { ValidationError } from './store.ts';
import type { Store } from './store.ts';
import { checkedOutAt, hasRef } from './worktree.ts';
import { branchCandidates, directionBranch, isBranchName, ownDirections, templateBranch } from '../shared/model.ts';
import type { BranchesState, BranchOwner, Direction, DirectionBranch, Profile } from '../shared/model.ts';

const run = promisify(execFile);
const CONFLICT = 409;
const GIT_TIMEOUT_MS = 30_000;
const FETCH_TIMEOUT_MS = 60_000;
// a big project with post-checkout hooks
const SWITCH_TIMEOUT_MS = 120_000;
const IN_THE_WAY = /would be (?:overwritten|removed) by (?:checkout|switch)|would lose untracked files/;
const NAMED_FILES = 5;

export interface BranchesOptions {
  store: Store;
  codeRoot: string;
  lsRemote?: LsRemote;
  /** false: git would ask to install the developer tools, so nothing runs it; by default always true */
  gitReady?: () => Promise<boolean>;
  /** what was found or the checked-out branch changed: the windows reload */
  onChange: () => void;
}

export interface Branches {
  /** Best effort: on failure what was found stays */
  scan(): Promise<void>;
  state(): Promise<BranchesState>;
  /** only a branch of the found ones; refusals are 409 with the reason */
  checkout(branch: string): Promise<BranchesState>;
}

async function git(codeRoot: string, args: readonly string[], timeout = GIT_TIMEOUT_MS): Promise<string> {
  return (await run('git', ['-C', codeRoot, ...args], { env: { ...quietGitEnv(), LC_ALL: 'C' }, timeout, windowsHide: true })).stdout;
}

export async function currentBranch(codeRoot: string): Promise<string | null> {
  try {
    return (await git(codeRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).trim() || null;
  } catch {
    return null;
  }
}

function stderrOf(error: unknown): string {
  if (error instanceof Error && 'stderr' in error && typeof error.stderr === 'string' && error.stderr.trim() !== '') return error.stderr;
  return error instanceof Error ? error.message : String(error);
}

function firstLine(text: string): string {
  return (text.split('\n').find(line => line.trim() !== '') ?? '').replace(/^(?:fatal|error): /, '').trim();
}

/** the files git names, tab-indented, after «would be overwritten by checkout:» and its kin */
export function filesInTheWay(stderr: string): string[] {
  const files: string[] = [];
  let listing = false;
  for (const line of stderr.split('\n')) {
    if (IN_THE_WAY.test(line)) listing = true;
    else if (listing && line.startsWith('\t')) files.push(line.trim());
    else listing = false;
  }
  return files;
}

export function inTheWayMessage(files: readonly string[]): string {
  const rest = files.length - NAMED_FILES;
  return `Есть правки в: ${files.slice(0, NAMED_FILES).join(', ')}${rest > 0 ? ` и ещё ${rest}` : ''}`;
}

function ownerOf(direction: Direction, profile: Profile | null): BranchOwner {
  const projects = profile?.projects.map(project => project.label) ?? [];
  return {
    id: direction.id,
    keys: direction.tickets.filter(ticket => projects.includes(ticket.platform)).map(ticket => ticket.key),
    template: templateBranch(direction.tickets, profile),
    branch: direction.branch ?? null,
  };
}

export function createBranches(opts: BranchesOptions): Branches {
  const { store, codeRoot, onChange } = opts;
  const lsRemote = opts.lsRemote ?? gitLsRemote;
  const gitReady = opts.gitReady ?? (async () => true);
  let found = new Map<string, DirectionBranch[]>();
  let candidates: Record<string, string[]> = {};
  let scanning: Promise<void> | null = null;
  let switching = false;

  const directions = (): Record<string, DirectionBranch[]> => Object.fromEntries(found);
  const state = async (): Promise<BranchesState> => ({ enabled: true, current: (await gitReady()) ? await currentBranch(codeRoot) : null, directions: directions(), candidates });

  const scanOnce = async (): Promise<void> => {
    try {
      if (!(await gitReady())) return;
      for (let pass = 0; pass < 2; pass++) {
        const open = ownDirections((await store.read()).directions).filter(direction => direction.status !== 'done');
        const bases = new Map(open.flatMap(direction => {
          const base = directionBranch(direction, store.profile);
          return base === null ? [] : [[direction.id, base] as const];
        }));
        if (bases.size === 0 && found.size === 0 && Object.keys(candidates).length === 0) return;
        const { byBase, heads } = await scanBranches(codeRoot, [...new Set(bases.values())], lsRemote);
        const searched = branchCandidates(open.map(direction => ownerOf(direction, store.profile)), heads);
        const single = new Map(Object.entries(searched).flatMap(([id, list]) => (list.length === 1 ? [[id, list[0]] as const] : [])));
        // a found branch becomes the base: its children and MRs need another look
        if (pass === 0 && single.size > 0 && (await store.applyFoundBranches(single)) > 0) continue;
        const next = new Map([...bases].flatMap(([id, base]) => {
          const list = byBase.get(base);
          return list === undefined ? [] : [[id, list] as const];
        }));
        const nextCandidates = Object.fromEntries(Object.entries(searched).filter(([, list]) => list.length > 1));
        const changed = JSON.stringify([...next]) !== JSON.stringify([...found]) || JSON.stringify(nextCandidates) !== JSON.stringify(candidates);
        found = next;
        candidates = nextCandidates;
        if (store.profile?.gitlab?.mergeRequestsUrl !== undefined && next.size > 0) await store.applyMergeRequests(next);
        if (changed) onChange();
        return;
      }
    } catch {
      // the next scan tries again
    }
  };

  const known = (branch: string): boolean => [...found.values()].some(list => list.some(item => item.name === branch));

  const switchTo = async (branch: string): Promise<void> => {
    const local = await hasRef(codeRoot, `refs/heads/${branch}`);
    if (!local) {
      try {
        // forced like the default remote refspec: a branch rebased in origin still comes
        await git(codeRoot, ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], FETCH_TIMEOUT_MS);
      } catch (error) {
        throw new HttpError(CONFLICT, `Не удалось получить ветку из origin: ${firstLine(stderrOf(error))}`);
      }
    }
    try {
      await git(codeRoot, local ? ['switch', '--quiet', branch] : ['switch', '--quiet', '--create', branch, '--track', `origin/${branch}`], SWITCH_TIMEOUT_MS);
    } catch (error) {
      const stderr = stderrOf(error);
      const files = filesInTheWay(stderr);
      if (files.length > 0) throw new HttpError(CONFLICT, inTheWayMessage(files));
      const folder = await checkedOutAt(codeRoot, branch).catch(() => null);
      if (folder !== null && folder !== codeRoot) throw new HttpError(CONFLICT, `Ветка открыта в ${folder}`);
      throw new HttpError(CONFLICT, firstLine(stderr));
    }
  };

  return {
    scan: () => {
      scanning ??= scanOnce().finally(() => {
        scanning = null;
      });
      return scanning;
    },
    state,
    checkout: async branch => {
      if (!isBranchName(branch) || !known(branch)) throw new ValidationError(`Ветка не из направлений: ${branch}`);
      if (switching) throw new HttpError(CONFLICT, 'Переход уже идёт');
      switching = true;
      try {
        await switchTo(branch);
      } finally {
        switching = false;
      }
      onChange();
      return state();
    },
  };
}
