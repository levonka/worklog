import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeCurrent } from './content-dir.ts';
import { programPaths } from './install-mode.ts';
import type { LinkTargets } from './program-links.ts';
import { installProgramLinks, linkTargets } from './program-links.ts';

const V1 = '2026.12.10';
const V2 = '2026.12.20';

interface Setup {
  dir: string;
  home: string;
  targets: LinkTargets;
  logs: string[];
  /** a node that prints what it was started with */
  nodePath: string;
  install(version?: string): Promise<void>;
}

async function addVersion(home: string, version: string, skills: string[]): Promise<void> {
  for (const skill of skills) {
    await mkdir(path.join(home, 'app', version, 'skills', skill), { recursive: true });
    await writeFile(path.join(home, 'app', version, 'skills', skill, 'SKILL.md'), `${version} ${skill}`);
  }
  await mkdir(path.join(home, 'app', version, 'cli'), { recursive: true });
}

/** a program folder as a user with a Cyrillic name and a space would have it, app/V1 with two skills */
async function setup(t: TestContext): Promise<Setup> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-links-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'Мой Worklog');
  await addVersion(home, V1, ['worklog', 'worklog-notes']);
  await writeCurrent(programPaths(home), V1);
  const nodePath = path.join(dir, 'fake node');
  await writeFile(nodePath, '#!/bin/sh\necho "args:$*"\necho "mode:$WORKLOG_INSTALL_MODE"\necho "home:$WORKLOG_HOME"\n');
  await chmod(nodePath, 0o755);
  const targets: LinkTargets = { binDir: path.join(dir, 'bin dir'), skillDirs: [path.join(dir, 'claude skills'), path.join(dir, 'agent skills')] };
  const logs: string[] = [];
  return { dir, home, targets, logs, nodePath, install: (version = V1) => installProgramLinks({ home, version, nodePath, targets, log: message => void logs.push(message) }) };
}

async function exists(file: string): Promise<boolean> {
  return lstat(file).then(
    () => true,
    () => false,
  );
}

test('ставит команду и навыки в пустые папки', async t => {
  const s = await setup(t);
  await s.install();

  const script = path.join(s.home, 'bin', 'worklog');
  assert.ok(((await stat(script)).mode & 0o777) === 0o755);
  assert.equal(await readlink(path.join(s.targets.binDir, 'worklog')), script);
  assert.deepEqual((await readdir(path.join(s.home, 'skills'))).sort(), ['worklog', 'worklog-notes']);
  assert.equal(await readFile(path.join(s.home, 'skills', 'worklog', 'SKILL.md'), 'utf8'), `${V1} worklog`);
  for (const skillDir of s.targets.skillDirs) {
    for (const skill of ['worklog', 'worklog-notes']) assert.equal(await readlink(path.join(skillDir, skill)), path.join(s.home, 'skills', skill));
    assert.equal(await readFile(path.join(skillDir, 'worklog', 'SKILL.md'), 'utf8'), `${V1} worklog`);
  }
  assert.deepEqual(s.logs, []);
  assert.deepEqual((await readdir(s.home)).sort(), ['app', 'bin', 'skills']);
});

test('команда запускает cli текущей версии', async t => {
  const s = await setup(t);
  await s.install();
  const command = path.join(s.targets.binDir, 'worklog');
  const run = (): string => execFileSync(command, ['todo', 'a b'], { encoding: 'utf8' });

  assert.equal(run(), `args:${path.join(s.home, 'app', V1, 'cli', 'worklog.ts')} todo a b\nmode:program\nhome:${s.home}\n`);
  await addVersion(s.home, V2, ['worklog']);
  await writeCurrent(programPaths(s.home), V2);
  assert.match(run(), new RegExp(`args:${path.join(s.home, 'app', V2, 'cli', 'worklog.ts').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} todo a b`));
});

test('команда работает, когда в пути кавычки, доллар и обратная кавычка', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-links-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'a "b" $HOME `c` \\d');
  await addVersion(home, V1, ['worklog']);
  await writeCurrent(programPaths(home), V1);
  const nodePath = path.join(dir, 'node $x');
  await writeFile(nodePath, '#!/bin/sh\necho "args:$*"\necho "home:$WORKLOG_HOME"\n');
  await chmod(nodePath, 0o755);
  const binDir = path.join(dir, 'bin');
  await installProgramLinks({ home, version: V1, nodePath, targets: { binDir, skillDirs: [] }, log: message => assert.fail(message) });

  assert.equal(execFileSync(path.join(binDir, 'worklog'), ['x'], { encoding: 'utf8' }), `args:${path.join(home, 'app', V1, 'cli', 'worklog.ts')} x\nhome:${home}\n`);
});

