import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeCurrent } from './content-dir.ts';
import { programPaths } from './install-mode.ts';
import type { LinkFs, LinkTargets, PowerShellRun, ProgramLinksOptions } from './program-links.ts';
import { winSystemBin } from './platform.ts';
import { withLaunchLock } from './program-launch.ts';
import { agentCliCommand, ensureRuntime, formatBashWrapper, installProgramLinks, installProgramLinksLocked, linkTargets, runtimeNode, wrapperHome } from './program-links.ts';
import { NOT_REAL_WINDOWS, REAL_WINDOWS, WIN_SKIP } from './win-skip.ts';

const V1 = '2026.12.10';
const V2 = '2026.12.20';

interface Setup {
  dir: string;
  home: string;
  targets: LinkTargets;
  logs: string[];
  /** a node that prints what it was started with */
  nodePath: string;
  /** the bin folder of the Windows shell, with its worklog.exe and worklog-secrets.exe */
  shellBin: string;
  install(version?: string): Promise<void>;
}

async function addVersion(home: string, version: string, skills: string[]): Promise<void> {
  for (const skill of skills) {
    await mkdir(path.join(home, 'app', version, 'skills', skill), { recursive: true });
    await writeFile(path.join(home, 'app', version, 'skills', skill, 'SKILL.md'), `${version} ${skill}`);
  }
  await mkdir(path.join(home, 'app', version, 'cli'), { recursive: true });
}

/** a temp folder with no link on its way: the program tells a path from its realpath, so must the tests */
async function realTemp(prefix: string): Promise<string> {
  return mkdtemp(path.join(await realpath(tmpdir()), prefix));
}

/** the bin folder of a Windows shell next to the program folder */
async function shellBinOf(dir: string): Promise<string> {
  const bin = path.join(dir, 'Оболочка Worklog', 'bin');
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, 'worklog.exe'), 'MZ worklog.exe 1');
  await writeFile(path.join(bin, 'worklog-secrets.exe'), 'MZ worklog-secrets.exe 1');
  return bin;
}

/** a program folder as a user with a Cyrillic name and a space would have it, app/V1 with two skills */
async function setup(t: TestContext): Promise<Setup> {
  const dir = await realTemp('worklog-links-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'Мой Worklog');
  await addVersion(home, V1, ['worklog', 'worklog-notes']);
  await writeCurrent(programPaths(home), V1);
  const nodePath = path.join(dir, 'fake node');
  await writeFile(nodePath, '#!/bin/sh\necho "args:$*"\necho "mode:$WORKLOG_INSTALL_MODE"\necho "home:$WORKLOG_HOME"\n');
  await chmod(nodePath, 0o755);
  const targets: LinkTargets = { binDir: path.join(dir, 'bin dir'), skillDirs: [path.join(dir, 'claude skills'), path.join(dir, 'agent skills')] };
  const logs: string[] = [];
  const shellBin = await shellBinOf(dir);
  return { dir, home, targets, logs, nodePath, shellBin, install: (version = V1) => installProgramLinks({ platform: 'mac', home, version, nodePath, targets, log: message => void logs.push(message) }) };
}

async function exists(file: string): Promise<boolean> {
  return lstat(file).then(
    () => true,
    () => false,
  );
}

test('ставит команду и навыки в пустые папки', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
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

test('команда запускает cli текущей версии', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
  const s = await setup(t);
  await s.install();
  const command = path.join(s.targets.binDir, 'worklog');
  const run = (): string => execFileSync(command, ['todo', 'a b'], { encoding: 'utf8' });

  assert.equal(run(), `args:${path.join(s.home, 'app', V1, 'cli', 'worklog.ts')} todo a b\nmode:program\nhome:${s.home}\n`);
  await addVersion(s.home, V2, ['worklog']);
  await writeCurrent(programPaths(s.home), V2);
  assert.match(run(), new RegExp(`args:${path.join(s.home, 'app', V2, 'cli', 'worklog.ts').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} todo a b`));
});

test('команда работает, когда в пути кавычки, доллар и обратная кавычка', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
  const dir = await realTemp('worklog-links-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'a "b" $HOME `c` \\d');
  await addVersion(home, V1, ['worklog']);
  await writeCurrent(programPaths(home), V1);
  const nodePath = path.join(dir, 'node $x');
  await writeFile(nodePath, '#!/bin/sh\necho "args:$*"\necho "home:$WORKLOG_HOME"\n');
  await chmod(nodePath, 0o755);
  const binDir = path.join(dir, 'bin');
  await installProgramLinks({ platform: 'mac', home, version: V1, nodePath, targets: { binDir, skillDirs: [] }, log: message => assert.fail(message) });

  assert.equal(execFileSync(path.join(binDir, 'worklog'), ['x'], { encoding: 'utf8' }), `args:${path.join(home, 'app', V1, 'cli', 'worklog.ts')} x\nhome:${home}\n`);
});

test('ссылка на живой клон не заменяется', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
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

test('относительная ссылка на живой клон тоже остаётся', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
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

test('битая или своя ссылка обновляется, чужой файл — нет', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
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
  const kept = (): string[] => s.logs.filter(line => line.includes('оставляю'));
  assert.equal(kept().length, 2);
  // a replaced dead link says where it led
  assert.ok(s.logs.includes(`worklog: ссылка вела в ${path.join(s.dir, 'gone', 'bin', 'worklog')}, а там ничего нет — заменяю`));
  assert.ok(s.logs.includes(`worklog: ссылка вела в ${path.join(s.home, 'old-skills', 'worklog')}, а там ничего нет — заменяю`));
  assert.equal(s.logs.length, 4);
  // the second run changes nothing and says the same about the foreign ones
  s.logs.length = 0;
  await s.install();
  assert.equal(s.logs.length, 2);
  assert.equal(kept().length, 2);
});

test('навык исчез в новой версии — его ссылка убрана, чужие остались', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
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

test('копия навыков заменяется целиком, без остатков прежней и временных папок', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
  const s = await setup(t);
  await s.install();
  await addVersion(s.home, V2, ['worklog']);
  await s.install(V2);

  assert.deepEqual((await readdir(s.home)).sort(), ['app', 'bin', 'skills']);
  assert.deepEqual(await readdir(path.join(s.home, 'skills', 'worklog')), ['SKILL.md']);
});

test('у версии нет навыков — копия пустая, ссылки на прежние убраны', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
  const s = await setup(t);
  await s.install();
  await mkdir(path.join(s.home, 'app', V2), { recursive: true });
  await s.install(V2);

  assert.deepEqual(await readdir(path.join(s.home, 'skills')), []);
  assert.deepEqual(await readdir(s.targets.skillDirs[0]), []);
});

test('сбой одного шага не мешает остальным: только строка в лог', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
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

test('живая ссылка на клон под реальным путём не заменяется, живая ссылка внутри папки программы обновляется', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
  const s = await setup(t);
  assert.equal(s.dir, await realpath(s.dir));
  const clone = path.join(s.dir, 'clone');
  await mkdir(path.join(clone, 'bin'), { recursive: true });
  await writeFile(path.join(clone, 'bin', 'worklog'), '');
  await mkdir(path.join(clone, 'skills', 'worklog'), { recursive: true });
  const [claude, agents] = s.targets.skillDirs;
  await mkdir(s.targets.binDir, { recursive: true });
  await mkdir(claude, { recursive: true });
  await mkdir(agents, { recursive: true });
  await symlink(path.join(clone, 'bin', 'worklog'), path.join(s.targets.binDir, 'worklog'));
  await symlink(path.join(clone, 'skills', 'worklog'), path.join(claude, 'worklog'));
  // a live link inside the program folder, to a copy of the skill that is not the current one
  await mkdir(path.join(s.home, 'old-skills', 'worklog'), { recursive: true });
  await symlink(path.join(s.home, 'old-skills', 'worklog'), path.join(agents, 'worklog'));
  await s.install();

  assert.equal(await readlink(path.join(s.targets.binDir, 'worklog')), path.join(clone, 'bin', 'worklog'));
  assert.equal(await readlink(path.join(claude, 'worklog')), path.join(clone, 'skills', 'worklog'));
  assert.equal(await readlink(path.join(agents, 'worklog')), path.join(s.home, 'skills', 'worklog'));
  assert.deepEqual(s.logs.sort(), [`worklog: оставляю, уже ведёт в ${path.join(clone, 'bin', 'worklog')}`, `worklog: оставляю, уже ведёт в ${path.join(clone, 'skills', 'worklog')}`].sort());
});

test('папка программы за ссылкой: живая ссылка внутрь неё своя, на клон рядом — чужая', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
  const s = await setup(t);
  const alias = path.join(s.dir, 'alias');
  await symlink(s.home, alias);
  const clone = path.join(s.dir, 'clone');
  await mkdir(path.join(clone, 'bin'), { recursive: true });
  await writeFile(path.join(clone, 'bin', 'worklog'), '');
  await mkdir(s.targets.binDir, { recursive: true });
  await symlink(path.join(clone, 'bin', 'worklog'), path.join(s.targets.binDir, 'worklog'));
  await installProgramLinks({ platform: 'mac', home: alias, version: V1, nodePath: s.nodePath, targets: s.targets, log: message => void s.logs.push(message) });

  assert.equal(await readlink(path.join(s.targets.binDir, 'worklog')), path.join(clone, 'bin', 'worklog'));
  assert.equal(s.logs.length, 1);
});

