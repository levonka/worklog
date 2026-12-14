import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, cp, lstat, mkdir, readdir, readlink, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { errorMessage, isErrorCode } from './fs-utils.ts';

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
    await mkdir(fresh, { recursive: true });
    await cp(path.join(home, 'app', version, 'skills'), fresh, { recursive: true }).catch(error => {
      // a version without skills leaves the copy empty
      if (!isErrorCode(error, 'ENOENT')) throw error;
    });
    const replaced = await present(target);
    if (replaced) await rename(target, old);
    try {
      await rename(fresh, target);
    } catch (error) {
      if (replaced) await rename(old, target).catch(() => undefined);
      throw error;
    }
    await rm(old, { recursive: true, force: true });
  } finally {
    await rm(fresh, { recursive: true, force: true });
  }
}

/** bin/worklog: runs the cli of whichever version app/current names at that moment, so an update needs no new link */
async function writeCommand(home: string, nodePath: string): Promise<string> {
  const file = path.join(home, 'bin', 'worklog');
  const text = `#!/bin/sh\nWORKLOG_INSTALL_MODE=program WORKLOG_HOME=${quoted(home)} exec ${quoted(nodePath)} "${escaped(home)}/app/$(cat "${escaped(home)}/app/current")/cli/worklog.ts" "$@"\n`;
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await writeFile(tmp, text);
    await chmod(tmp, 0o755);
    await rename(tmp, file);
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

async function inside(file: string, dir: string, realDir: string): Promise<boolean> {
  const resolved = path.resolve(file);
  const within = (root: string): boolean => resolved === root || resolved.startsWith(`${root}${path.sep}`);
  if (within(dir) || within(realDir)) return true;
  return within(await realpath(path.dirname(resolved)).then(parent => path.join(parent, path.basename(resolved)), () => resolved));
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
  }
  const staging = path.join(path.dirname(link), `.${name}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
  try {
    await symlink(source, staging);
    await rename(staging, link);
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
