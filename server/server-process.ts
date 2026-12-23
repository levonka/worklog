import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { compareVersions, VERSION_PATTERN } from '../shared/model.ts';
import { worklogHealth } from './doctor.ts';
import type { Platform } from './platform.ts';
import { platformOf } from './platform.ts';
import { portOwner } from './port-owner.ts';
import { runtimeNode } from './program-links.ts';

const STOP_WAIT_MS = 10_000;
const POLL_MS = 300;
const VERSION_WAIT_MS = 5_000;

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export async function waitFor(condition: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (await condition()) return true;
    if (Date.now() >= until) return false;
    await sleep(POLL_MS);
  }
}

export async function portFree(port: number): Promise<boolean> {
  return (await worklogHealth(port)) === 'free';
}

function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name);
  } catch {
    // already gone
  }
}

// the server may have shut down idle meanwhile: then its pid is nobody's to signal
export async function stopServer(port: number, pid: number): Promise<void> {
  if (await portFree(port)) return;
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('нет pid сервера');
  signal(pid, 'SIGTERM');
  if (await waitFor(() => portFree(port), STOP_WAIT_MS)) return;
  if ((await worklogHealth(port)) === 'worklog') signal(pid, 'SIGKILL');
  if (!(await waitFor(() => portFree(port), STOP_WAIT_MS))) throw new Error(`порт ${port} занят`);
}

const RUNTIME_PREFIX = 'node-';

/**
 * the Node for a detached helper (update, restart): the running one while its file is there; a launch of another shell version
 * prunes the copy under <home>/runtime that an older server still runs on, then the newest surviving copy; none: the running one, said in the log.
 * A clone passes home = null
 */
export function liveNode(execPath: string, home: string | null, platform: Platform, log: (message: string) => void = message => console.error(message)): string {
  if (home === null || existsSync(execPath)) return execPath;
  const entries = (() => {
    try {
      return readdirSync(path.join(home, 'runtime'), { withFileTypes: true });
    } catch {
      return [];
    }
  })();
  const copies = entries
    .flatMap(entry => (entry.isDirectory() && entry.name.startsWith(RUNTIME_PREFIX) ? [entry.name.slice(RUNTIME_PREFIX.length)] : []))
    .filter(version => VERSION_PATTERN.test(version) && existsSync(runtimeNode(home, version, platform)))
    .sort((a, b) => compareVersions(b, a));
  const [newest] = copies;
  if (newest !== undefined) return runtimeNode(home, newest, platform);
  log(`Node ${execPath} удалён, копии в ${path.join(home, 'runtime')} нет: запуск на нём не удастся`);
  return execPath;
}

/** the server of the clone or program on that Node, detached, its output into server.log of the logs folder; its pid */
export async function startServer(rootDir: string, logsDir: string, env: NodeJS.ProcessEnv, onError: (message: string) => void = () => undefined, nodePath = process.execPath): Promise<number> {
  mkdirSync(logsDir, { recursive: true });
  const out = openSync(path.join(logsDir, 'server.log'), 'a');
  try {
    const child = spawn(nodePath, [path.join(rootDir, 'server', 'main.ts')], { cwd: rootDir, env, detached: true, windowsHide: true, stdio: ['ignore', out, out] });
    // without a listener a failed spawn (node gone after an upgrade) would crash the caller
    child.on('error', error => onError(`Сервер не запустился: ${error.message}`));
    child.unref();
    if (child.pid === undefined) throw new Error('сервер не запустился');
    return child.pid;
  } finally {
    closeSync(out);
  }
}

/** the version the server on the port says it runs; null when it does not say */
async function healthVersion(port: number): Promise<string | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(VERSION_WAIT_MS) });
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null && 'version' in body && typeof body.version === 'string' ? body.version : null;
  } catch {
    return null;
  }
}

// the API answers and so does the window: a build in the wrong place would pass the health check alone.
// With a version, an older server started meanwhile does not count
export function healthy(port: number, timeoutMs: number, version?: string): Promise<boolean> {
  return waitFor(async () => {
    if ((await worklogHealth(port)) !== 'worklog') return false;
    if (version !== undefined && (await healthVersion(port)) !== version) return false;
    const page = await fetch(`http://127.0.0.1:${port}/`).catch(() => null);
    return page?.status === 200;
  }, timeoutMs);
}

/** a window of the program is open on the server, a browser tab does not count; the launch of a program answers for the server itself, this for the window it opened */
export function windowConnected(port: number, timeoutMs: number): Promise<boolean> {
  return waitFor(async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(VERSION_WAIT_MS) });
      const body: unknown = await response.json();
      return typeof body === 'object' && body !== null && 'windows' in body && typeof body.windows === 'number' && body.windows > 0;
    } catch {
      return false;
    }
  }, timeoutMs);
}

/** stops the server on the port if it is `ownPid` or says it is the program's: something else may have taken the port meanwhile */
export async function stopOwnServer(port: number, ownPid: number): Promise<void> {
  const pid = await listenerPid(port);
  if (pid !== null && pid !== ownPid && (await healthVersion(port)) === null) throw new Error(`порт ${port} заняла другая программа`);
  await stopServer(port, pid ?? ownPid);
}

/** pid of whoever listens on the port (lsof, on Windows netstat); null when nobody. The system's own platform: it looks at real processes */
export async function listenerPid(port: number): Promise<number | null> {
  return (await portOwner(platformOf(process.platform), port))?.pid ?? null;
}

/** node server/restart-main.ts [--pid N], detached: it outlives the server it restarts; a program passes its home for the Node fallback */
export function launchRestart(rootDir: string, logsDir: string, platform: Platform, pid?: number, home: string | null = null): void {
  mkdirSync(logsDir, { recursive: true });
  const out = openSync(path.join(logsDir, 'server.log'), 'a');
  try {
    const args = [path.join(rootDir, 'server', 'restart-main.ts'), ...(pid === undefined ? [] : ['--pid', String(pid)])];
    const child = spawn(liveNode(process.execPath, home, platform), args, { cwd: rootDir, env: process.env, detached: true, windowsHide: true, stdio: ['ignore', out, out] });
    child.on('error', error => console.error('Перезапуск не запустился:', error.message));
    if (child.pid === undefined) throw new Error('процесс перезапуска не запустился');
    child.unref();
  } finally {
    closeSync(out);
  }
}
