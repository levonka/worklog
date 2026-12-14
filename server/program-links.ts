import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, copyFile, cp, lstat, mkdir, readdir, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { VERSION_PATTERN } from '../shared/model.ts';
import { errorMessage, isErrorCode, renameWithRetry } from './fs-utils.ts';
import { withLaunchLock } from './program-launch.ts';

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

export interface ProgramLinksOptions {
  home: string;
  /** the version in app/ whose skills are put in place */
  version: string;
  /** the Node that runs the program */
  nodePath: string;
  targets: LinkTargets;
  log(message: string): void;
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

/** the Node the program's command runs: the copy of the shell's own Node, which stays where it is whatever happens to the .app */
export function runtimeNode(home: string, shellVersion: string): string {
  return path.join(home, 'runtime', `node-${shellVersion}`, 'bin', 'node');
}

/**
 * copies the running Node to <home>/runtime/node-<shellVersion>/bin/node, once; the other copies stay until the command runs this one.
 * Returns the Node to use: the copy, or the running one when the copy cannot be made (said in the log)
 */
export async function ensureRuntime(home: string, shellVersion: string, nodePath: string, log: (message: string) => void): Promise<string> {
  if (!VERSION_PATTERN.test(shellVersion)) return nodePath;
  const target = runtimeNode(home, shellVersion);
  if (await present(target)) return target;
  const runtime = path.join(home, 'runtime');
  const dir = path.dirname(path.dirname(target));
  const staging = path.join(runtime, `.node-${shellVersion}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
  try {
    await mkdir(path.join(staging, 'bin'), { recursive: true });
    await copyFile(nodePath, path.join(staging, 'bin', 'node'));
    await chmod(path.join(staging, 'bin', 'node'), 0o755);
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
async function pruneRuntimes(home: string, nodePath: string): Promise<void> {
  const runtime = path.join(home, 'runtime');
  const dir = path.dirname(path.dirname(nodePath));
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

/** where a link leads, as an absolute path */
async function leadsTo(link: string): Promise<string> {
  return path.resolve(path.dirname(link), await readlink(link));
}

/** the file, with every link on its way followed, lies in the program folder */
async function inside(file: string, dir: string, realDir: string): Promise<boolean> {
  const real = await realpath(file).catch(() => null);
  if (real === null) return false;
  const within = (root: string): boolean => real === root || real.startsWith(`${root}${path.sep}`);
  return within(dir) || within(realDir);
}

/**
 * <link> → <source>, unless something else sits there: a link into a living folder (a clone) or a foreign file stays and is said so in the log;
 * nothing, a link of the program folder and a dead link are replaced
 */
async function putLink(link: string, source: string, home: string, realHome: string, log: (message: string) => void): Promise<void> {
  const name = path.basename(link);
  const info = await lstat(link).catch(() => null);
  if (info !== null && !info.isSymbolicLink()) {
    log(`${name}: оставляю, в ${path.dirname(link)} уже есть ${name} не из Worklog`);
    return;
  }
  if (info !== null) {
    const leads = await leadsTo(link);
    if (leads === source) return;
    const alive = await stat(link).then(
      () => true,
      () => false,
    );
    if (alive && !(await inside(leads, home, realHome))) {
      log(`${name}: оставляю, уже ведёт в ${leads}`);
      return;
    }
    if (!alive) log(`${name}: ссылка вела в ${leads}, а там ничего нет — заменяю`);
  }
  const staging = path.join(path.dirname(link), `.${name}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
  try {
    await symlink(source, staging);
    await renameWithRetry(staging, link);
  } catch (error) {
    await rm(staging, { force: true });
    throw error;
  }
}

/** a link of ours to a skill that is gone from the program */
async function removeStale(skillDir: string, skills: string, log: (message: string) => void): Promise<void> {
  for (const entry of await readdir(skillDir)) {
    const link = path.join(skillDir, entry);
    const info = await lstat(link).catch(() => null);
    if (info === null || !info.isSymbolicLink()) continue;
    const leads = await leadsTo(link);
    if (!leads.startsWith(`${skills}${path.sep}`)) continue;
    if (await stat(link).then(() => true, () => false)) continue;
    await rm(link, { force: true });
    log(`${entry}: убран, такого скилла больше нет`);
  }
}

/**
 * puts the program's own `worklog` command and the skills of `version` where the user and the agents look for them.
 * Every step reports its failure to the log and lets the others go on: a link is never a reason not to start or update.
 */
export async function installProgramLinks(opts: ProgramLinksOptions): Promise<void> {
  const { home, version, targets, log } = opts;
  const skills = path.join(home, 'skills');
  const realHome = await realpath(home).catch(() => home);
  const step = async (what: string, action: () => Promise<void>): Promise<void> => {
    try {
      await action();
    } catch (error) {
      log(`${what}: ${errorMessage(error)}`);
    }
  };

  await step(`Навыки в ${skills}`, () => copySkills(home, version));
  let command: string | null = null;
  await step(`Команда ${path.join(home, 'bin', 'worklog')}`, async () => {
    command = await writeCommand(home, opts.nodePath);
  });
  const source = command;
  if (source !== null) await step(`Прежние копии Node в ${path.join(home, 'runtime')}`, () => pruneRuntimes(home, opts.nodePath));
  if (source !== null) await step(`Команда в ${targets.binDir}`, async () => {
    await mkdir(targets.binDir, { recursive: true });
    await putLink(path.join(targets.binDir, 'worklog'), source, home, realHome, log);
  });
  const names = await readdir(skills, { withFileTypes: true }).then(
    entries => entries.filter(entry => entry.isDirectory()).map(entry => entry.name),
    () => [],
  );
  for (const skillDir of targets.skillDirs) {
    await step(`Навыки в ${skillDir}`, async () => {
      await mkdir(skillDir, { recursive: true });
      await removeStale(skillDir, skills, log);
      for (const name of names) await step(`${name} в ${skillDir}`, () => putLink(path.join(skillDir, name), path.join(skills, name), home, realHome, log));
    });
  }
}

/** installProgramLinks of an update, under the launch lock: a launch deploying at that moment never writes the same command and links */
export function installProgramLinksLocked(opts: ProgramLinksOptions): Promise<void> {
  return withLaunchLock(opts.home, () => installProgramLinks(opts));
}