test('скрипт без app/current или с пустым — понятная строка в stderr и код 1', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
  const s = await setup(t);
  await s.install();
  const command = path.join(s.targets.binDir, 'worklog');
  for (const content of [null, '\n']) {
    if (content === null) await rm(path.join(s.home, 'app', 'current'));
    else await writeFile(path.join(s.home, 'app', 'current'), content);
    const result = spawnSync(command, ['x'], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^Worklog: нет версии в .*app\/current/);
  }
});

test('остатки прерванной копии навыков убираются', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
  const s = await setup(t);
  await mkdir(path.join(s.home, 'skills.new-1-aa', 'x'), { recursive: true });
  await mkdir(path.join(s.home, 'skills.old-2-bb'), { recursive: true });
  await s.install();

  assert.deepEqual((await readdir(s.home)).sort(), ['app', 'bin', 'skills']);
});

test('рантайм: Node копируется один раз, исполняемый, скрипт указывает на копию', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
  const s = await setup(t);
  const copy = await ensureRuntime(s.home, V1, 'mac', s.nodePath, message => void s.logs.push(message));

  assert.equal(copy, runtimeNode(s.home, V1, 'mac'));
  assert.equal(copy, path.join(s.home, 'runtime', `node-${V1}`, 'bin', 'node'));
  assert.ok(((await stat(copy)).mode & 0o111) !== 0);
  assert.equal(await readFile(copy, 'utf8'), await readFile(s.nodePath, 'utf8'));
  assert.deepEqual(await readdir(path.join(s.home, 'runtime')), [`node-${V1}`]);

  // a second run copies nothing: the file keeps its time and its content
  await writeFile(copy, '#!/bin/sh\necho copy\n');
  const past = new Date('2020-01-01T00:00:00Z');
  await utimes(copy, past, past);
  assert.equal(await ensureRuntime(s.home, V1, 'mac', s.nodePath, message => void s.logs.push(message)), copy);
  assert.equal(await readFile(copy, 'utf8'), '#!/bin/sh\necho copy\n');
  assert.equal((await stat(copy)).mtimeMs, past.getTime());

  await installProgramLinks({ platform: 'mac', home: s.home, version: V1, nodePath: copy, targets: s.targets, log: message => void s.logs.push(message) });
  assert.match(await readFile(path.join(s.home, 'bin', 'worklog'), 'utf8'), new RegExp(`exec "${copy.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&')}"`));
  assert.deepEqual(s.logs, []);
});

test('рантайм: старая копия и остатки прерванной копии убираются только после записи команды', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
  const s = await setup(t);
  await ensureRuntime(s.home, V1, 'mac', s.nodePath, () => {});
  await mkdir(path.join(s.home, 'runtime', 'other'), { recursive: true });
  await mkdir(path.join(s.home, 'runtime', `.node-${V1}.tmp-1-aa`, 'bin'), { recursive: true });
  const copy = await ensureRuntime(s.home, V2, 'mac', s.nodePath, () => {});

  // the command still runs the old copy until it is written anew
  assert.deepEqual((await readdir(path.join(s.home, 'runtime'))).sort(), [`.node-${V1}.tmp-1-aa`, `node-${V1}`, `node-${V2}`, 'other']);
  await installProgramLinks({ platform: 'mac', home: s.home, version: V1, nodePath: copy, targets: s.targets, log: message => void s.logs.push(message) });
  assert.deepEqual((await readdir(path.join(s.home, 'runtime'))).sort(), [`node-${V2}`, 'other']);
  assert.deepEqual(s.logs, []);
});

