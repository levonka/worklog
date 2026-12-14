import { execFile, spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { worklogHealth } from './doctor.ts';

const run = promisify(execFile);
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

/** the server of the clone or program on that Node, detached, its output into server.log of the logs folder; its pid */
export async function startServer(rootDir: string, logsDir: string, env: NodeJS.ProcessEnv, onError: (message: string) => void = () => undefined, nodePath = process.execPath): Promise<number> {
  mkdirSync(logsDir, { recursive: true });
  const out = openSync(path.join(logsDir, 'server.log'), 'a');
  try {
    const child = spawn(nodePath, [path.join(rootDir, 'server', 'main.ts')], { cwd: rootDir, env, detached: true, stdio: ['ignore', out, out] });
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

/** pid of whoever listens on the port, via lsof; null when nobody */
export async function listenerPid(port: number): Promise<number | null> {
  try {
    const { stdout } = await run('lsof', ['-t', `-iTCP:${port}`, '-sTCP:LISTEN']);
    const pid = Number(stdout.split('\n')[0].trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** node server/restart-main.ts [--pid N], detached: it outlives the server it restarts */
export function launchRestart(rootDir: string, logsDir: string, pid?: number): void {
  mkdirSync(logsDir, { recursive: true });
  const out = openSync(path.join(logsDir, 'server.log'), 'a');
  try {
    const args = [path.join(rootDir, 'server', 'restart-main.ts'), ...(pid === undefined ? [] : ['--pid', String(pid)])];
    const child = spawn(process.execPath, args, { cwd: rootDir, env: process.env, detached: true, stdio: ['ignore', out, out] });
    child.on('error', error => console.error('Перезапуск не запустился:', error.message));
    if (child.pid === undefined) throw new Error('процесс перезапуска не запустился');
    child.unref();
  } finally {
    closeSync(out);
  }
}
