// node server/update-main.ts --pid <server pid> --started-at <ISO> — started by the server, detached, on «Обновить Worklog».
// Only static imports: everything is loaded before `git pull`, so the files it rewrites do not change this run.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import type { UpdateRun } from '../shared/model.ts';
import { DATA_DIR, LOGS_DIR, PORT, PROFILE_PATH, ROOT_DIR, UPDATE_RUN_FILE } from './config.ts';
import { writeJsonAtomic } from './fs-utils.ts';
import { healthy as healthyOn, portFree as portIsFree, startServer as startServerIn, stopServer as stopServerOn } from './server-process.ts';
import { gitBatchEnv, gitIn } from './update-check.ts';
import { runUpdate } from './update-run.ts';

const run = promisify(execFile);
const OUTPUT_LIMIT = 64 * 1024 * 1024;
// each step well under any wait of the window; a hung npm fails the update instead of stalling it
const NPM_TIMEOUT_MS = 10 * 60_000;
const CLI_TIMEOUT_MS = 2 * 60_000;

const { values } = parseArgs({ options: { pid: { type: 'string' }, 'started-at': { type: 'string' } }, strict: true });
let serverPid = Number(values.pid);
const startedAt = values['started-at'] ?? new Date().toISOString();
const nodeDir = path.dirname(process.execPath);
// npm is a node script next to node; the app may have started with a bare PATH
const env = { ...(await gitBatchEnv(ROOT_DIR)), PATH: `${nodeDir}:${process.env.PATH ?? ''}` };
const log = (message: string): void => console.log(`${new Date().toISOString()} ${message}`);
const writeRun = (next: UpdateRun): Promise<void> => writeJsonAtomic(UPDATE_RUN_FILE, next);

const portFree = (): Promise<boolean> => portIsFree(PORT);
const stopServer = (): Promise<void> => stopServerOn(PORT, serverPid);
const healthy = (timeoutMs: number): Promise<boolean> => healthyOn(PORT, timeoutMs);

async function startServer(): Promise<void> {
  serverPid = await startServerIn(ROOT_DIR, LOGS_DIR, env, log);
}

async function cli(args: string[]): Promise<{ code: number; output: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [path.join(ROOT_DIR, 'cli', 'worklog.ts'), ...args], { cwd: ROOT_DIR, env, timeout: CLI_TIMEOUT_MS });
    return { code: 0, output: `${stdout}${stderr}` };
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'number' ? error.code : 1;
    const output = typeof error === 'object' && error !== null && 'stderr' in error && typeof error.stderr === 'string' ? error.stderr : String(error);
    return { code, output };
  }
}

// first of all: while this process lives the window shows the update as running, however long it takes
await writeRun({ phase: 'running', startedAt, pid: process.pid });

try {
  await runUpdate(
    {
      rootDir: ROOT_DIR,
      logsDir: LOGS_DIR,
      dataDir: DATA_DIR,
      profilePath: PROFILE_PATH,
      git: gitIn(ROOT_DIR),
      dataGit: gitIn(DATA_DIR),
      npm: async args => {
        await run(path.join(nodeDir, 'npm'), args, { cwd: ROOT_DIR, env, maxBuffer: OUTPUT_LIMIT, timeout: NPM_TIMEOUT_MS });
      },
      cli,
      stopServer,
      startServer,
      healthy,
      writeRun,
      now: () => new Date(),
      log,
    },
    startedAt,
  );
} catch (error) {
  // runUpdate keeps its own failures; this is whatever slipped past it
  log(`Обновление прервано: ${error instanceof Error ? error.message : String(error)}`);
  await writeRun({ phase: 'failed', startedAt, finishedAt: new Date().toISOString(), error: 'обновление прервалось' }).catch(() => undefined);
  if (await portFree()) await startServer().catch(() => undefined);
}