test('рантайм: команда не записалась — прежние копии Node остаются', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
  const s = await setup(t);
  await ensureRuntime(s.home, V1, 'mac', s.nodePath, () => {});
  const copy = await ensureRuntime(s.home, V2, 'mac', s.nodePath, () => {});
  // a file where the folder of the command should be
  await writeFile(path.join(s.home, 'bin'), 'не папка');

  await installProgramLinks({ platform: 'mac', home: s.home, version: V1, nodePath: copy, targets: s.targets, log: message => void s.logs.push(message) });

  assert.deepEqual((await readdir(path.join(s.home, 'runtime'))).sort(), [`node-${V1}`, `node-${V2}`]);
  assert.ok(s.logs.some(line => line.startsWith(`Команда ${path.join(s.home, 'bin', 'worklog')}`)), s.logs.join('\n'));
});

test('рантайм: команда на Node оболочки, а не на копии, — копии не трогаются, остатки прерванной копии убираются', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
  const s = await setup(t);
  await ensureRuntime(s.home, V1, 'mac', s.nodePath, () => {});
  await mkdir(path.join(s.home, 'runtime', `.node-${V2}.tmp-1-aa`), { recursive: true });

  await s.install();

  assert.deepEqual(await readdir(path.join(s.home, 'runtime')), [`node-${V1}`]);
});

test('после обновления команда и навыки ждут, пока блокировку запуска держит запуск', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
  const s = await setup(t);
  let release = (): void => undefined;
  let entered = (): void => undefined;
  const held = new Promise<void>(resolve => (release = resolve));
  const inside = new Promise<void>(resolve => (entered = resolve));
  const launch = withLaunchLock(s.home, async () => {
    entered();
    await held;
  });
  await inside;
  const update = installProgramLinksLocked({ platform: 'mac', home: s.home, version: V1, nodePath: s.nodePath, targets: s.targets, log: message => void s.logs.push(message) });

  await sleep(300);
  assert.equal(await exists(path.join(s.home, 'bin', 'worklog')), false);
  release();
  await launch;
  await update;

  assert.ok(await exists(path.join(s.home, 'bin', 'worklog')));
  assert.equal(await exists(path.join(s.home, 'launch.lock')), false);
  assert.deepEqual(s.logs, []);
});

test('рантайм: не скопировался — работает запущенный Node, в логе причина', async t => {
  const s = await setup(t);
  const logs: string[] = [];
  const missing = path.join(s.dir, 'no node');
  assert.equal(await ensureRuntime(s.home, V1, 'mac', missing, message => void logs.push(message)), missing);
  assert.equal(logs.length, 1);
  assert.deepEqual(await readdir(path.join(s.home, 'runtime')), []);
  // a shell version that is not a version never reaches a path
  assert.equal(await ensureRuntime(s.home, '../x', 'mac', s.nodePath, () => {}), s.nodePath);
  // a file where the runtime folder should be
  await rm(path.join(s.home, 'runtime'), { recursive: true });
  await writeFile(path.join(s.home, 'runtime'), 'не папка');
  assert.equal(await ensureRuntime(s.home, V1, 'mac', s.nodePath, message => void logs.push(message)), s.nodePath);
  assert.equal(logs.length, 2);
});

interface FsCall {
  op: 'symlink' | 'rm';
  path: string;
  type?: string | null;
}

/** the real file system, with every symlink and rm recorded; a junction becomes a folder link on the Mac, which can make it; on Windows it stays a junction */
function recordingFs(calls: FsCall[]): LinkFs {
  return {
    symlink: async (target, file, type) => {
      calls.push({ op: 'symlink', path: String(file), type });
      await symlink(target, file, type === 'junction' && !WIN_SKIP ? 'dir' : type);
    },
    rm: async (file, options) => {
      calls.push({ op: 'rm', path: String(file) });
      await rm(file, options);
    },
    readlink,
    realpath,
    lstat,
    stat,
    readFile,
    writeFile,
    copyFile,
    rename,
    readdir,
  };
}

/** a link to a folder as the test makes it: a junction on Windows (no privilege needed), a plain symlink on the Mac */
function dirLink(target: string, file: string): Promise<void> {
  return symlink(target, file, WIN_SKIP ? 'junction' : undefined);
}

/** where a link leads; a junction's `\\?\` prefix and trailing `\` are not part of the path (Windows only) */
async function linkTarget(file: string): Promise<string> {
  const target = await readlink(file);
  return WIN_SKIP ? target.replace(/^\\\\\?\\/, '').replace(/\\$/, '') : target;
}

interface PowerShellCall {
  bin: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
}

/** PowerShell that answers as told and records how it was started */
function fakePowerShell(calls: PowerShellCall[], answer: { code: number | null; stdout: string; stderr?: string } = { code: 0, stdout: 'present\r\n' }): PowerShellRun {
  return async (bin, args, env) => {
    calls.push({ bin, args, env });
    return { stderr: '', ...answer };
  };
}

function installWin(s: Setup, extra: Partial<ProgramLinksOptions> = {}): Promise<void> {
  return installProgramLinks({ platform: 'win', home: s.home, version: V1, nodePath: s.nodePath, targets: s.targets, log: message => void s.logs.push(message), shellBin: s.shellBin, runPowerShell: fakePowerShell([]), ...extra });
}

test('runtimeNode по платформе: на маке bin/node, на Windows node.exe в папке копии', () => {
  assert.equal(runtimeNode('/h', V1, 'mac'), path.join('/h', 'runtime', `node-${V1}`, 'bin', 'node'));
  assert.equal(runtimeNode('/h', V1, 'win'), path.join('/h', 'runtime', `node-${V1}`, 'node.exe'));
});

test('рантайм на Windows: Node копируется в node.exe, прежние копии убираются после записи команды', async t => {
  const s = await setup(t);
  await ensureRuntime(s.home, V1, 'win', s.nodePath, () => {});
  const copy = await ensureRuntime(s.home, V2, 'win', s.nodePath, message => void s.logs.push(message));

  assert.equal(copy, path.join(s.home, 'runtime', `node-${V2}`, 'node.exe'));
  assert.equal(await readFile(copy, 'utf8'), await readFile(s.nodePath, 'utf8'));
  assert.deepEqual(await readdir(path.join(s.home, 'runtime', `node-${V2}`)), ['node.exe']);
  await installWin(s, { nodePath: copy });
  assert.deepEqual(await readdir(path.join(s.home, 'runtime')), [`node-${V2}`]);
  assert.deepEqual(s.logs, []);
});