test('ссылка на живой клон не заменяется', async t => {
  const s = await setup(t);
  const clone = path.join(s.dir, 'clone');
  await mkdir(path.join(clone, 'bin'), { recursive: true });
  await mkdir(path.join(clone, 'skills', 'worklog'), { recursive: true });
  await writeFile(path.join(clone, 'bin', 'worklog'), '');
  await mkdir(s.targets.binDir, { recursive: true });
  await mkdir(s.targets.skillDirs[0], { recursive: true });
  await symlink(path.join(clone, 'bin', 'worklog'), path.join(s.targets.binDir, 'worklog'));
  await symlink(path.join(clone, 'skills', 'worklog'), path.join(s.targets.skillDirs[0], 'worklog'));
  await s.install();

  assert.equal(await readlink(path.join(s.targets.binDir, 'worklog')), path.join(clone, 'bin', 'worklog'));
  assert.equal(await readlink(path.join(s.targets.skillDirs[0], 'worklog')), path.join(clone, 'skills', 'worklog'));
  // the rest is installed as usual
  assert.equal(await readlink(path.join(s.targets.skillDirs[0], 'worklog-notes')), path.join(s.home, 'skills', 'worklog-notes'));
  assert.equal(await readlink(path.join(s.targets.skillDirs[1], 'worklog')), path.join(s.home, 'skills', 'worklog'));
  assert.deepEqual(s.logs.sort(), [`worklog: оставляю, уже ведёт в ${path.join(clone, 'bin', 'worklog')}`, `worklog: оставляю, уже ведёт в ${path.join(clone, 'skills', 'worklog')}`].sort());
});

test('относительная ссылка на живой клон тоже остаётся', async t => {
  const s = await setup(t);
  const clone = path.join(s.dir, 'clone');
  await mkdir(path.join(clone, 'bin'), { recursive: true });
  await writeFile(path.join(clone, 'bin', 'worklog'), '');
  await mkdir(s.targets.binDir, { recursive: true });
  await symlink(path.relative(s.targets.binDir, path.join(clone, 'bin', 'worklog')), path.join(s.targets.binDir, 'worklog'));
  await s.install();

  assert.equal(await readlink(path.join(s.targets.binDir, 'worklog')), path.relative(s.targets.binDir, path.join(clone, 'bin', 'worklog')));
  assert.equal(s.logs.length, 1);
  assert.match(s.logs[0], /оставляю, уже ведёт в /);
});

test('битая или своя ссылка обновляется, чужой файл — нет', async t => {
  const s = await setup(t);
  const [claude] = s.targets.skillDirs;
  await mkdir(s.targets.binDir, { recursive: true });
  await mkdir(claude, { recursive: true });
  // dead link to a deleted clone
  await symlink(path.join(s.dir, 'gone', 'bin', 'worklog'), path.join(s.targets.binDir, 'worklog'));
  // ours, but to another place of the program folder
  await symlink(path.join(s.home, 'old-skills', 'worklog'), path.join(claude, 'worklog'));
  // a foreign file and a foreign folder
  await writeFile(path.join(claude, 'worklog-notes'), 'mine');
  await mkdir(path.join(s.targets.skillDirs[1], 'worklog'), { recursive: true });
  await s.install();

  assert.equal(await readlink(path.join(s.targets.binDir, 'worklog')), path.join(s.home, 'bin', 'worklog'));
  assert.equal(await readlink(path.join(claude, 'worklog')), path.join(s.home, 'skills', 'worklog'));
  assert.equal(await readFile(path.join(claude, 'worklog-notes'), 'utf8'), 'mine');
  assert.equal((await lstat(path.join(s.targets.skillDirs[1], 'worklog'))).isDirectory(), true);
  assert.equal(s.logs.length, 2);
  assert.ok(s.logs.every(line => line.includes('оставляю')));
  // the second run changes nothing and says the same about the foreign ones
  s.logs.length = 0;
  await s.install();
  assert.equal(s.logs.length, 2);
});

