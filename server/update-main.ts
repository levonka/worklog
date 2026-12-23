// node server/update-main.ts --pid <server pid> --started-at <ISO> [--shell] — started by the server, detached, on «Обновить Worklog».
// --shell: only puts the program prepared by the last run in place of the old one; the window has agreed to close.
// Only static imports: everything is loaded before `git pull`, so the files it rewrites do not change this run.
// The installed program runs it from app/<current version>, which the update leaves in place.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import type { ReleaseManifest, UpdateRun } from '../shared/model.ts';
import { DATA_DIR, INSTALL_MODE, LOGS_DIR, OPEN_BIN, OSASCRIPT_BIN, PLATFORM, PORT, POWERSHELL_BIN, PROFILE_PATH, PROGRAM_HOME, RELEASES_URL, ROOT_DIR, setting, SHELL_VERSION, UPDATE_RUN_FILE } from './config.ts';
import { readCurrent, versionDir } from './content-dir.ts';
import { writeJsonAtomic } from './fs-utils.ts';
import { programPaths } from './install-mode.ts';
import { installProgramLinksLocked, linkTargets, runtimeNode } from './program-links.ts';
import { fetchLatest, httpText, releaseKeyOf } from './release-check.ts';
import { healthy as healthyOn, portFree as portIsFree, startServer as startServerIn, stopOwnServer, stopServer as stopServerOn, windowConnected } from './server-process.ts';
import { withLaunchLock } from './program-launch.ts';
import { prepareShell, runUpdateWithShell, swapShell } from './shell-swap.ts';
import type { ShellDeps } from './shell-swap.ts';
import { shellSystem } from './shell-system.ts';
import { gitIn, updateEnv } from './update-check.ts';
import { downloadFile, extractTar, runProgramUpdate, sha256File } from './update-program.ts';
import { runUpdate } from './update-run.ts';

const run = promisify(execFile);
const OUTPUT_LIMIT = 64 * 1024 * 1024;
// each step well under any wait of the window; a hung npm fails the update instead of stalling it
const NPM_TIMEOUT_MS = 10 * 60_000;
const CLI_TIMEOUT_MS = 2 * 60_000;

const { values } = parseArgs({ options: { pid: { type: 'string' }, 'started-at': { type: 'string' }, shell: { type: 'boolean', default: false } }, strict: true });
let serverPid = Number(values.pid);
const startedAt = values['started-at'] ?? new Date().toISOString();
const nodeDir = path.dirname(process.execPath);
// npm is a node script next to node; the app may have started with a bare PATH
const env = await updateEnv(INSTALL_MODE, ROOT_DIR, nodeDir);
const log = (message: string): void => console.log(`${new Date().toISOString()} ${message}`);
const writeRun = (next: UpdateRun): Promise<void> => writeJsonAtomic(UPDATE_RUN_FILE, next);

const portFree = (): Promise<boolean> => portIsFree(PORT);
const stopServer = (): Promise<void> => stopServerOn(PORT, serverPid);
const healthy = (timeoutMs: number, version?: string): Promise<boolean> => healthyOn(PORT, timeoutMs, version);

async function startServer(): Promise<void> {
  serverPid = await startServerIn(ROOT_DIR, LOGS_DIR, env, log);
}

async function cli(args: string[], rootDir = ROOT_DIR, cliEnv: NodeJS.ProcessEnv = env): Promise<{ code: number; output: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [path.join(rootDir, 'cli', 'worklog.ts'), ...args], { cwd: rootDir, env: cliEnv, timeout: CLI_TIMEOUT_MS, windowsHide: true });
    return { code: 0, output: `${stdout}${stderr}` };
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'number' ? error.code : 1;
    const output = typeof error === 'object' && error !== null && 'stderr' in error && typeof error.stderr === 'string' ? error.stderr : String(error);
    return { code, output };
  }
}

const program = programPaths(PROGRAM_HOME);
// the new version must find the same folder and shell as this one, whatever told them to it
const programEnv: NodeJS.ProcessEnv = {
  ...env,
  WORKLOG_INSTALL_MODE: 'program',
  WORKLOG_HOME: PROGRAM_HOME,
  ...(SHELL_VERSION === null ? {} : { WORKLOG_SHELL_VERSION: SHELL_VERSION }),
};

/** the environment as the agents' settings see it: the variables, then the env file */
function linksEnv(): NodeJS.ProcessEnv {
  return { ...process.env, WORKLOG_CLAUDE_BIN: setting('WORKLOG_CLAUDE_BIN'), WORKLOG_CODEX_BIN: setting('WORKLOG_CODEX_BIN') };
}