const EXE_V1 = 'MZ worklog.exe 1';
const EXE_V2 = 'MZ worklog.exe 2';
const SECRETS_V1 = 'MZ worklog-secrets.exe 1';

function pointerText(home: string, node: string): string {
  return `home=${home}\r\nnode=${node}\r\n`;
}

/** the real file system, where the files in `held` run: nothing is written over them and they are not removed, as with a running .exe on Windows; a rename of them works */
function heldFs(held: Set<string>): LinkFs {
  const busy = (file: unknown): boolean => {
    const name = String(file);
    return held.has(name) || [...held].some(heldFile => name.startsWith(`${heldFile}.old-`));
  };
  const refuse = (file: unknown): Error => Object.assign(new Error(`EBUSY: resource busy or locked, ${String(file)}`), { code: 'EBUSY' });
  return {
    ...recordingFs([]),
    copyFile: async (src, dest, mode) => {
      if (busy(dest) && (await exists(String(dest)))) throw refuse(dest);
      await copyFile(src, dest, mode);
    },
    writeFile: async (file, data, options) => {
      if (busy(file) && (await exists(String(file)))) throw refuse(file);
      await writeFile(file, data, options);
    },
    rename: async (from, to) => {
      if (busy(to) && (await exists(String(to)))) throw refuse(to);
      await rename(from, to);
    },
    rm: async (file, options) => {
      if (busy(file)) throw refuse(file);
      await rm(file, options);
    },
  };
}

function olds(names: string[]): string[] {
  return names.filter(name => name.startsWith('worklog.exe.old-'));
}

