import { execFile, spawn } from 'node:child_process';
import { access, readFile, realpath, rename } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { errorMessage, processAlive } from './fs-utils.ts';
import { isRecord } from './guards.ts';
import type { Platform } from './platform.ts';
import type { ShellDeps } from './shell-swap.ts';

const run = promisify(execFile);

/** Worklog.app or Worklog.exe of the program, told by its launcher to the server */
export const SHELL_APP_ENV = 'WORKLOG_SHELL_APP';
/** the id build-launcher.sh gives the program; the clone's app has its own */
const PROGRAM_BUNDLE_ID = 'local.worklog.program';
const MAC_BINARY = '/Contents/MacOS/Worklog';
const CLOSE_WAIT_MS = 15_000;
const TOOL_TIMEOUT_MS = 60_000;
const EXTRACT_TIMEOUT_MS = 5 * 60_000;
const INSTALL_TIMEOUT_MS = 10 * 60_000;
const POLL_MS = 200;

/** no questions, no restart of Windows; the desktop icon stays as the first install left it */
export function installerArgs(logFile: string): string[] {
  return ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', '/FORCECLOSEAPPLICATIONS', `/LOG=${logFile}`];
}

/** the user's processes as `ps -xo pid=,comm=` prints them: comm is the full path of the binary */
export function parseProcesses(output: string): { pid: number; bin: string }[] {
  return output.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line);
    return match === null ? [] : [{ pid: Number(match[1]), bin: match[2] ?? '' }];
  });
}

async function processes(): Promise<{ pid: number; bin: string }[]> {
  // a server started from a window has no language set, and ps then spells out every non-English letter as a code
  return parseProcesses((await run('/bin/ps', ['-xo', 'pid=,comm='], { env: { ...process.env, LC_ALL: 'en_US.UTF-8' }, timeout: TOOL_TIMEOUT_MS, windowsHide: true })).stdout);
}

/** the window of the program; `all` — whatever runs from it, except this process */
async function macPids(app: string, all: boolean): Promise<number[]> {
  const places = new Set([app, await realpath(app).catch(() => app)].map(place => place.normalize()));
  const ours = (bin: string): boolean => [...places].some(place => (all ? bin.startsWith(`${place}/Contents/`) : bin === `${place}${MAC_BINARY}`));
  return (await processes()).filter(item => item.pid !== process.pid && ours(item.bin.normalize())).map(item => item.pid);
}

async function plistValue(app: string, key: string): Promise<string | null> {
  return run('/usr/bin/plutil', ['-extract', key, 'raw', path.join(app, 'Contents', 'Info.plist')], { timeout: TOOL_TIMEOUT_MS, windowsHide: true }).then(
    ({ stdout }) => stdout.trim(),
    () => null,
  );
}

/** Worklog.app is whole, is the program and is of that version */
export async function verifyMacProgram(app: string, version: string): Promise<void> {
  await run('/usr/bin/codesign', ['--verify', '--strict', app], { timeout: TOOL_TIMEOUT_MS, windowsHide: true });
  const [id, found] = await Promise.all([plistValue(app, 'CFBundleIdentifier'), plistValue(app, 'WorklogShellVersion')]);
  if (id !== PROGRAM_BUNDLE_ID) throw new Error(`чужая программа ${id ?? 'без идентификатора'}`);
  if (found !== version) throw new Error(`версия ${found ?? 'без номера'} вместо ${version}`);
}

