import { execFile } from 'node:child_process';
import type { Platform, WinSystemEnv } from './platform.ts';
import { winSystemBin } from './platform.ts';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type Run = (bin: string, args: string[], cwd?: string) => Promise<RunResult>;

/** a command's end, never a throw: a missing program is code 1 */
export const execRun: Run = (bin, args, cwd) =>
  new Promise(resolve => {
    execFile(bin, args, { cwd, timeout: 10_000, windowsHide: true }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
      resolve({ code, stdout, stderr });
    });
  });

export interface PortOwner {
  pid: number;
  /** the Mac: the full command line; Windows: the image name (empty when tasklist does not say) */
  command: string;
}

function portOf(address: string): number {
  return Number(address.slice(address.lastIndexOf(':') + 1));
}

/**
 * the pid of whoever listens on the port in `netstat -ano` output. A listening row is told by its remote address
 * 0.0.0.0:0 or [::]:0, not by the state word: it is localized
 */
export function parseNetstatOwner(output: string, port: number): number | null {
  for (const line of output.split('\n')) {
    const columns = line.trim().split(/\s+/);
    if (columns.length < 4 || columns[0].toUpperCase() !== 'TCP') continue;
    const [, local, remote] = columns;
    if (remote !== '0.0.0.0:0' && remote !== '[::]:0') continue;
    if (portOf(local) !== port) continue;
    const pid = Number(columns[columns.length - 1]);
    if (Number.isInteger(pid) && pid > 0) return pid;
  }
  return null;
}

/** the image name, the first field of `tasklist /fo csv /nh`; «no tasks» is not csv */
export function parseTasklistName(output: string): string | null {
  const match = /^"([^"]*)"/.exec(output.trimStart());
  return match === null || match[1] === '' ? null : match[1];
}

async function winOwner(port: number, run: Run, env: WinSystemEnv): Promise<PortOwner | null> {
  const netstat = winSystemBin(env, 'netstat');
  let pid: number | null = null;
  for (const protocol of ['tcp', 'tcpv6']) {
    const result = await run(netstat, ['-ano', '-p', protocol]);
    pid = result.code === 0 ? parseNetstatOwner(result.stdout, port) : null;
    if (pid !== null) break;
  }
  if (pid === null) return null;
  const listed = await run(winSystemBin(env, 'tasklist'), ['/fi', `PID eq ${pid}`, '/fo', 'csv', '/nh']);
  return { pid, command: (listed.code === 0 ? parseTasklistName(listed.stdout) : null) ?? '' };
}

async function macOwner(port: number, run: Run): Promise<PortOwner | null> {
  const pid = (await run('lsof', ['-t', `-iTCP:${port}`, '-sTCP:LISTEN'])).stdout.split('\n')[0].trim();
  if (!/^\d+$/.test(pid) || Number(pid) <= 0) return null;
  return { pid: Number(pid), command: (await run('ps', ['-o', 'command=', '-p', pid])).stdout.trim() };
}

/** who listens on the TCP port, null when nobody (or the system does not say) */
export function portOwner(platform: Platform, port: number, run: Run = execRun, env: WinSystemEnv = process.env): Promise<PortOwner | null> {
  return platform === 'win' ? winOwner(port, run, env) : macOwner(port, run);
}