/** the shell's Node copied into the program folder when it is there, else the one running this */
function commandNode(): string {
  const runtime = SHELL_VERSION === null ? null : runtimeNode(PROGRAM_HOME, SHELL_VERSION, PLATFORM);
  return runtime !== null && existsSync(runtime) ? runtime : process.execPath;
}

async function startVersion(version: string): Promise<void> {
  serverPid = await startServerIn(versionDir(program, version), LOGS_DIR, programEnv, log);
}

const shellDeps = (): ShellDeps => ({
  platform: PLATFORM,
  arch: process.arch,
  paths: program,
  dataDir: DATA_DIR,
  download: (url, file) => downloadFile(url, file),
  sha256: sha256File,
  ...shellSystem({ platform: PLATFORM, env: process.env, shellVersion: SHELL_VERSION, openBin: OPEN_BIN, osascriptBin: OSASCRIPT_BIN, powershellBin: POWERSHELL_BIN, logsDir: LOGS_DIR, log }),
  // the server of the new program is not the one that started this process
  locked: fn => withLaunchLock(PROGRAM_HOME, fn),
  stopServer: () => stopOwnServer(PORT, serverPid),
  windowUp: timeoutMs => windowConnected(PORT, timeoutMs),
  writeRun,
  now: () => new Date(),
  log,
});

async function updateProgram(): Promise<void> {
  const key = releaseKeyOf(RELEASES_URL, setting('WORKLOG_RELEASE_PUBLIC_KEY'));
  const deps = shellDeps();
  await runUpdateWithShell(
    {
      latest: () => fetchLatest(httpText, RELEASES_URL, key),
      content: () => readCurrent(program),
      shell: SHELL_VERSION,
      updateContent: updateContent,
      prepare: async manifest => {
        await writeRun({ phase: 'running', startedAt, pid: process.pid, downloading: true });
        await prepareShell(deps, manifest);
      },
      writeRun,
      now: deps.now,
      log,
    },
    startedAt,
  );
}

function updateContent(latest: () => Promise<ReleaseManifest>, writeResult: (run: UpdateRun) => Promise<void>): Promise<UpdateRun> {
  return runProgramUpdate(
    {
      paths: program,
      dataDir: DATA_DIR,
      profilePath: PROFILE_PATH,
      shell: SHELL_VERSION,
      latest,
      download: (url, file) => downloadFile(url, file),
      sha256: sha256File,
      extract: extractTar,
      cli: (version, args) => cli(args, versionDir(program, version), programEnv),
      stopServer,
      portFree,
      startServer: startVersion,
      healthy,
      // a launch deploying meanwhile writes the same command and links: one after the other, a wait past the lock's time only goes to the log
      afterSwitch: async version => installProgramLinksLocked({ platform: PLATFORM, home: PROGRAM_HOME, version, nodePath: commandNode(), shellBin: null, targets: linkTargets(linksEnv(), homedir()), log }),
      writeRun: writeResult,
      now: () => new Date(),
      log,
    },
    startedAt,
  );
}

async function updateClone(): Promise<void> {
  await runUpdate(
    {
      rootDir: ROOT_DIR,
      logsDir: LOGS_DIR,
      dataDir: DATA_DIR,
      profilePath: PROFILE_PATH,
      git: gitIn(ROOT_DIR),
      dataGit: gitIn(DATA_DIR),
      npm: async args => {
        await run(path.join(nodeDir, 'npm'), args, { cwd: ROOT_DIR, env, maxBuffer: OUTPUT_LIMIT, timeout: NPM_TIMEOUT_MS, windowsHide: true });
      },
      cli: args => cli(args),
      stopServer,
      startServer,
      healthy,
      writeRun,
      now: () => new Date(),
      log,
    },
    startedAt,
  );
}

/** whichever version app/current names now, else the one this process came from */
async function startAfterCrash(): Promise<void> {
  if (INSTALL_MODE === 'clone') return startServer();
  const current = await readCurrent(program).catch(() => null);
  if (current === null) serverPid = await startServerIn(ROOT_DIR, LOGS_DIR, programEnv, log);
  else await startVersion(current);
}

// first of all: while this process lives the window shows the update as running, however long it takes
await writeRun({ phase: 'running', startedAt, pid: process.pid, ...(values.shell ? { shell: true } : {}) });

try {
  if (values.shell) await swapShell(shellDeps(), startedAt);
  else await (INSTALL_MODE === 'program' ? updateProgram() : updateClone());
} catch (error) {
  // the update keeps its own failures; this is whatever slipped past it
  log(`Обновление прервано: ${error instanceof Error ? error.message : String(error)}`);
  await writeRun({ phase: 'failed', startedAt, finishedAt: new Date().toISOString(), error: 'обновление прервалось' }).catch(() => undefined);
  if (await portFree()) await startAfterCrash().catch(() => undefined);
}