async function gone(pids: number[]): Promise<boolean> {
  const until = Date.now() + CLOSE_WAIT_MS;
  while (pids.some(processAlive)) {
    if (Date.now() >= until) return false;
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
  return true;
}

// the ordinary «Завершить», which needs no permission to control another program
const QUIT = (pid: number): string => `ObjC.import('AppKit'); const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}); if (!app.isNil()) app.terminate;`;

// by path: worklog.exe of the command line has the same process name; the path comes in the environment, so nothing in it is code
const WIN_WINDOWS = `$ErrorActionPreference = 'Stop'; function Find-Open { @(Get-Process -Name Worklog -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:WORKLOG_CLOSE_APP }) }`;
const WIN_CLOSE = `${WIN_WINDOWS}; $all = Find-Open; foreach ($one in $all) { [void]$one.CloseMainWindow() }; foreach ($one in $all) { [void]$one.WaitForExit(${CLOSE_WAIT_MS}) }; if (@(Find-Open).Count -gt 0) { exit 1 }; exit 0`;
// all that runs from the folder of the program: the launcher's node.exe has no window, and the installer cannot replace a running file
const WIN_END = `$ErrorActionPreference = 'Stop'; function Find-Open { @(Get-Process | Where-Object { $_.Id -ne $env:WORKLOG_CLOSE_KEEP -and $_.Path -and $_.Path.StartsWith($env:WORKLOG_CLOSE_DIR, [StringComparison]::OrdinalIgnoreCase) }) }; foreach ($one in Find-Open) { try { $one.Kill(); [void]$one.WaitForExit(${CLOSE_WAIT_MS}) } catch { } }; if (@(Find-Open).Count -gt 0) { exit 1 }; exit 0`;

export interface ShellSystemOptions {
  platform: Platform;
  env: NodeJS.ProcessEnv;
  shellVersion: string | null;
  openBin: string;
  osascriptBin: string;
  powershellBin: string;
  logsDir: string;
  log(message: string): void;
}

/** the real program on this computer: finding, closing, replacing and opening it */
export function shellSystem(opts: ShellSystemOptions): Pick<ShellDeps, 'app' | 'installed' | 'intact' | 'extract' | 'verify' | 'restore' | 'closeWindow' | 'install' | 'open'> {
  const { platform, env, log } = opts;

  const installedWin = (app: string): Promise<string | null> =>
    readFile(path.join(path.dirname(app), 'content', 'package.json'), 'utf8').then(
      text => {
        const pkg: unknown = JSON.parse(text);
        return isRecord(pkg) && typeof pkg.version === 'string' ? pkg.version : null;
      },
      () => null,
    );

  const macApp = async (): Promise<string | null> => {
    // a server started by an update from a version that did not tell: the open window of the same version
    for (const { bin } of await processes()) {
      if (!bin.endsWith(MAC_BINARY)) continue;
      const app = bin.slice(0, -MAC_BINARY.length);
      if ((await plistValue(app, 'CFBundleIdentifier')) === PROGRAM_BUNDLE_ID && (await plistValue(app, 'WorklogShellVersion')) === opts.shellVersion) return app;
    }
    return null;
  };

  const closeMac = async (app: string, force: boolean): Promise<boolean> => {
    const pids = await macPids(app, force);
    for (const pid of pids) {
      if (force) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // it has ended by itself
        }
      }
      else await run(opts.osascriptBin, ['-l', 'JavaScript', '-e', QUIT(pid)], { timeout: TOOL_TIMEOUT_MS, windowsHide: true });
    }
    return gone(pids);
  };

  const closeWin = (app: string, force: boolean): Promise<boolean> =>
    run(opts.powershellBin, ['-NoProfile', '-NonInteractive', '-Command', force ? WIN_END : WIN_CLOSE], {
      env: { ...env, WORKLOG_CLOSE_APP: app, WORKLOG_CLOSE_DIR: `${path.dirname(app)}${path.sep}`, WORKLOG_CLOSE_KEEP: String(process.pid) },
      timeout: TOOL_TIMEOUT_MS,
      windowsHide: true,
    }).then(
      () => true,
      error => {
        log(`Окно не закрылось: ${errorMessage(error)}`);
        return false;
      },
    );

  const openWin = (app: string): Promise<void> =>
    new Promise((resolve, reject) => {
      const clean: NodeJS.ProcessEnv = { ...env };
      // about the old program: the new one tells its server itself
      for (const name of ['WORKLOG_SHELL_VERSION', 'WORKLOG_INSTALL_MODE', SHELL_APP_ENV]) delete clean[name];
      const child = spawn(app, [], { cwd: path.dirname(app), env: clean, detached: true, stdio: 'ignore' });
      child.on('error', reject);
      child.on('spawn', () => {
        child.unref();
        resolve();
      });
    });

  return {
    app: async () => {
      const told = env[SHELL_APP_ENV] || (platform === 'win' && env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Programs', 'Worklog', 'Worklog.exe') : null);
      if (told === null) return macApp();
      return access(told).then(
        () => told,
        () => null,
      );
    },
    installed: app => (platform === 'win' ? installedWin(app) : plistValue(app, 'WorklogShellVersion')),
    intact: app =>
      Promise.all([path.join('content', 'package.json'), path.join('node', 'node.exe')].map(file => access(path.join(path.dirname(app), file)))).then(
        () => true,
        () => false,
      ),
    extract: async (archive, dir) => void (await run('/usr/bin/ditto', ['-x', '-k', archive, dir], { timeout: EXTRACT_TIMEOUT_MS, windowsHide: true })),
    verify: verifyMacProgram,
    restore: rename,
    closeWindow: (app, force) => (platform === 'win' ? closeWin(app, force) : closeMac(app, force)),
    install: async installer => void (await run(installer, installerArgs(path.join(opts.logsDir, 'install.log')), { timeout: INSTALL_TIMEOUT_MS, windowsHide: true })),
    open: async app => (platform === 'win' ? openWin(app) : void (await run(opts.openBin, [app], { timeout: TOOL_TIMEOUT_MS }))),
  };
}
