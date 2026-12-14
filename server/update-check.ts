import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { InstallMode, UpdateCheck, UpdateCheckResult, UpdateFacts } from '../shared/model.ts';
import { updateCheckOf } from '../shared/model.ts';
import { quietGitEnv } from './git-env.ts';

const run = promisify(execFile);
// a fetch that hangs on a dead network must not keep the check, or the update, waiting forever
const GIT_TIMEOUT_MS = 120_000;
// a server started by the update finds its run still going: a commit pushed meanwhile should not wait for the timer
const BUSY_RETRY_MS = 60_000;

export type GitRun = (args: string[]) => Promise<string>;

/** git in that folder, asking nothing: no password prompt, and ssh in batch mode unless the user set up their own ssh command */
export function gitIn(dir: string): GitRun {
  let env: Promise<NodeJS.ProcessEnv> | undefined;
  return async args => {
    env ??= gitBatchEnv(dir);
    const { stdout } = await run('git', ['-C', dir, ...args], { env: await env, timeout: GIT_TIMEOUT_MS, windowsHide: true });
    return stdout;
  };
}

const BATCH_SSH = 'ssh -o BatchMode=yes';

/** the environment for git that asks nothing; also for `profile update`, which fetches the profile over ssh */
export async function gitBatchEnv(dir: string): Promise<NodeJS.ProcessEnv> {
  const env = quietGitEnv();
  if (env.GIT_SSH_COMMAND !== undefined) return env;
  const own = await run('git', ['-C', dir, 'config', '--get', 'core.sshCommand'], { env, windowsHide: true }).then(
    ({ stdout }) => stdout.trim(),
    () => '',
  );
  return own === '' ? { ...env, GIT_SSH_COMMAND: BATCH_SSH } : env;
}

/**
 * the environment of the update and the processes it starts, with npm's node first on PATH.
 * The program runs no git for it: on a mac without developer tools git would ask to install them
 */
export async function updateEnv(mode: InstallMode, dir: string, nodeDir: string): Promise<NodeJS.ProcessEnv> {
  const quiet = quietGitEnv();
  const env = mode === 'program' ? { ...quiet, GIT_SSH_COMMAND: quiet.GIT_SSH_COMMAND ?? BATCH_SSH } : await gitBatchEnv(dir);
  return { ...env, PATH: `${nodeDir}${path.delimiter}${process.env.PATH ?? ''}` };
}

/**
 * The clone against its tracked branch after fetching it; null without a branch to follow or its remote.
 * A failed fetch throws: the check the user asks for tells «could not ask» from «nothing new».
 */
export async function updateFacts(git: GitRun): Promise<UpdateFacts | null> {
  const branch = await git(['symbolic-ref', '--quiet', '--short', 'HEAD']).then(
    out => out.trim(),
    () => '',
  );
  if (branch === '') return null;
  const remote = await git(['config', '--get', `branch.${branch}.remote`]).then(
    out => out.trim(),
    () => '',
  );
  const merge = await git(['config', '--get', `branch.${branch}.merge`]).then(
    out => out.trim(),
    () => '',
  );
  if (remote === '' || merge === '') return null;
  const known = await git(['remote', 'get-url', remote]).then(
    () => true,
    () => false,
  );
  if (!known) return null;
  await git(['fetch', '--quiet', remote, merge]);
  const [counts, status] = await Promise.all([git(['rev-list', '--left-right', '--count', 'HEAD...@{u}']), git(['--no-optional-locks', 'status', '--porcelain'])]);
  const [ahead = 0, behind = 0] = counts.trim().split(/\s+/).map(Number);
  return { ahead, behind, dirty: status.trim() !== '' };
}

/** the short hash of the code the server runs; null outside git */
export function currentVersion(git: GitRun): Promise<string | null> {
  return git(['rev-parse', '--short', 'HEAD']).then(
    out => out.trim() || null,
    () => null,
  );
}

export interface UpdateChecker {
  check(): UpdateCheck;
  /** asks now; checks running at the same time share one */
  refresh(): Promise<UpdateCheckResult>;
  start(): void;
  close(): void;
}

/**
 * The state, the timer and the shared run of a check; `ask` says what the source found and throws when it could not be asked.
 * `busy`: an update is running, and the checks on start and on the timer leave the source alone.
 */
export function createChecker(opts: { ask: () => Promise<UpdateCheck>; intervalMs: number; onChange: () => void; busy?: () => Promise<boolean> }): UpdateChecker {
  let current: UpdateCheck = 'none';
  let running: Promise<UpdateCheckResult> | null = null;
  let timer: NodeJS.Timeout | undefined;
  let retry: NodeJS.Timeout | undefined;

  const ask = async (): Promise<UpdateCheckResult> => {
    let result: UpdateCheckResult;
    try {
      result = await opts.ask();
    } catch (error) {
      console.error('Проверка новой версии:', error instanceof Error ? error.message : error);
      result = 'unreachable';
    }
    const next = result === 'unreachable' ? 'none' : result;
    if (next !== current) {
      current = next;
      opts.onChange();
    }
    return result;
  };

  const refresh = (): Promise<UpdateCheckResult> => {
    running ??= ask().finally(() => {
      running = null;
    });
    return running;
  };

  // git in the clone while the update pulls or resets it could collide on its lock
  const timed = async (): Promise<void> => {
    if ((await opts.busy?.()) === true) {
      clearTimeout(retry);
      retry = setTimeout(() => void timed(), BUSY_RETRY_MS);
      retry.unref();
      return;
    }
    await refresh();
  };

  return {
    check: () => current,
    refresh,
    start() {
      void timed();
      clearInterval(timer);
      timer = setInterval(() => void timed(), opts.intervalMs);
      timer.unref();
    },
    close() {
      clearInterval(timer);
      clearTimeout(retry);
    },
  };
}

/** the clone against its tracked branch */
export function createUpdateChecker(opts: { facts: () => Promise<UpdateFacts | null>; intervalMs: number; onChange: () => void; busy?: () => Promise<boolean> }): UpdateChecker {
  return createChecker({ ...opts, ask: async () => updateCheckOf(await opts.facts()) });
}