test('навык исчез в новой версии — его ссылка убрана, чужие остались', async t => {
  const s = await setup(t);
  await s.install();
  const [claude] = s.targets.skillDirs;
  await symlink(path.join(s.dir, 'elsewhere'), path.join(claude, 'foreign-dead'));
  await writeFile(path.join(claude, 'foreign-file'), 'x');
  await addVersion(s.home, V2, ['worklog']);
  await writeCurrent(programPaths(s.home), V2);
  await s.install(V2);

  assert.deepEqual((await readdir(path.join(s.home, 'skills'))).sort(), ['worklog']);
  assert.equal(await readFile(path.join(claude, 'worklog', 'SKILL.md'), 'utf8'), `${V2} worklog`);
  for (const skillDir of s.targets.skillDirs) assert.equal(await exists(path.join(skillDir, 'worklog-notes')), false);
  assert.equal(await exists(path.join(claude, 'foreign-dead')), true);
  assert.equal(await exists(path.join(claude, 'foreign-file')), true);
});

test('копия навыков заменяется целиком, без остатков прежней и временных папок', async t => {
  const s = await setup(t);
  await s.install();
  await addVersion(s.home, V2, ['worklog']);
  await s.install(V2);

  assert.deepEqual((await readdir(s.home)).sort(), ['app', 'bin', 'skills']);
  assert.deepEqual(await readdir(path.join(s.home, 'skills', 'worklog')), ['SKILL.md']);
});

test('у версии нет навыков — копия пустая, ссылки на прежние убраны', async t => {
  const s = await setup(t);
  await s.install();
  await mkdir(path.join(s.home, 'app', V2), { recursive: true });
  await s.install(V2);

  assert.deepEqual(await readdir(path.join(s.home, 'skills')), []);
  assert.deepEqual(await readdir(s.targets.skillDirs[0]), []);
});

test('сбой одного шага не мешает остальным: только строка в лог', async t => {
  const s = await setup(t);
  // a file where the folder of the second agent's skills should be
  await writeFile(s.targets.skillDirs[1], 'not a folder');
  await s.install();

  assert.equal(await readlink(path.join(s.targets.binDir, 'worklog')), path.join(s.home, 'bin', 'worklog'));
  assert.equal(await readlink(path.join(s.targets.skillDirs[0], 'worklog')), path.join(s.home, 'skills', 'worklog'));
  assert.equal(s.logs.length, 1);
  assert.ok(s.logs[0].includes(s.targets.skillDirs[1]));
});

test('linkTargets: папки по тем же правилам, что у scripts/install-skills.sh', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-link-targets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  assert.deepEqual(linkTargets({}, dir), { binDir: path.join(dir, '.local', 'bin'), skillDirs: [] });
  assert.deepEqual(linkTargets({ WORKLOG_BIN_DIR: '/x/bin' }, dir).binDir, '/x/bin');

  await mkdir(path.join(dir, '.claude'));
  assert.deepEqual(linkTargets({}, dir).skillDirs, [path.join(dir, '.claude', 'skills')]);
  await mkdir(path.join(dir, '.codex'));
  assert.deepEqual(linkTargets({}, dir).skillDirs, [path.join(dir, '.claude', 'skills'), path.join(dir, '.agents', 'skills')]);
  assert.deepEqual(linkTargets({ CLAUDE_SKILLS_DIR: '/c', CODEX_SKILLS_DIR: '/d' }, dir).skillDirs, ['/c', '/d']);

  const bare = path.join(dir, 'bare');
  await mkdir(bare);
  assert.deepEqual(linkTargets({ WORKLOG_CLAUDE_BIN: '/bin/claude' }, bare).skillDirs, [path.join(bare, '.claude', 'skills')]);
  assert.deepEqual(linkTargets({ WORKLOG_CODEX_BIN: '/bin/codex' }, bare).skillDirs, [path.join(bare, '.agents', 'skills')]);
  assert.deepEqual(linkTargets({ CODEX_HOME: path.join(dir, '.codex') }, bare).skillDirs, [path.join(bare, '.agents', 'skills')]);
  assert.deepEqual(linkTargets({ CODEX_HOME: path.join(bare, 'nope') }, bare).skillDirs, []);
});
