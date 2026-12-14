import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { isFile } from './fs-utils.ts';
import type { Platform, WinSystemEnv } from './platform.ts';
import { winSystemBin } from './platform.ts';

/** what cmd.exe would expand or treat as syntax even inside quotes */
const CMD_UNSAFE = /["%!^&|<>\r\n]/;
const CMD_SCRIPT = /\.(cmd|bat)$/i;

/** an argument cmd.exe could misread: the program is not started */
export class CmdArgumentError extends Error {}

export interface WinCommand {
  file: string;
  args: string[];
  options: { windowsVerbatimArguments?: boolean; shell?: false };
}

/** false: cmd.exe could misread the text even inside quotes */
export function cmdSafe(part: string): boolean {
  return !CMD_UNSAFE.test(part);
}

function cmdQuoted(part: string): string {
  if (!cmdSafe(part)) throw new CmdArgumentError('Недопустимый символ в аргументе для cmd');
  // a backslash before the closing quote would escape it for the program behind the script
  return `"${part.replace(/(\\+)$/, '$1$1')}"`;
}

/** .cmd/.bat through cmd.exe with every part quoted and checked; anything else as it is, Node quotes it */
export function winCommand(bin: string, args: readonly string[], env: WinSystemEnv): WinCommand {
  // Windows drops trailing dots and spaces, so `x.cmd.` is still a script
  if (!CMD_SCRIPT.test(bin.replace(/[. ]+$/, ''))) return { file: bin, args: [...args], options: { shell: false } };
  const line = [cmdQuoted(bin), ...args.map(cmdQuoted)].join(' ');
  return { file: winSystemBin(env, 'cmd'), args: ['/d', '/s', '/c', `"${line}"`], options: { windowsVerbatimArguments: true, shell: false } };
}

/** cmd's `start` opens the program in a new visible console in the folder; every part checked and quoted */
export function cmdStart(cmdBin: string, folder: string, bin: string, args: readonly string[]): WinCommand {
  const line = ['start', '""', '/D', cmdQuoted(folder), cmdQuoted(bin), ...args.map(cmdQuoted)].join(' ');
  return { file: cmdBin, args: ['/d', '/s', '/c', `"${line}"`], options: { windowsVerbatimArguments: true, shell: false } };
}

export function commandFor(platform: Platform, bin: string, args: readonly string[], options: SpawnOptions, env: WinSystemEnv): { file: string; args: string[]; options: SpawnOptions } {
  if (platform === 'mac') return { file: bin, args: [...args], options };
  const command = winCommand(bin, args, env);
  return { file: command.file, args: command.args, options: { ...options, ...command.options, windowsHide: true } };
}

/** the one way to start a program the user has: throws CmdArgumentError before the start when cmd.exe could misread an argument */
export function spawnCommand(platform: Platform, bin: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  const command = commandFor(platform, bin, args, options, process.env);
  return spawn(command.file, command.args, command.options);
}

/** killing cmd.exe leaves the program it started running, so Windows stops the whole tree */
export function treeKill(platform: Platform, pid: number, env: WinSystemEnv): { bin: string; args: string[] } | null {
  return platform === 'win' ? { bin: winSystemBin(env, 'taskkill'), args: ['/pid', String(pid), '/T', '/F'] } : null;
}

export function killCommand(platform: Platform, child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const tree = child.pid === undefined ? null : treeKill(platform, child.pid, process.env);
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

export interface PathEnv {
  Path?: string;
  PATH?: string;
  PATHEXT?: string;
}

const WIN_RUNNABLE = ['.exe', '.cmd', '.bat'] as const;
const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';

/** the program in the PATH folders the way Windows finds it, but never in the current folder; .exe before the scripts */
export async function findOnPath(name: string, env: PathEnv, exists: (file: string) => Promise<boolean>): Promise<string | null> {
  const dirs = (env.Path ?? env.PATH ?? '')
    .split(';')
    .map(dir => dir.replaceAll('"', '').trim())
    .filter(dir => dir !== '');
  const pathExt = (env.PATHEXT || DEFAULT_PATHEXT).split(';').map(ext => ext.trim().toLowerCase());
  const exts = path.win32.extname(name) !== '' ? [''] : pathExt.filter(ext => WIN_RUNNABLE.some(runnable => runnable === ext)).sort((a, b) => Number(b === '.exe') - Number(a === '.exe'));
  for (const ext of exts) {
    for (const dir of dirs) {
      const file = path.win32.join(dir, name + ext);
      if (await exists(file)) return file;
    }
  }
  return null;
}

export interface FindIo {
  run: ProgramRun;
  env: PathEnv;
  isFile: (file: string) => Promise<boolean>;
}

/** a program by name the way the user's own shell finds it; null when not found */
export async function findProgram(platform: Platform, name: string, io: Partial<FindIo> = {}): Promise<string | null> {
  if (platform === 'win') return findOnPath(name, io.env ?? process.env, io.isFile ?? isFile);
  const { code, stdout } = await (io.run ?? systemRun(platform))('/bin/zsh', ['-lc', 'command -v "$1"', 'zsh', name]);
  if (code !== 0) return null;
  const found = stdout.toString('utf8').trim().split('\n')[0];
  if (!found.startsWith('/')) return null;
  try {
    return await realpath(found);
  } catch {
    return null;
  }
}