test('Windows: worklog.exe и worklog-secrets.exe из папки оболочки — в bin программы, worklog.exe с указателем — в папку команды', async t => {
  const s = await setup(t);
  const runs: PowerShellCall[] = [];
  await installWin(s, { runPowerShell: fakePowerShell(runs) });

  const bin = path.join(s.home, 'bin');
  assert.deepEqual((await readdir(bin)).sort(), ['worklog-program.txt', 'worklog-secrets.exe', 'worklog.exe']);
  assert.equal(await readFile(path.join(bin, 'worklog.exe'), 'utf8'), EXE_V1);
  assert.equal(await readFile(path.join(bin, 'worklog-secrets.exe'), 'utf8'), SECRETS_V1);
  // UTF-8 without BOM, CRLF: what ProgramPointer.Parse of the shim reads
  const pointer = await readFile(path.join(bin, 'worklog-program.txt'));
  assert.notDeepEqual([...pointer.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(pointer.toString('utf8'), pointerText(s.home, s.nodePath));

  assert.deepEqual((await readdir(s.targets.binDir)).sort(), ['worklog', 'worklog-program.txt', 'worklog.exe']);
  assert.equal(await readFile(path.join(s.targets.binDir, 'worklog.exe'), 'utf8'), EXE_V1);
  assert.equal(await readFile(path.join(s.targets.binDir, 'worklog'), 'utf8'), formatBashWrapper(s.home));
  assert.equal(await readFile(path.join(s.targets.binDir, 'worklog-program.txt'), 'utf8'), pointerText(s.home, s.nodePath));
  assert.equal(runs.length, 1);
  assert.equal(runs[0].env.WORKLOG_ADD_PATH, s.targets.binDir);
  assert.deepEqual(s.logs, []);
});

test('Windows: путь программы с %, & и ! — указатель хранит его как есть, cmd его не читает', async t => {
  const dir = await realTemp('worklog-links-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = path.join(dir, '100% & Worklog!');
  await addVersion(home, V1, ['worklog']);
  const binDir = path.join(dir, 'bin');
  const logs: string[] = [];
  const nodePath = path.join(dir, '%PATH% node', 'node.exe');
  await installProgramLinks({ platform: 'win', home, version: V1, nodePath, shellBin: await shellBinOf(dir), targets: { binDir, skillDirs: [] }, log: message => void logs.push(message), runPowerShell: fakePowerShell([]) });

  assert.equal(await readFile(path.join(home, 'bin', 'worklog-program.txt'), 'utf8'), pointerText(home, nodePath));
  assert.equal(await readFile(path.join(binDir, 'worklog-program.txt'), 'utf8'), pointerText(home, nodePath));
  assert.deepEqual(logs, []);
});

test('Windows: те же байты не переписываются', async t => {
  const s = await setup(t);
  await installWin(s);
  const files = [path.join(s.home, 'bin', 'worklog.exe'), path.join(s.home, 'bin', 'worklog-secrets.exe'), path.join(s.home, 'bin', 'worklog-program.txt'), path.join(s.targets.binDir, 'worklog.exe'), path.join(s.targets.binDir, 'worklog-program.txt'), path.join(s.targets.binDir, 'worklog')];
  const past = new Date('2020-01-01T00:00:00Z');
  for (const file of files) await utimes(file, past, past);
  const fs: LinkFs = {
    ...recordingFs([]),
    copyFile: async () => assert.fail('copyFile'),
    writeFile: async () => assert.fail('writeFile'),
    rename: async () => assert.fail('rename'),
  };
  await installWin(s, { fs });

  for (const file of files) assert.equal((await stat(file)).mtimeMs, past.getTime(), file);
  assert.deepEqual(s.logs, []);
});

test('Windows: новый worklog.exe при работающем прежнем — прежний переименован в .old-<время>, новый рядом; остаток убирается, когда прежний закончил', async t => {
  const s = await setup(t);
  await installWin(s);
  await writeFile(path.join(s.shellBin, 'worklog.exe'), EXE_V2);
  const dirs = [path.join(s.home, 'bin'), s.targets.binDir];
  const fs = heldFs(new Set(dirs.map(dir => path.join(dir, 'worklog.exe'))));
  const before = Date.now();
  await installWin(s, { fs });

  for (const dir of dirs) {
    assert.equal(await readFile(path.join(dir, 'worklog.exe'), 'utf8'), EXE_V2);
    const [old, ...more] = olds(await readdir(dir));
    assert.deepEqual(more, []);
    assert.match(old, /^worklog\.exe\.old-\d+$/);
    const time = Number(old.slice('worklog.exe.old-'.length));
    assert.ok(time >= before && time <= Date.now(), old);
    assert.equal(await readFile(path.join(dir, old), 'utf8'), EXE_V1);
    assert.equal((await readdir(dir)).some(name => name.includes('.tmp-')), false);
  }
  assert.equal(await readFile(path.join(s.home, 'bin', 'worklog-secrets.exe'), 'utf8'), SECRETS_V1);
  assert.deepEqual(s.logs, []);

  // the old ones still run: their removal is only a log line
  await installWin(s, { fs });
  assert.equal(s.logs.length, 2, s.logs.join('\n'));
  for (const line of s.logs) assert.match(line, /worklog\.exe\.old-\d+/);
  for (const dir of dirs) assert.equal(olds(await readdir(dir)).length, 1);

  // they ended: the next install removes them, and what an interrupted copy left
  for (const dir of dirs) await writeFile(path.join(dir, 'worklog.exe.tmp-1-aa'), 'MZ');
  s.logs.length = 0;
  await installWin(s);
  for (const dir of dirs) assert.deepEqual((await readdir(dir)).filter(name => name.includes('.old-') || name.includes('.tmp-')), []);
  assert.deepEqual(s.logs, []);
});

test('Windows: прежний worklog.exe не переименовался — он остаётся, в логе причина', async t => {
  const s = await setup(t);
  await installWin(s);
  await writeFile(path.join(s.shellBin, 'worklog.exe'), EXE_V2);
  const fs: LinkFs = {
    ...recordingFs([]),
    rename: async (from, to) => {
      if (path.basename(String(from)) === 'worklog.exe') throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
      await rename(from, to);
    },
  };
  await installWin(s, { fs });

  for (const dir of [path.join(s.home, 'bin'), s.targets.binDir]) {
    assert.equal(await readFile(path.join(dir, 'worklog.exe'), 'utf8'), EXE_V1);
    assert.equal((await readdir(dir)).some(name => name.includes('.tmp-') || name.includes('.old-')), false);
  }
  // the copy in the command folder follows the one in bin, which stayed
  assert.deepEqual(s.logs, [`${path.join(s.home, 'bin', 'worklog.exe')}: не заменён, прежний остаётся (EIO: i/o error, rename)`]);
});

test('Windows: копия в папке команды — своя и из мёртвой папки программы заменяются, без указателя и живая чужая остаются, PATH тогда не трогается', async t => {
  const s = await setup(t);
  const { binDir } = s.targets;
  await mkdir(binDir, { recursive: true });
  const exe = path.join(binDir, 'worklog.exe');
  const pointer = path.join(binDir, 'worklog-program.txt');

  // ours, of an older install
  await writeFile(exe, 'MZ прежний');
  await writeFile(pointer, pointerText(s.home, 'C:\\old\\node.exe'));
  await installWin(s);
  assert.equal(await readFile(exe, 'utf8'), EXE_V1);
  assert.equal(await readFile(pointer, 'utf8'), pointerText(s.home, s.nodePath));
  assert.deepEqual(s.logs, []);

  // a program folder without app\current
  const gone = path.join(s.dir, 'Старый Worklog');
  await mkdir(path.join(gone, 'app'), { recursive: true });
  await writeFile(exe, 'MZ прежний');
  await writeFile(pointer, pointerText(gone, 'C:\\old\\node.exe'));
  s.logs.length = 0;
  const runs: PowerShellCall[] = [];
  await installWin(s, { runPowerShell: fakePowerShell(runs) });
  assert.equal(await readFile(exe, 'utf8'), EXE_V1);
  assert.equal(await readFile(pointer, 'utf8'), pointerText(s.home, s.nodePath));
  assert.deepEqual(s.logs, [`worklog.exe: заменяю устаревшую команду из ${gone}`]);
  assert.equal(runs.length, 1);

  // another program folder that is still there, and an exe without a pointer
  const other = path.join(s.dir, 'Другой Worklog');
  await addVersion(other, V1, []);
  await writeCurrent(programPaths(other), V1);
  for (const [text, line] of [
    [pointerText(other, 'C:\\other\\node.exe'), `worklog.exe: оставляю, он запускает Worklog из ${other}`],
    [null, `worklog.exe: оставляю, в ${binDir} уже есть worklog.exe не из Worklog`],
    ['home=   \r\nnode=C:\\node.exe\r\n', `worklog.exe: оставляю, в ${binDir} уже есть worklog.exe не из Worklog`],
  ] as const) {
    await writeFile(exe, 'MZ чужой');
    if (text === null) await rm(pointer);
    else await writeFile(pointer, text);
    s.logs.length = 0;
    const foreignRuns: PowerShellCall[] = [];
    await installWin(s, { runPowerShell: fakePowerShell(foreignRuns) });
    assert.equal(await readFile(exe, 'utf8'), 'MZ чужой');
    assert.equal(await exists(pointer), text !== null);
    if (text !== null) assert.equal(await readFile(pointer, 'utf8'), text);
    assert.deepEqual(s.logs, [line]);
    // PATH leads to someone else's command: not ours to add
    assert.deepEqual(foreignRuns, []);
    // the program's own copy is in place all the same
    assert.equal(await readFile(path.join(s.home, 'bin', 'worklog.exe'), 'utf8'), EXE_V1);
  }
});

test('Windows: sh-обёртка для Git Bash — LF, UTF-8 без BOM, папка программы во второй строке, worklog.exe рядом без преобразования путей MSYS', () => {
  const home = 'C:\\Users\\Тест Тестов\\AppData\\Local\\Worklog';
  const text = formatBashWrapper(home);
  assert.equal(text, `#!/bin/sh\n# worklog-program ${home}\nMSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' exec "$(dirname "$0")/worklog.exe" "$@"\n`);
  assert.equal(text.includes('\r'), false);
  assert.notEqual(text.charCodeAt(0), 0xfeff);
  assert.equal(wrapperHome(text), home);
  assert.equal(wrapperHome(text.replaceAll('\n', '\r\n')), home);
  for (const foreign of ['#!/bin/sh\nexec worklog.exe "$@"\n', '#!/bin/sh\n# worklog-program \n', '', '# worklog-program C:\\x\n']) assert.equal(wrapperHome(foreign), null, foreign);
  for (const bad of ['', '  ', 'C:\\a\nb', 'C:\\a\rb']) assert.throws(() => formatBashWrapper(bad));
});

test('Windows: обёртка в папке команды — своя и из мёртвой папки программы переписываются, чужая и живой чужой программы остаются; в bin программы её нет', async t => {
  const s = await setup(t);
  const { binDir } = s.targets;
  const wrapper = path.join(binDir, 'worklog');
  await installWin(s);
  assert.equal(await readFile(wrapper, 'utf8'), formatBashWrapper(s.home));
  assert.equal(await exists(path.join(s.home, 'bin', 'worklog')), false);

  // ours of an older install
  await writeFile(wrapper, `#!/bin/sh\n# worklog-program ${s.home}\nexec "$(dirname "$0")/worklog.exe" "$@"\n`);
  s.logs.length = 0;
  await installWin(s);
  assert.equal(await readFile(wrapper, 'utf8'), formatBashWrapper(s.home));
  assert.deepEqual(s.logs, []);

  // a program folder without app\current
  const gone = path.join(s.dir, 'Старый Worklog');
  await mkdir(path.join(gone, 'app'), { recursive: true });
  await writeFile(wrapper, formatBashWrapper(gone));
  s.logs.length = 0;
  await installWin(s);
  assert.equal(await readFile(wrapper, 'utf8'), formatBashWrapper(s.home));
  assert.deepEqual(s.logs, [`worklog: заменяю устаревшую команду из ${gone}`]);

  const other = path.join(s.dir, 'Другой Worklog');
  await addVersion(other, V1, []);
  await writeCurrent(programPaths(other), V1);
  for (const [text, line] of [
    [formatBashWrapper(other), `worklog: оставляю, он запускает Worklog из ${other}`],
    ['#!/bin/sh\necho мой\n', `worklog: оставляю, в ${binDir} уже есть worklog не из Worklog`],
  ] as const) {
    await writeFile(wrapper, text);
    s.logs.length = 0;
    await installWin(s);
    assert.equal(await readFile(wrapper, 'utf8'), text);
    assert.deepEqual(s.logs, [line]);
    // the exe beside it is ours all the same
    assert.equal(await readFile(path.join(binDir, 'worklog.exe'), 'utf8'), EXE_V1);
  }

  // a folder or a link by that name is not ours either
  await rm(wrapper);
  await mkdir(wrapper);
  s.logs.length = 0;
  await installWin(s);
  assert.equal((await lstat(wrapper)).isDirectory(), true);
  assert.deepEqual(s.logs, [`worklog: оставляю, в ${binDir} уже есть worklog не из Worklog`]);
});

test('Windows: обёртка пишется только вместе со своим worklog.exe в папке команды', async t => {
  // someone else's worklog.exe there: the wrapper would run it
  const s = await setup(t);
  const { binDir } = s.targets;
  await mkdir(binDir, { recursive: true });
  await writeFile(path.join(binDir, 'worklog.exe'), 'MZ чужой');
  await installWin(s);
  assert.equal(await exists(path.join(binDir, 'worklog')), false);
  assert.deepEqual(s.logs, [`worklog.exe: оставляю, в ${binDir} уже есть worklog.exe не из Worklog`]);

  // no worklog.exe in the program's bin yet: no command at all
  const fresh = await setup(t);
  await installWin(fresh, { shellBin: undefined });
  assert.equal(await exists(path.join(fresh.targets.binDir, 'worklog')), false);

  // a failed write of the wrapper is only a log line
  const failing = await setup(t);
  const fs: LinkFs = {
    ...recordingFs([]),
    writeFile: async (file, data, options) => {
      if (path.basename(String(file)).startsWith('worklog.tmp-')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      await writeFile(file, data, options);
    },
  };
  await installWin(failing, { fs });
  assert.equal(await exists(path.join(failing.targets.binDir, 'worklog')), false);
  assert.equal(failing.logs.length, 1, failing.logs.join('\n'));
  assert.match(failing.logs[0], /EACCES/);
  assert.ok(await exists(path.join(failing.targets.binDir, 'worklog.exe')));
});

test('Windows: свои worklog.cmd прежней команды убираются, чужие остаются', async t => {
  const s = await setup(t);
  const { binDir } = s.targets;
  await mkdir(path.join(s.home, 'bin'), { recursive: true });
  await mkdir(binDir, { recursive: true });
  const homeCmd = path.join(s.home, 'bin', 'worklog.cmd');
  const copy = path.join(binDir, 'worklog.cmd');
  const gone = path.join(s.dir, 'Старый Worklog');
  await writeFile(homeCmd, `@echo off\r\nrem worklog-program ${s.home}\r\n`);
  await writeFile(copy, `@echo off\r\nrem worklog-program ${gone}\r\n`);
  await installWin(s);

  assert.equal(await exists(homeCmd), false);
  assert.equal(await exists(copy), false);
  assert.deepEqual(s.logs.sort(), [`${copy}: убран, команда теперь worklog.exe`, `${homeCmd}: убран, команда теперь worklog.exe`].sort());

  const other = path.join(s.dir, 'Другой Worklog');
  await addVersion(other, V1, []);
  await writeCurrent(programPaths(other), V1);
  for (const foreign of ['@echo off\r\necho мой\r\n', `@echo off\r\nrem worklog-program ${other}\r\n`]) {
    await writeFile(copy, foreign);
    s.logs.length = 0;
    await installWin(s);
    assert.equal(await readFile(copy, 'utf8'), foreign);
    assert.deepEqual(s.logs, []);
  }
});

test('Windows: прежняя worklog.cmd остаётся, пока рядом нет своего worklog.exe; остатки чужого worklog.exe не трогаются', async t => {
  const s = await setup(t);
  const { binDir } = s.targets;
  const bin = path.join(s.home, 'bin');
  await mkdir(bin, { recursive: true });
  await mkdir(binDir, { recursive: true });
  const ownCmd = `@echo off\r\nrem worklog-program ${s.home}\r\n`;
  await writeFile(path.join(bin, 'worklog.cmd'), ownCmd);
  await writeFile(path.join(binDir, 'worklog.cmd'), ownCmd);
  // someone else's worklog.exe in the command folder, with what looks like leftovers of a replacement
  await writeFile(path.join(binDir, 'worklog.exe'), 'MZ чужой');
  const leftovers = ['worklog.exe.old-1', 'worklog.exe.tmp-1-aa'];
  for (const name of leftovers) await writeFile(path.join(binDir, name), 'MZ чужой');

  // no shell folder yet: no worklog.exe in bin, the command that works stays
  await installWin(s, { shellBin: undefined });
  assert.equal(await readFile(path.join(bin, 'worklog.cmd'), 'utf8'), ownCmd);
  assert.equal(await readFile(path.join(binDir, 'worklog.cmd'), 'utf8'), ownCmd);

  s.logs.length = 0;
  await installWin(s);
  assert.equal(await exists(path.join(bin, 'worklog.cmd')), false);
  // the folder's worklog.exe is not ours: our worklog.cmd there is still the command
  assert.equal(await readFile(path.join(binDir, 'worklog.cmd'), 'utf8'), ownCmd);
  assert.equal(await readFile(path.join(binDir, 'worklog.exe'), 'utf8'), 'MZ чужой');
  for (const name of leftovers) assert.ok(await exists(path.join(binDir, name)), name);
  assert.deepEqual(s.logs, [`${path.join(bin, 'worklog.cmd')}: убран, команда теперь worklog.exe`, `worklog.exe: оставляю, в ${binDir} уже есть worklog.exe не из Worklog`]);
});

test('Windows: обновление без папки оболочки — молча, в папку команды идёт копия из bin программы', async t => {
  const s = await setup(t);
  await installWin(s);
  await rm(path.join(s.targets.binDir, 'worklog.exe'));
  s.logs.length = 0;
  await installWin(s, { shellBin: null });

  assert.deepEqual(s.logs, []);
  assert.equal(await readFile(path.join(s.targets.binDir, 'worklog.exe'), 'utf8'), EXE_V1);
  assert.equal(await readFile(path.join(s.home, 'bin', 'worklog.exe'), 'utf8'), EXE_V1);
});

test('Windows: нет папки оболочки или в ней нет worklog.exe — строка лога, в папку команды идёт прежняя копия из bin программы', async t => {
  const s = await setup(t);
  await installWin(s);
  const emptyShell = path.join(s.dir, 'пустая оболочка');
  await mkdir(emptyShell);
  for (const shellBin of [undefined, emptyShell]) {
    await rm(path.join(s.targets.binDir, 'worklog.exe'));
    s.logs.length = 0;
    await installWin(s, { shellBin });
    assert.equal(s.logs.length, 1, s.logs.join('\n'));
    assert.match(s.logs[0], /^Папка оболочки: .*worklog\.exe и worklog-secrets\.exe не обновлены$/);
    assert.equal(await readFile(path.join(s.targets.binDir, 'worklog.exe'), 'utf8'), EXE_V1);
  }

  // a program folder without a copy yet: no command in the folder, no PATH
  const fresh = await setup(t);
  const runs: PowerShellCall[] = [];
  await installWin(fresh, { shellBin: undefined, runPowerShell: fakePowerShell(runs) });
  assert.equal(await exists(path.join(fresh.targets.binDir, 'worklog.exe')), false);
  assert.deepEqual(runs, []);
  assert.equal(fresh.logs.length, 2, fresh.logs.join('\n'));
  assert.ok(fresh.logs[1].includes(path.join(fresh.home, 'bin', 'worklog.exe')), fresh.logs.join('\n'));
  // the skills are in place all the same
  assert.ok(await exists(path.join(fresh.targets.skillDirs[0], 'worklog')));
});

test('Windows: навыки — junction: четыре ссылки на копию навыков, SKILL.md читается через неё', async t => {
  const s = await setup(t);
  const [claude, agents] = s.targets.skillDirs;
  const calls: FsCall[] = [];
  await installWin(s, { fs: recordingFs(calls) });

  const made = calls.filter(call => call.op === 'symlink');
  assert.equal(made.length, 4);
  for (const call of made) assert.equal(call.type, 'junction');
  assert.deepEqual(made.map(call => call.path).sort(), [path.join(claude, 'worklog'), path.join(claude, 'worklog-notes'), path.join(agents, 'worklog'), path.join(agents, 'worklog-notes')].sort());
  assert.equal(await readFile(path.join(claude, 'worklog', 'SKILL.md'), 'utf8'), `${V1} worklog`);
});

test('Windows: навыки — junction: своя заменяется удалением и новой junction без rename, чужая остаётся', async t => {
  const s = await setup(t);
  const [claude] = s.targets.skillDirs;
  await installWin(s);

  // ours, to an old copy inside the program folder, and a clone's
  const clone = path.join(s.dir, 'clone');
  await mkdir(path.join(clone, 'skills', 'worklog'), { recursive: true });
  await mkdir(path.join(s.home, 'old-skills', 'worklog-notes'), { recursive: true });
  await rm(path.join(claude, 'worklog'));
  await dirLink(path.join(clone, 'skills', 'worklog'), path.join(claude, 'worklog'));
  await rm(path.join(claude, 'worklog-notes'));
  await dirLink(path.join(s.home, 'old-skills', 'worklog-notes'), path.join(claude, 'worklog-notes'));
  const calls: FsCall[] = [];
  s.logs.length = 0;
  await installWin(s, { fs: recordingFs(calls) });

  const own = path.join(claude, 'worklog-notes');
  assert.deepEqual(calls, [
    { op: 'rm', path: own },
    { op: 'symlink', path: own, type: 'junction' },
  ]);
  assert.equal(await linkTarget(own), path.join(s.home, 'skills', 'worklog-notes'));
  assert.equal(await linkTarget(path.join(claude, 'worklog')), path.join(clone, 'skills', 'worklog'));
  assert.deepEqual(s.logs, [`worklog: оставляю, уже ведёт в ${path.join(clone, 'skills', 'worklog')}`]);
});

test('Windows: PATH — папка уходит в PowerShell только переменной WORKLOG_ADD_PATH, проверка до записи', async t => {
  const s = await setup(t);
  const runs: PowerShellCall[] = [];
  await installWin(s, { runPowerShell: fakePowerShell(runs, { code: 0, stdout: 'added\r\n' }) });

  assert.equal(runs.length, 1);
  const [run] = runs;
  assert.equal(run.bin, winSystemBin(process.env, 'powershell'));
  assert.deepEqual(run.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
  assert.equal(run.args.length, 4);
  const script = run.args[3];
  assert.equal(script.includes(s.targets.binDir), false);
  assert.equal(run.env.WORKLOG_ADD_PATH, s.targets.binDir);
  assert.ok(script.includes('$env:WORKLOG_ADD_PATH'));
  // the raw value, with %VAR% entries unexpanded, and its kind are written back as they were
  assert.ok(script.includes("[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)"), script);
  const read = script.indexOf("$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')");
  assert.ok(script.includes("$key.GetValueKind('Path')"), script);
  assert.ok(script.includes('[Microsoft.Win32.RegistryValueKind]::ExpandString'), script);
  assert.ok(script.includes('[Environment]::ExpandEnvironmentVariables($part)'), script);
  const present = script.indexOf("'present'");
  const write = script.indexOf("$key.SetValue('Path', $next, $kind)");
  const broadcast = script.indexOf("[Environment]::SetEnvironmentVariable('WORKLOG_PATH_REFRESH', $null, 'User')");
  assert.ok(write < broadcast, script);
  assert.equal(script.includes("GetEnvironmentVariable('Path'"), false);
  assert.equal(script.includes("SetEnvironmentVariable('Path'"), false);
  assert.ok(read >= 0 && read < present && present < write, script);
  assert.equal(script.includes('setx'), false);
  // a failed .NET call ends the script with code 1, and a missing key says so
  assert.ok(script.startsWith("$ErrorActionPreference = 'Stop'; "), script);
  assert.ok(script.includes("if ($null -eq $key) { throw "), script);
  assert.equal(script.includes('"'), false);
  assert.equal(s.logs.length, 1);
  assert.match(s.logs[0], /PATH пользователя/);
  assert.ok(s.logs[0].includes(s.targets.binDir));
});

test('Windows: PATH уже содержит папку — ничего не меняется и не пишется в лог', async t => {
  const s = await setup(t);
  const runs: PowerShellCall[] = [];
  await installWin(s, { runPowerShell: fakePowerShell(runs, { code: 0, stdout: 'present\r\n' }) });

  assert.equal(runs.length, 1);
  assert.deepEqual(s.logs, []);
});

test('Windows: сбой PowerShell — только строка в лог, команда и навыки на месте', async t => {
  for (const runPowerShell of [fakePowerShell([], { code: 1, stdout: '', stderr: 'Отказано в доступе' }), async () => Promise.reject(new Error('spawn EACCES'))]) {
    const s = await setup(t);
    await installWin(s, { runPowerShell });

    assert.equal(s.logs.length, 1, s.logs.join('\n'));
    assert.match(s.logs[0], /^PATH пользователя/);
    assert.ok(await exists(path.join(s.targets.binDir, 'worklog.exe')));
    assert.ok(await exists(path.join(s.targets.skillDirs[0], 'worklog')));
  }
});

test('на маке PowerShell не запускается, папка оболочки не читается, worklog.exe не пишется', { skip: WIN_SKIP && 'ветка мака: настоящие symlink, sh-скрипты и биты прав — на Windows нужны привилегии или их нет' }, async t => {
  const s = await setup(t);
  await installProgramLinks({ platform: 'mac', home: s.home, version: V1, nodePath: s.nodePath, shellBin: s.shellBin, targets: s.targets, log: message => void s.logs.push(message), runPowerShell: async () => assert.fail('PowerShell на маке') });

  assert.deepEqual(await readdir(path.join(s.home, 'bin')), ['worklog']);
  assert.deepEqual(await readdir(s.targets.binDir), ['worklog']);
  assert.deepEqual(s.logs, []);
});

test('agentCliCommand: программа на Windows — полный путь к своей worklog.exe, не поиск по PATH; клон и мак — как раньше', () => {
  assert.equal(agentCliCommand('win', 'program', 'C:\\Users\\Тест Тестов\\AppData\\Local\\Worklog'), 'C:\\Users\\Тест Тестов\\AppData\\Local\\Worklog\\bin\\worklog.exe');
  assert.equal(agentCliCommand('win', 'clone', 'C:\\Users\\Тест Тестов\\AppData\\Local\\Worklog'), 'worklog');
  assert.equal(agentCliCommand('mac', 'program', '/Users/test/Library/Application Support/Worklog'), '~/.local/bin/worklog');
  assert.equal(agentCliCommand('mac', 'clone', '/Users/test/Library/Application Support/Worklog'), '~/.local/bin/worklog');
});

/** HKCU\Environment\Path as the registry holds it, %…% unexpanded; null: there is none */
interface UserPath {
  kind: string;
  value: string;
}

const PATH_ABSENT = 'absent';

// the value crosses PowerShell as base64 of UTF-16: no console code page on the way
function readUserPath(): UserPath | null {
  const script = `$ErrorActionPreference = 'Stop'; $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment'); if ($null -eq $key -or -not ($key.GetValueNames() -contains 'Path')) { '${PATH_ABSENT}' } else { $key.GetValueKind('Path').ToString() + ' ' + [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes([string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames'))) }`;
  const result = spawnSync(winSystemBin(process.env, 'powershell'), ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  const [kind = '', encoded = ''] = result.stdout.trim().split(' ');
  return kind === PATH_ABSENT ? null : { kind, value: Buffer.from(encoded, 'base64').toString('utf16le') };
}

function writeUserPath(next: UserPath | null): void {
  const script = `$ErrorActionPreference = 'Stop'; $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true); if ($env:WORKLOG_CI_PATH_KIND -eq '${PATH_ABSENT}') { $key.DeleteValue('Path', $false) } else { $key.SetValue('Path', [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String([string]$env:WORKLOG_CI_PATH_VALUE)), [Microsoft.Win32.RegistryValueKind]$env:WORKLOG_CI_PATH_KIND) }`;
  const env = { ...process.env, WORKLOG_CI_PATH_KIND: next?.kind ?? PATH_ABSENT, WORKLOG_CI_PATH_VALUE: Buffer.from(next?.value ?? '', 'utf16le').toString('base64') };
  const result = spawnSync(winSystemBin(process.env, 'powershell'), ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(result.status, 0, result.stderr);
}

test('настоящий реестр: PATH пользователя — папка добавляется один раз, %…% не раскрываются, тип значения прежний', { skip: !REAL_WINDOWS && NOT_REAL_WINDOWS }, async t => {
  const probe = '%USERPROFILE%\\worklog-ci-probe';
  const saved = readUserPath();
  try {
    for (const kind of ['ExpandString', 'String']) {
      const s = await setup(t);
      const binDir = path.join(s.dir, 'Папка команды');
      const before = saved?.value ?? '';
      const seeded = before === '' || before.endsWith(';') ? `${before}${probe}` : `${before};${probe}`;
      writeUserPath({ kind, value: seeded });
      // the real PowerShell of installProgramLinks, twice
      const install = (): Promise<void> => installProgramLinks({ platform: 'win', home: s.home, version: V1, nodePath: s.nodePath, targets: { binDir, skillDirs: [] }, log: message => void s.logs.push(message), shellBin: s.shellBin });
      await install();
      assert.equal(s.logs.length, 1, s.logs.join('\n'));
      assert.match(s.logs[0], /^PATH пользователя: добавлена /);
      await install();
      assert.equal(s.logs.length, 1, s.logs.join('\n'));

      const after = readUserPath();
      assert.equal(after?.kind, kind);
      assert.equal(after.value.split(';').filter(part => part === binDir).length, 1);
      assert.equal(after.value, `${seeded};${binDir}`);
    }
  } finally {
    writeUserPath(saved);
  }
  assert.deepEqual(readUserPath(), saved);
});
