import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, copyFile, cp, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import type * as fsPromises from 'node:fs/promises';
import path from 'node:path';
import type { InstallMode } from '../shared/model.ts';
import { VERSION_PATTERN, WORKLOG_CLI } from '../shared/model.ts';
import { errorMessage, isErrorCode, renameWithRetry } from './fs-utils.ts';
import type { Platform } from './platform.ts';
import { samePath, winSystemBin } from './platform.ts';
import { withLaunchLock } from './program-launch.ts';
import { spawnCommand } from './win-command.ts';

/** where the program puts its links: the folder of the `worklog` command and the skills folder of each coding agent on the machine */
export interface LinkTargets {
  binDir: string;
  skillDirs: string[];
}

/** the same rules as scripts/install-skills.sh: an agent's folder only for an agent that is there */
export function linkTargets(env: NodeJS.ProcessEnv, home: string): LinkTargets {
  const skillDirs: string[] = [];
  if (env.CLAUDE_SKILLS_DIR || env.WORKLOG_CLAUDE_BIN || existsSync(path.join(home, '.claude'))) skillDirs.push(env.CLAUDE_SKILLS_DIR || path.join(home, '.claude', 'skills'));
  if (env.CODEX_SKILLS_DIR || env.WORKLOG_CODEX_BIN || existsSync(env.CODEX_HOME || path.join(home, '.codex'))) skillDirs.push(env.CODEX_SKILLS_DIR || path.join(home, '.agents', 'skills'));
  return { binDir: env.WORKLOG_BIN_DIR || path.join(home, '.local', 'bin'), skillDirs };
}

/** the file operations on the command and the links; tests record them */
export type LinkFs = Pick<typeof fsPromises, 'symlink' | 'rm' | 'readlink' | 'realpath' | 'lstat' | 'stat' | 'readFile' | 'writeFile' | 'copyFile' | 'rename' | 'readdir'>;

const NODE_FS: LinkFs = { symlink, rm, readlink, realpath, lstat, stat, readFile, writeFile, copyFile, rename, readdir };

export type PowerShellRun = (bin: string, args: readonly string[], env: NodeJS.ProcessEnv) => Promise<{ code: number | null; stdout: string; stderr: string }>;

export interface ProgramLinksOptions {
  platform: Platform;
  home: string;
  /** the version in app/ whose skills are put in place */
  version: string;
  /** the Node that runs the program */
  nodePath: string;
  targets: LinkTargets;
  log(message: string): void;
  fs?: LinkFs;
  /** Windows: the PowerShell that adds the command's folder to the user's PATH */
  runPowerShell?: PowerShellRun;
  /** Windows: the shell's bin folder with worklog.exe and worklog-secrets.exe; undefined: a launch was given none (said in the log); null: an update, there is no shell */
  shellBin?: string | null;
}

