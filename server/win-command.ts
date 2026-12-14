import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import type { Platform } from './platform.ts';

/** what cmd.exe would expand or treat as syntax even inside quotes */
const CMD_UNSAFE = /["%!^&|<>\r\n]/;
const CMD_SCRIPT = /\.(cmd|bat)$/i;

export interface WinCommand {
  file: string;
  args: string[];
  options: { windowsVerbatimArguments?: boolean; shell?: false };
}

function cmdQuoted(part: string): string {
  if (CMD_UNSAFE.test(part)) throw new Error('Недопустимый символ в аргументе для cmd');
  // a backslash before the closing quote would escape it for the program behind the script
  return `"${part.replace(/(\\+)$/, '$1$1')}"`;
}

/** .cmd/.bat through cmd.exe with every part quoted and checked; anything else as it is, Node quotes it */
export function winCommand(bin: string, args: readonly string[]): WinCommand {
  if (!CMD_SCRIPT.test(bin)) return { file: bin, args: [...args], options: { shell: false } };
  const line = [cmdQuoted(bin), ...args.map(cmdQuoted)].join(' ');
  return { file: 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], options: { windowsVerbatimArguments: true, shell: false } };
}

export function commandFor(platform: Platform, bin: string, args: readonly string[], options: SpawnOptions): { file: string; args: string[]; options: SpawnOptions } {
  if (platform === 'mac') return { file: bin, args: [...args], options };
  const command = winCommand(bin, args);
  return { file: command.file, args: command.args, options: { ...options, ...command.options, windowsHide: true } };
}

/** the one way to start a program the user has: throws before the start when cmd.exe could misread an argument */
export function spawnCommand(platform: Platform, bin: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  const command = commandFor(platform, bin, args, options);
  return spawn(command.file, command.args, command.options);
}

/** killing cmd.exe leaves the program it started running, so Windows stops the whole tree */
export function treeKill(platform: Platform, pid: number): { bin: string; args: string[] } | null {
  return platform === 'win' ? { bin: 'taskkill.exe', args: ['/pid', String(pid), '/T', '/F'] } : null;
}

export function killCommand(platform: Platform, child: ChildProcess): void {
  const tree = child.pid === undefined ? null : treeKill(platform, child.pid);
  if (tree === null) {
    child.kill('SIGKILL');
    return;
  }
  spawnCommand(platform, tree.bin, tree.args, { stdio: 'ignore' }).on('error', () => child.kill('SIGKILL'));
}

export type ProgramRun = (bin: string, args: readonly string[]) => Promise<{ code: number | null; stdout: Buffer }>;

const FIND_TIMEOUT_MS = 10_000;

export function systemRun(platform: Platform): ProgramRun {
  return (bin, args) =>
    new Promise(resolve => {
      const chunks: Buffer[] = [];
      let child: ChildProcess;
      try {
        child = spawnCommand(platform, bin, args, { stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        resolve({ code: null, stdout: Buffer.alloc(0) });
        return;
      }
      const timer = setTimeout(() => killCommand(platform, child), FIND_TIMEOUT_MS);
      child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk));
      child.on('error', () => {
        clearTimeout(timer);
        resolve({ code: null, stdout: Buffer.alloc(0) });
      });
      child.on('close', code => {
        clearTimeout(timer);
        resolve({ code, stdout: Buffer.concat(chunks) });
      });
    });
}

/** console programs write in the console's code page when it is not UTF-8: 866 on a Russian Windows */
function consoleText(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('ibm866').decode(bytes);
  }
}

const WIN_RUNNABLE = ['.exe', '.cmd', '.bat'] as const;

/** a program by name the way the user's own shell finds it; null when not found */
export async function findProgram(platform: Platform, name: string, run: ProgramRun = systemRun(platform)): Promise<string | null> {
  if (platform === 'win') {
    const { code, stdout } = await run('where.exe', [name]);
    if (code !== 0) return null;
    const lines = consoleText(stdout).split(/\r?\n/).map(line => line.trim()).filter(line => line !== '');
    for (const ext of WIN_RUNNABLE) {
      const found = lines.find(line => line.toLowerCase().endsWith(ext));
      if (found !== undefined) return found;
    }
    return null;
  }
  const { code, stdout } = await run('/bin/zsh', ['-lc', 'command -v "$1"', 'zsh', name]);
  if (code !== 0) return null;
  const found = stdout.toString('utf8').trim().split('\n')[0];
  if (!found.startsWith('/')) return null;
  try {
    return await realpath(found);
  } catch {
    return null;
  }
}