/** a path for inside double quotes of a sh script: nothing in it is read as code */
function escaped(value: string): string {
  return value.replace(/[\\"$`]/g, '\\$&');
}

function quoted(value: string): string {
  return `"${escaped(value)}"`;
}

async function present(file: string): Promise<boolean> {
  return lstat(file).then(
    () => true,
    () => false,
  );
}

/** app/<version>/skills copied to <home>/skills through a sibling folder: the links never meet a half-copied one */
async function copySkills(home: string, version: string): Promise<void> {
  const target = path.join(home, 'skills');
  const suffix = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const fresh = `${target}.new-${suffix}`;
  const old = `${target}.old-${suffix}`;
  try {
    // what an interrupted copy left behind
    for (const entry of await readdir(home).catch(() => [])) {
      if (entry.startsWith('skills.new-') || entry.startsWith('skills.old-')) await rm(path.join(home, entry), { recursive: true, force: true });
    }
    await mkdir(fresh, { recursive: true });
    await cp(path.join(home, 'app', version, 'skills'), fresh, { recursive: true }).catch(error => {
      // a version without skills leaves the copy empty
      if (!isErrorCode(error, 'ENOENT')) throw error;
    });
    const replaced = await present(target);
    if (replaced) await renameWithRetry(target, old);
    try {
      await renameWithRetry(fresh, target);
    } catch (error) {
      if (replaced) await renameWithRetry(old, target).catch(() => undefined);
      throw error;
    }
    await rm(old, { recursive: true, force: true });
  } finally {
    await rm(fresh, { recursive: true, force: true });
  }
}

/** where Node lies inside its copy runtime/node-<version> */
const RUNTIME_NODE: Record<Platform, readonly string[]> = { mac: ['bin', 'node'], win: ['node.exe'] };

/** the Node the program's command runs: the copy of the shell's own Node, which stays where it is whatever happens to the .app */
export function runtimeNode(home: string, shellVersion: string, platform: Platform): string {
  return path.join(home, 'runtime', `node-${shellVersion}`, ...RUNTIME_NODE[platform]);
}

/** runtime/node-<version> of a Node inside it */
function runtimeDirOf(nodePath: string, platform: Platform): string {
  return RUNTIME_NODE[platform].reduce(dir => path.dirname(dir), nodePath);
}

/**
 * copies the running Node to runtimeNode(…), once; the other copies stay until the command runs this one.
 * Returns the Node to use: the copy, or the running one when the copy cannot be made (said in the log)
 */
export async function ensureRuntime(home: string, shellVersion: string, platform: Platform, nodePath: string, log: (message: string) => void): Promise<string> {
  if (!VERSION_PATTERN.test(shellVersion)) return nodePath;
  const target = runtimeNode(home, shellVersion, platform);
  if (await present(target)) return target;
  const runtime = path.join(home, 'runtime');
  const dir = runtimeDirOf(target, platform);
  const staging = path.join(runtime, `.node-${shellVersion}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
  const staged = path.join(staging, ...RUNTIME_NODE[platform]);
  try {
    await mkdir(path.dirname(staged), { recursive: true });
    await copyFile(nodePath, staged);
    await chmod(staged, 0o755);
    await rm(dir, { recursive: true, force: true });
    await renameWithRetry(staging, dir);
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    log(`Node не скопирован в ${runtime}: ${errorMessage(error)}`);
    return nodePath;
  }
  return target;
}

/** what an interrupted copy left in runtime/, and the copies of Node other than the one the command runs; a command on another Node keeps them all */
async function pruneRuntimes(home: string, nodePath: string, platform: Platform): Promise<void> {
  const runtime = path.join(home, 'runtime');
  const dir = runtimeDirOf(nodePath, platform);
  const keep = path.dirname(dir) === runtime ? path.basename(dir) : null;
  for (const entry of await readdir(runtime).catch(() => [])) {
    const leftover = entry.startsWith('.node-') && entry.includes('.tmp-');
    const other = keep !== null && entry.startsWith('node-') && entry !== keep;
    if (leftover || other) await rm(path.join(runtime, entry), { recursive: true, force: true });
  }
}

/** bin/worklog: runs the cli of whichever version app/current names at that moment, so an update needs no new link */
async function writeCommand(home: string, nodePath: string): Promise<string> {
  const file = path.join(home, 'bin', 'worklog');
  const current = `${escaped(home)}/app/current`;
  const text = [
    '#!/bin/sh',
    `version=$(cat "${current}" 2>/dev/null)`,
    'if [ -z "$version" ]; then',
    `  echo "Worklog: нет версии в ${current} — запустите программу Worklog" >&2`,
    '  exit 1',
    'fi',
    `WORKLOG_INSTALL_MODE=program WORKLOG_HOME=${quoted(home)} exec ${quoted(nodePath)} "${escaped(home)}/app/$version/cli/worklog.ts" "$@"`,
    '',
  ].join('\n');
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await writeFile(tmp, text);
    await chmod(tmp, 0o755);
    await renameWithRetry(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
  return file;
}

const CLI_EXE = 'worklog.exe';
const SECRETS_EXE = 'worklog-secrets.exe';
const POINTER_NAME = 'worklog-program.txt';
const OLD_CMD_NAME = 'worklog.cmd';
const OLD_CMD_MARKER = 'rem worklog-program ';
const WRAPPER_NAME = 'worklog';
const WRAPPER_MARKER = '# worklog-program ';
/** a replaced exe that may still run: removed at a later install */
const OLD_SUFFIX = '.old-';

/** what the agent's terminal calls to close its run: on Windows the program's own worklog.exe, the PATH of a running server may not have its folder yet */
export function agentCliCommand(platform: Platform, mode: InstallMode, home: string): string {
  if (platform === 'mac') return WORKLOG_CLI;
  return mode === 'program' ? path.win32.join(home, 'bin', CLI_EXE) : 'worklog';
}

/** the folder whose program wrote this worklog.cmd of the earlier command (its second line); null: not one of Worklog's */
export function oldCommandHome(text: string): string | null {
  const marker = text.split(/\r?\n/)[1];
  return marker?.startsWith(OLD_CMD_MARKER) ? marker.slice(OLD_CMD_MARKER.length) : null;
}

/** worklog-program.txt beside a worklog.exe, as ProgramPointer of the shim writes and reads it: UTF-8 without BOM, CRLF */
export function formatPointer(home: string, nodePath: string): string {
  for (const value of [home, nodePath]) if (value.trim() === '' || /[\r\n]/.test(value)) throw new Error(`путь «${value}» пустой или с переводом строки — указатель для worklog.exe не записан`);
  return `home=${home}\r\nnode=${nodePath}\r\n`;
}

/** the program folder a worklog-program.txt names; null: no home= and node= lines with a value */
export function pointerHome(text: string): string | null {
  let home: string | null = null;
  let node: string | null = null;
  for (const raw of text.replace(/^\uFEFF/, '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('home=')) home = line.slice('home='.length);
    else if (line.startsWith('node=')) node = line.slice('node='.length);
  }
  return home === null || node === null || home.trim() === '' || node.trim() === '' ? null : home;
}

/**
 * the extensionless `worklog` Git Bash finds before worklog.exe: MSYS would turn every argument starting with / into a Windows path.
 * LF only, the second line names the program folder
 */
export function formatBashWrapper(home: string): string {
  if (home.trim() === '' || /[\r\n]/.test(home)) throw new Error(`путь «${home}» пустой или с переводом строки — обёртка для Git Bash не записана`);
  return ['#!/bin/sh', `${WRAPPER_MARKER}${home}`, `MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' exec "$(dirname "$0")/${CLI_EXE}" "$@"`, ''].join('\n');
}

/** the program folder whose wrapper this is (its second line); null: not one of Worklog's */
export function wrapperHome(text: string): string | null {
  const lines = text.split(/\r?\n/);
  const marker = lines[0] === '#!/bin/sh' ? lines[1] : undefined;
  const home = marker?.startsWith(WRAPPER_MARKER) ? marker.slice(WRAPPER_MARKER.length) : '';
  return home.trim() === '' ? null : home;
}

/** writes the file through a temp one unless it already says that */
async function writeIfChanged(file: string, text: string, fs: LinkFs): Promise<void> {
  if ((await fs.readFile(file, 'utf8').catch(() => null)) === text) return;
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await fs.writeFile(tmp, text);
    await renameWithRetry(tmp, file, { rename: fs.rename });
  } catch (error) {
    await fs.rm(tmp, { force: true });
    throw error;
  }
}

/**
 * puts the bytes of `source` at `target` unless they are there already. A running exe cannot be written over or removed on Windows, only renamed:
 * the one there goes to <name>.old-<time> first, removed by a later install. A failed rename leaves it, said in the log
 */
async function putProgramFile(source: string, target: string, fs: LinkFs, log: (message: string) => void): Promise<void> {
  const fresh = await fs.readFile(source);
  const there = await fs.readFile(target).catch(error => {
    if (isErrorCode(error, 'ENOENT')) return null;
    throw error;
  });
  if (there !== null && there.equals(fresh)) return;
  const tmp = `${target}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await fs.copyFile(source, tmp);
    const old = there === null ? null : `${target}${OLD_SUFFIX}${Date.now()}`;
    if (old !== null) {
      try {
        await renameWithRetry(target, old, { rename: fs.rename });
      } catch (error) {
        log(`${target}: не заменён, прежний остаётся (${errorMessage(error)})`);
        return;
      }
    }
    try {
      await renameWithRetry(tmp, target, { rename: fs.rename });
    } catch (error) {
      if (old !== null) await renameWithRetry(old, target, { rename: fs.rename }).catch(() => undefined);
      throw error;
    }
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}

/** the exes left by an earlier replacement, now that they may have ended, and by an interrupted copy; one still running stays till the next time */
async function removeOldPrograms(dir: string, names: readonly string[], fs: LinkFs, log: (message: string) => void): Promise<void> {
  for (const entry of await fs.readdir(dir).catch(() => [])) {
    if (!names.some(name => entry.startsWith(`${name}${OLD_SUFFIX}`) || entry.startsWith(`${name}.tmp-`))) continue;
    await fs.rm(path.join(dir, entry), { force: true }).catch(error => log(`${path.join(dir, entry)}: не удалён (${errorMessage(error)})`));
  }
}

function fileThere(file: string, fs: LinkFs): Promise<boolean> {
  return fs.stat(file).then(
    info => info.isFile(),
    () => false,
  );
}

async function programAlive(home: string, fs: LinkFs): Promise<boolean> {
  return fs.stat(path.join(home, 'app', 'current')).then(
    () => true,
    () => false,
  );
}

/** the worklog.cmd of the earlier command, ours or of a program folder that is gone; someone else's stays */
async function removeOldCommand(dir: string, home: string, fs: LinkFs, log: (message: string) => void): Promise<void> {
  const file = path.join(dir, OLD_CMD_NAME);
  const info = await fs.lstat(file).catch(() => null);
  if (info === null || !info.isFile()) return;
  const owner = oldCommandHome(await fs.readFile(file, 'utf8'));
  if (owner === null) return;
  if (!samePath('win', owner, home) && (await programAlive(owner, fs))) return;
  await fs.rm(file, { force: true });
  log(`${file}: убран, команда теперь ${CLI_EXE}`);
}

/** the shell's worklog.exe and worklog-secrets.exe into <home>\bin; without them the copies there stay as they are */
async function copyShellPrograms(shellBin: string | null | undefined, bin: string, fs: LinkFs, log: (message: string) => void): Promise<void> {
  if (shellBin === null) return;
  const stale = `${CLI_EXE} и ${SECRETS_EXE} не обновлены`;
  if (shellBin === undefined) {
    log(`Папка оболочки: не передана — ${stale}`);
    return;
  }
  const source = path.join(shellBin, CLI_EXE);
  if (!(await fileThere(source, fs))) {
    log(`Папка оболочки: нет ${source} — ${stale}`);
    return;
  }
  await putProgramFile(source, path.join(bin, CLI_EXE), fs, log);
  await putProgramFile(path.join(shellBin, SECRETS_EXE), path.join(bin, SECRETS_EXE), fs, log);
}

/**
 * worklog.exe and its pointer in the folder on PATH: a copy, not a link, a file link on Windows needs the developer mode.
 * Whose it is says the pointer: ours or of a program folder without app\current is replaced, as a dead link on the Mac;
 * one of another living program folder or without a pointer stays. false: the one there stays
 */
async function putCommandCopy(binDir: string, bin: string, pointer: string, home: string, fs: LinkFs, log: (message: string) => void): Promise<boolean> {
  const source = path.join(bin, CLI_EXE);
  if (!(await fileThere(source, fs))) throw new Error(`нет ${source}`);
  const exe = path.join(binDir, CLI_EXE);
  const info = await fs.lstat(exe).catch(() => null);
  if (info !== null) {
    const text = info.isFile() ? await fs.readFile(path.join(binDir, POINTER_NAME), 'utf8').catch(() => null) : null;
    const owner = text === null ? null : pointerHome(text);
    if (owner === null) {
      log(`${CLI_EXE}: оставляю, в ${binDir} уже есть ${CLI_EXE} не из Worklog`);
      return false;
    }
    if (!samePath('win', owner, home)) {
      if (await programAlive(owner, fs)) {
        log(`${CLI_EXE}: оставляю, он запускает Worklog из ${owner}`);
        return false;
      }
      log(`${CLI_EXE}: заменяю устаревшую команду из ${owner}`);
    }
  }
  await removeOldPrograms(binDir, [CLI_EXE], fs, log);
  // the pointer first: an exe of either side reads the same format
  await writeIfChanged(path.join(binDir, POINTER_NAME), pointer, fs);
  await putProgramFile(source, exe, fs, log);
  return true;
}

/** the Git Bash wrapper beside our worklog.exe in the folder on PATH; whose it is says its second line, by the rules of the exe and its pointer */
async function putBashWrapper(binDir: string, home: string, fs: LinkFs, log: (message: string) => void): Promise<void> {
  const file = path.join(binDir, WRAPPER_NAME);
  const info = await fs.lstat(file).catch(() => null);
  if (info !== null) {
    const owner = info.isFile() ? wrapperHome(await fs.readFile(file, 'utf8')) : null;
    if (owner === null) {
      log(`${WRAPPER_NAME}: оставляю, в ${binDir} уже есть ${WRAPPER_NAME} не из Worklog`);
      return;
    }
    if (!samePath('win', owner, home)) {
      if (await programAlive(owner, fs)) {
        log(`${WRAPPER_NAME}: оставляю, он запускает Worklog из ${owner}`);
        return;
      }
      log(`${WRAPPER_NAME}: заменяю устаревшую команду из ${owner}`);
    }
  }
  await writeIfChanged(file, formatBashWrapper(home), fs);
}

/**
 * checks the user's Path and adds $env:WORKLOG_ADD_PATH only when it is not there; never setx, which cuts the value to 1024 characters.
 * The raw registry value and its kind are kept, so %VAR% entries stay unexpanded; the last line tells running programs about the change
 */
const ADD_USER_PATH_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$dir = $env:WORKLOG_ADD_PATH',
  "$norm = { param($p) $p.Trim().TrimEnd('\\').ToLowerInvariant() }",
  '$want = & $norm $dir',
  "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)",
  "if ($null -eq $key) { throw 'HKCU\\Environment cannot be opened for writing' }",
  "$raw = $key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
  "if ($null -eq $raw) { $raw = '' }",
  '$kind = [Microsoft.Win32.RegistryValueKind]::ExpandString',
  "if ($key.GetValueNames() -contains 'Path') { $kind = $key.GetValueKind('Path') }",
  "foreach ($part in $raw.Split(';')) { if (((& $norm $part) -eq $want) -or ((& $norm ([Environment]::ExpandEnvironmentVariables($part))) -eq $want)) { 'present'; exit 0 } }",
  "if ($raw -eq '' -or $raw.EndsWith(';')) { $next = $raw + $dir } else { $next = $raw + ';' + $dir }",
  "$key.SetValue('Path', $next, $kind)",
  "[Environment]::SetEnvironmentVariable('WORKLOG_PATH_REFRESH', $null, 'User')",
  "'added'",
].join('; ');

const POWERSHELL_TIMEOUT_MS = 30_000;

const systemPowerShell: PowerShellRun = (bin, args, env) =>
  new Promise((resolve, reject) => {
    const child = spawnCommand('win', bin, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    // not the option of spawn: its timer outlives a failed start and holds the process for the whole time
    const timer = setTimeout(() => child.kill(), POWERSHELL_TIMEOUT_MS);
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });

/** the folder into the user's PATH, passed to PowerShell only in its environment; 'present': it was there */
async function addUserPath(dir: string, run: PowerShellRun, env: NodeJS.ProcessEnv): Promise<'added' | 'present'> {
  const result = await run(winSystemBin(env, 'powershell'), ['-NoProfile', '-NonInteractive', '-Command', ADD_USER_PATH_SCRIPT], { ...env, WORKLOG_ADD_PATH: dir });
  const answer = result.stdout.trim();
  if (result.code === 0 && (answer === 'added' || answer === 'present')) return answer;
  const reason = result.stderr.trim().split(/\r?\n/)[0] ?? '';
  throw new Error(`PowerShell закончил с кодом ${result.code ?? 'нет'}${reason === '' ? '' : `: ${reason}`}`);
}

/** where a link leads, as an absolute path */
async function leadsTo(link: string, fs: LinkFs): Promise<string> {
  return path.resolve(path.dirname(link), await fs.readlink(link));
}

/** the file, with every link on its way followed, lies in the program folder */
async function inside(file: string, dir: string, realDir: string, fs: LinkFs): Promise<boolean> {
  const real = await fs.realpath(file).catch(() => null);
  if (real === null) return false;
  const within = (root: string): boolean => real === root || real.startsWith(`${root}${path.sep}`);
  return within(dir) || within(realDir);
}

interface LinkPlace {
  home: string;
  realHome: string;
  platform: Platform;
  fs: LinkFs;
  log(message: string): void;
}

/**
 * <link> → <source>, unless something else sits there: a link into a living folder (a clone) or a foreign file stays and is said so in the log;
 * nothing, a link of the program folder and a dead link are replaced. On Windows a junction (a folder link needs no developer mode):
 * ours is removed and made anew, never renamed over
 */
async function putLink(link: string, source: string, place: LinkPlace): Promise<void> {
  const { home, realHome, fs, log } = place;
  const name = path.basename(link);
  const info = await fs.lstat(link).catch(() => null);
  if (info !== null && !info.isSymbolicLink()) {
    log(`${name}: оставляю, в ${path.dirname(link)} уже есть ${name} не из Worklog`);
    return;
  }
  if (info !== null) {
    const leads = await leadsTo(link, fs);
    if (leads === source) return;
    const alive = await fs.stat(link).then(
      () => true,
      () => false,
    );
    if (alive && !(await inside(leads, home, realHome, fs))) {
      log(`${name}: оставляю, уже ведёт в ${leads}`);
      return;
    }
    if (!alive) log(`${name}: ссылка вела в ${leads}, а там ничего нет — заменяю`);
  }
  if (place.platform === 'win') {
    if (info !== null) await fs.rm(link, { force: true });
    await fs.symlink(source, link, 'junction');
    return;
  }
  const staging = path.join(path.dirname(link), `.${name}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
  try {
    await fs.symlink(source, staging);
    await renameWithRetry(staging, link);
  } catch (error) {
    await fs.rm(staging, { force: true });
    throw error;
  }
}

/** a link of ours to a skill that is gone from the program */
async function removeStale(skillDir: string, skills: string, fs: LinkFs, log: (message: string) => void): Promise<void> {
  for (const entry of await readdir(skillDir)) {
    const link = path.join(skillDir, entry);
    const info = await fs.lstat(link).catch(() => null);
    if (info === null || !info.isSymbolicLink()) continue;
    const leads = await leadsTo(link, fs);
    if (!leads.startsWith(`${skills}${path.sep}`)) continue;
    if (await fs.stat(link).then(() => true, () => false)) continue;
    await fs.rm(link, { force: true });
    log(`${entry}: убран, такого скилла больше нет`);
  }
}

/**
 * puts the program's own `worklog` command and the skills of `version` where the user and the agents look for them.
 * Every step reports its failure to the log and lets the others go on: a link is never a reason not to start or update.
 */
export async function installProgramLinks(opts: ProgramLinksOptions): Promise<void> {
  const { platform, home, version, targets, log } = opts;
  const fs = opts.fs ?? NODE_FS;
  const skills = path.join(home, 'skills');
  const realHome = await fs.realpath(home).catch(() => home);
  const place: LinkPlace = { home, realHome, platform, fs, log };
  const step = async (what: string, action: () => Promise<void>): Promise<void> => {
    try {
      await action();
    } catch (error) {
      log(`${what}: ${errorMessage(error)}`);
    }
  };

  await step(`Навыки в ${skills}`, () => copySkills(home, version));
  const bin = path.join(home, 'bin');
  if (platform === 'win') {
    let pointer: string | null = null;
    await step(`Команда ${path.join(bin, POINTER_NAME)}`, async () => {
      const text = formatPointer(home, opts.nodePath);
      await mkdir(bin, { recursive: true });
      await writeIfChanged(path.join(bin, POINTER_NAME), text, fs);
      pointer = text;
    });
    await step(`Программы в ${bin}`, async () => {
      await mkdir(bin, { recursive: true });
      await removeOldPrograms(bin, [CLI_EXE, SECRETS_EXE], fs, log);
      await copyShellPrograms(opts.shellBin, bin, fs, log);
    });
    // the earlier command goes only once the new one is there
    if (await fileThere(path.join(bin, CLI_EXE), fs)) await step(`Прежняя команда в ${bin}`, () => removeOldCommand(bin, home, fs, log));
    const written = pointer;
    if (written !== null) await step(`Прежние копии Node в ${path.join(home, 'runtime')}`, () => pruneRuntimes(home, opts.nodePath, platform));
    let placed = false;
    if (written !== null) await step(`Команда в ${targets.binDir}`, async () => {
      await mkdir(targets.binDir, { recursive: true });
      placed = await putCommandCopy(targets.binDir, bin, written, home, fs, log);
    });
    if (placed) await step(`Команда для Git Bash в ${targets.binDir}`, () => putBashWrapper(targets.binDir, home, fs, log));
    if (placed) await step(`Прежняя команда в ${targets.binDir}`, () => removeOldCommand(targets.binDir, home, fs, log));
    // the folder holds someone else's worklog.exe: PATH would lead to it, not to ours
    if (placed) await step(`PATH пользователя (${targets.binDir})`, async () => {
      if ((await addUserPath(targets.binDir, opts.runPowerShell ?? systemPowerShell, process.env)) === 'added') log(`PATH пользователя: добавлена ${targets.binDir} — команда worklog работает в новых окнах терминала`);
    });
  } else {
    let command: string | null = null;
    await step(`Команда ${path.join(bin, 'worklog')}`, async () => {
      command = await writeCommand(home, opts.nodePath);
    });
    const source = command;
    if (source !== null) await step(`Прежние копии Node в ${path.join(home, 'runtime')}`, () => pruneRuntimes(home, opts.nodePath, platform));
    if (source !== null) await step(`Команда в ${targets.binDir}`, async () => {
      await mkdir(targets.binDir, { recursive: true });
      await putLink(path.join(targets.binDir, 'worklog'), source, place);
    });
  }
  const names = await readdir(skills, { withFileTypes: true }).then(
    entries => entries.filter(entry => entry.isDirectory()).map(entry => entry.name),
    () => [],
  );
  for (const skillDir of targets.skillDirs) {
    await step(`Навыки в ${skillDir}`, async () => {
      await mkdir(skillDir, { recursive: true });
      await removeStale(skillDir, skills, fs, log);
      for (const name of names) await step(`${name} в ${skillDir}`, () => putLink(path.join(skillDir, name), path.join(skills, name), place));
    });
  }
}

/** installProgramLinks of an update, under the launch lock: a launch deploying at that moment never writes the same command and links */
export function installProgramLinksLocked(opts: ProgramLinksOptions): Promise<void> {
  return withLaunchLock(opts.home, () => installProgramLinks(opts));
}
