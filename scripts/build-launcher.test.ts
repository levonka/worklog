import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { access, appendFile, chmod, cp, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { launcherSourceHash } from '../server/app-bundle.ts';

const run = promisify(execFile);
const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const MAC_ONLY = process.platform === 'darwin' ? false : 'Worklog.app собирается только на macOS: plutil, sips, iconutil, codesign';

// stands in for swiftc: logs the call and writes an executable where -o points; SWIFTC_FAIL makes it fail
const SWIFTC_STUB = `#!/bin/sh
printf 'swiftc %s\\n' "$*" >> "$SWIFTC_LOG"
if [ -n "$SWIFTC_FAIL" ]; then echo 'error: сборка упала' >&2; exit 1; fi
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then printf '#!/bin/sh\\nexit 0\\n' > "$2"; chmod 755 "$2"; fi
  shift
done
`;

interface Setup {
  root: string;
  home: string;
  app: string;
  build: (args?: string[], extra?: NodeJS.ProcessEnv) => Promise<{ stdout: string; stderr: string }>;
  swiftcCalls: () => Promise<string[]>;
}

async function setup(t: TestContext, rootName = 'worklog'): Promise<Setup> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-launcher-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, rootName);
  const home = path.join(dir, 'home');
  await mkdir(path.join(home, 'Desktop'), { recursive: true });
  await cp(path.join(ROOT_DIR, 'scripts'), path.join(root, 'scripts'), { recursive: true });
  await cp(path.join(ROOT_DIR, 'launcher'), path.join(root, 'launcher'), { recursive: true });
  const swiftc = path.join(dir, 'swiftc');
  const log = path.join(dir, 'swiftc.log');
  await writeFile(swiftc, SWIFTC_STUB);
  await chmod(swiftc, 0o755);
  await writeFile(log, '');
  const env = { ...process.env, HOME: home, WORKLOG_SWIFTC: swiftc, SWIFTC_LOG: log, WORKLOG_APP_DIR: '' };
  const build = (args: string[] = [], extra: NodeJS.ProcessEnv = {}) => run('zsh', [path.join(root, 'scripts', 'build-launcher.sh'), ...args], { env: { ...env, ...extra } });
  const swiftcCalls = async () => (await readFile(log, 'utf8')).split('\n').filter(line => line !== '');
  return { root, home, app: path.join(home, 'Applications', 'Worklog.app'), build, swiftcCalls };
}

async function plistValue(app: string, key: string): Promise<string> {
  const { stdout } = await run('plutil', ['-extract', key, 'raw', '-o', '-', path.join(app, 'Contents', 'Info.plist')]);
  return stdout.trimEnd();
}

async function exists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false,
  );
}

async function realRoot(root: string): Promise<string> {
  // zsh's ${0:A} resolves /var to /private/var
  const { stdout } = await run('realpath', [root]);
  return stdout.trimEnd();
}

/** the Desktop launcher of earlier versions: an applet running a clone's start.sh */
async function legacyApplet(home: string, root: string): Promise<string> {
  const applet = path.join(home, 'Desktop', 'Worklog.app');
  const script = path.join(root, 'scripts', 'start.sh').replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  await run('osacompile', ['-o', applet, '-e', `do shell script quoted form of "${script}"`]);
  return applet;
}

test('build-launcher.sh builds Worklog.app with the clone path and the source hash', { skip: MAC_ONLY }, async t => {
  const { root, app, build } = await setup(t, 'проект "в кавычках" \\ с косой');

  const { stdout } = await build();

  assert.equal(await plistValue(app, 'CFBundleIdentifier'), 'local.worklog.app');
  assert.equal(await plistValue(app, 'CFBundleName'), 'Worklog');
  assert.equal(await plistValue(app, 'CFBundleVersion'), '1');
  assert.equal(await plistValue(app, 'WorklogRoot'), await realRoot(root));
  assert.match(await plistValue(app, 'WorklogSourceHash'), /^[0-9a-f]{64}$/);
  assert.equal(await plistValue(app, 'NSAppTransportSecurity.NSAllowsLocalNetworking'), 'true');
  assert.ok(await exists(path.join(app, 'Contents', 'MacOS', 'Worklog')));
  assert.ok(await exists(path.join(app, 'Contents', 'Resources', 'Worklog.icns')));
  assert.equal(stdout.trimEnd().split('\n').at(-1), `Собрано ${app}`);
});

test('build-launcher.sh creates the Applications folder', { skip: MAC_ONLY }, async t => {
  const { home, build } = await setup(t);
  assert.equal(await exists(path.join(home, 'Applications')), false);

  await build();

  assert.deepEqual(await readdir(path.join(home, 'Applications')), ['Worklog.app']);
});

test('build-launcher.sh skips the build when nothing changed', { skip: MAC_ONLY }, async t => {
  const { app, build, swiftcCalls } = await setup(t);
  await build();

  const { stdout } = await build();

  assert.equal((await swiftcCalls()).length, 1);
  assert.equal(stdout.trimEnd(), `Worklog.app уже собрано: ${app}`);
});

test('build-launcher.sh rebuilds when a launcher file changed', { skip: MAC_ONLY }, async t => {
  const { root, app, build, swiftcCalls } = await setup(t);
  await build();
  const before = await plistValue(app, 'WorklogSourceHash');

  await appendFile(path.join(root, 'launcher', 'Worklog.swift'), '\n// changed\n');
  await build();

  assert.equal((await swiftcCalls()).length, 2);
  assert.notEqual(await plistValue(app, 'WorklogSourceHash'), before);
});

test('build-launcher.sh keeps the previous app when swiftc fails', { skip: MAC_ONLY }, async t => {
  const { root, home, app, build } = await setup(t);
  await build();
  const before = await plistValue(app, 'WorklogSourceHash');
  await appendFile(path.join(root, 'launcher', 'Worklog.swift'), '\n// changed\n');

  await assert.rejects(build([], { SWIFTC_FAIL: '1' }), (error: unknown) => error instanceof Error && 'stderr' in error && String(error.stderr).includes('сборка упала'));

  assert.equal(await plistValue(app, 'WorklogSourceHash'), before);
  assert.deepEqual(await readdir(path.join(home, 'Applications')), ['Worklog.app']);
});

test('build-launcher.sh leaves a foreign Worklog.app alone', { skip: MAC_ONLY }, async t => {
  const { app, build, swiftcCalls } = await setup(t);
  const plist = path.join(app, 'Contents', 'Info.plist');
  await mkdir(path.dirname(plist), { recursive: true });
  await run('plutil', ['-create', 'xml1', plist]);
  await run('plutil', ['-insert', 'CFBundleIdentifier', '-string', 'com.example.other', plist]);

  await assert.rejects(build(), (error: unknown) => error instanceof Error && 'stderr' in error && String(error.stderr).includes('уже есть и это не Worklog'));

  assert.equal(await plistValue(app, 'CFBundleIdentifier'), 'com.example.other');
  assert.deepEqual(await swiftcCalls(), []);
});

test('build-launcher.sh removes our Desktop launcher', { skip: MAC_ONLY }, async t => {
  const { root, home, build } = await setup(t);
  const applet = await legacyApplet(home, await realRoot(root));

  const { stdout } = await build();

  assert.equal(await exists(applet), false);
  assert.ok(stdout.includes(`Убрано: ${applet}`), stdout);
});

test('build-launcher.sh keeps a foreign Worklog.app on the Desktop', { skip: MAC_ONLY }, async t => {
  const { home, build } = await setup(t);
  const foreign = path.join(home, 'Desktop', 'Worklog.app', 'Contents', 'Info.plist');
  await mkdir(path.dirname(foreign), { recursive: true });
  await writeFile(foreign, 'чужое приложение');

  await build();

  assert.equal(await readFile(foreign, 'utf8'), 'чужое приложение');
});

test('build-launcher.sh --update does nothing without an app of this clone', { skip: MAC_ONLY }, async t => {
  const { app, build, swiftcCalls } = await setup(t);

  const { stdout } = await build(['--update']);

  assert.equal(stdout, '');
  assert.equal(await exists(app), false);
  assert.deepEqual(await swiftcCalls(), []);
});

test('build-launcher.sh --update leaves an app of another clone alone', { skip: MAC_ONLY }, async t => {
  const { root, home, app, build, swiftcCalls } = await setup(t);
  const other = path.join(path.dirname(root), 'another');
  await cp(root, other, { recursive: true });
  await run('zsh', [path.join(other, 'scripts', 'build-launcher.sh')], { env: { ...process.env, HOME: home, WORKLOG_APP_DIR: '', WORKLOG_SWIFTC: path.join(path.dirname(root), 'swiftc'), SWIFTC_LOG: path.join(path.dirname(root), 'swiftc.log') } });

  await build(['--update']);

  assert.equal(await plistValue(app, 'WorklogRoot'), await realRoot(other));
  assert.equal((await swiftcCalls()).length, 1);
});

test('build-launcher.sh --update rebuilds an app of this clone', { skip: MAC_ONLY }, async t => {
  const { root, build, swiftcCalls } = await setup(t);
  await build();
  await appendFile(path.join(root, 'launcher', 'Worklog.swift'), '\n// changed\n');

  await build(['--update']);

  assert.equal((await swiftcCalls()).length, 2);
});

test('build-launcher.sh writes the source hash the server computes', { skip: MAC_ONLY }, async t => {
  const { root, app, build } = await setup(t, 'проект "в кавычках" \\ с косой');

  await build();

  assert.equal(await plistValue(app, 'WorklogSourceHash'), await launcherSourceHash(await realRoot(root)));
});

test('build-launcher.sh puts a link to the app on the Desktop', { skip: MAC_ONLY }, async t => {
  const { home, app, build } = await setup(t);

  const { stdout } = await build();

  assert.equal(await readlink(path.join(home, 'Desktop', 'Worklog')), app);
  assert.ok(stdout.includes(`Ссылка на рабочем столе: ${path.join(home, 'Desktop', 'Worklog')}`), stdout);
});

test('build-launcher.sh brings the Desktop link back when the app is already built', { skip: MAC_ONLY }, async t => {
  const { home, app, build } = await setup(t);
  await build();
  await rm(path.join(home, 'Desktop', 'Worklog'));

  await build();

  assert.equal(await readlink(path.join(home, 'Desktop', 'Worklog')), app);
});

test('build-launcher.sh keeps something else called Worklog on the Desktop', { skip: MAC_ONLY }, async t => {
  const { home, build } = await setup(t);
  await writeFile(path.join(home, 'Desktop', 'Worklog'), 'чужой файл');

  await build();

  assert.equal(await readFile(path.join(home, 'Desktop', 'Worklog'), 'utf8'), 'чужой файл');
});

test('build-launcher.sh --update does not bring back a removed Desktop link', { skip: MAC_ONLY }, async t => {
  const { root, home, build } = await setup(t);
  await build();
  await rm(path.join(home, 'Desktop', 'Worklog'));
  await appendFile(path.join(root, 'launcher', 'Worklog.swift'), '\n// changed\n');

  await build(['--update']);

  assert.equal(await exists(path.join(home, 'Desktop', 'Worklog')), false);
});

interface ProgramSetup extends Setup {
  node: string;
  content: string;
  out: string;
  outApp: string;
  programArgs: (overrides?: Record<string, string | null>) => string[];
}

/** a stub node, a tiny content folder (with what a clone also has) and an empty --out */
async function programSetup(t: TestContext): Promise<ProgramSetup> {
  const base = await setup(t);
  const dir = path.dirname(base.root);
  const node = path.join(dir, 'node-dist', 'bin', 'node');
  await mkdir(path.dirname(node), { recursive: true });
  await writeFile(node, '#!/bin/sh\necho v24.2.0\n');
  await chmod(node, 0o755);
  const content = path.join(dir, 'content');
  await mkdir(path.join(content, 'server'), { recursive: true });
  await writeFile(path.join(content, 'server', 'program-launch-main.ts'), '// launcher\n');
  await writeFile(path.join(content, 'package.json'), '{ "version": "2026.12.20" }\n');
  const out = path.join(dir, 'out');
  const values: Record<string, string> = { arch: 'arm64', node, content, version: '2026.12.20', out };
  const programArgs = (overrides: Record<string, string | null> = {}) => {
    const args = ['--program'];
    for (const [name, value] of Object.entries({ ...values, ...overrides })) {
      if (value !== null) args.push(`--${name}`, value);
    }
    return args;
  };
  return { ...base, node, content, out, outApp: path.join(out, 'Worklog.app'), programArgs };
}

function failsWith(text: string): (error: unknown) => boolean {
  return error => error instanceof Error && 'code' in error && error.code === 1 && 'stderr' in error && String(error.stderr).includes(text);
}

test('build-launcher.sh --program собирает программу со встроенным Node и содержимым', { skip: MAC_ONLY }, async t => {
  const { home, out, outApp, build, swiftcCalls, programArgs } = await programSetup(t);

  const { stdout } = await build(programArgs());

  const resources = path.join(outApp, 'Contents', 'Resources');
  const node = path.join(resources, 'node', 'bin', 'node');
  await access(node, constants.X_OK);
  assert.equal((await run(node)).stdout, 'v24.2.0\n');
  assert.equal(await readFile(path.join(resources, 'content', 'server', 'program-launch-main.ts'), 'utf8'), '// launcher\n');
  assert.ok(await exists(path.join(resources, 'Worklog.icns')));
  assert.ok(await exists(path.join(outApp, 'Contents', 'MacOS', 'Worklog')));
  assert.equal(await plistValue(outApp, 'CFBundleIdentifier'), 'local.worklog.program');
  assert.equal(await plistValue(outApp, 'CFBundleShortVersionString'), '2026.12.20');
  assert.equal(await plistValue(outApp, 'CFBundleVersion'), '2026.12.20');
  assert.equal(await plistValue(outApp, 'WorklogMode'), 'program');
  assert.equal(await plistValue(outApp, 'WorklogShellVersion'), '2026.12.20');
  await assert.rejects(plistValue(outApp, 'WorklogRoot'));
  await assert.rejects(plistValue(outApp, 'WorklogSourceHash'));
  assert.match((await swiftcCalls()).join('\n'), / -target arm64-apple-macos14\.0 /);
  await run('codesign', ['--verify', '--strict', outApp]);
  assert.deepEqual(await readdir(out), ['Worklog.app']);
  assert.equal(await exists(path.join(home, 'Applications')), false);
  assert.deepEqual(await readdir(path.join(home, 'Desktop')), []);
  assert.equal(stdout.trimEnd().split('\n').at(-1), `Собрано ${outApp}`);
});

test('build-launcher.sh --program --arch x86_64 собирает под Intel', { skip: MAC_ONLY }, async t => {
  const { build, swiftcCalls, programArgs } = await programSetup(t);

  await build(programArgs({ arch: 'x86_64' }));

  assert.match((await swiftcCalls()).join('\n'), / -target x86_64-apple-macos14\.0 /);
});

test('build-launcher.sh --program не берёт из содержимого .git, data, logs, node_modules и ссылки наружу', { skip: MAC_ONLY }, async t => {
  const { content, outApp, build, programArgs } = await programSetup(t);
  for (const dir of ['.git', 'data', 'logs', 'node_modules', path.join('web', 'node_modules')]) {
    await mkdir(path.join(content, dir), { recursive: true });
    await writeFile(path.join(content, dir, 'file'), 'лишнее');
  }
  await writeFile(path.join(content, 'web', 'index.html'), 'окно');
  const outside = path.join(path.dirname(content), 'outside.txt');
  await writeFile(outside, 'снаружи');
  await symlink(outside, path.join(content, 'server', 'outside.txt'));
  await symlink('program-launch-main.ts', path.join(content, 'server', 'inside.ts'));

  await build(programArgs());

  const copied = path.join(outApp, 'Contents', 'Resources', 'content');
  assert.deepEqual((await readdir(copied)).sort(), ['package.json', 'server', 'web']);
  assert.deepEqual(await readdir(path.join(copied, 'web')), ['index.html']);
  assert.deepEqual((await readdir(path.join(copied, 'server'))).sort(), ['inside.ts', 'program-launch-main.ts']);
});

test('build-launcher.sh --program без обязательного аргумента завершается с кодом 1 и называет его', { skip: MAC_ONLY }, async t => {
  const { out, build, swiftcCalls, programArgs } = await programSetup(t);

  for (const name of ['arch', 'node', 'content', 'version', 'out']) {
    await assert.rejects(build(programArgs({ [name]: null })), failsWith(`--${name}`), name);
  }

  assert.deepEqual(await swiftcCalls(), []);
  assert.equal(await exists(out), false);
});

test('build-launcher.sh --program с неизвестной архитектурой завершается с кодом 1', { skip: MAC_ONLY }, async t => {
  const { build, swiftcCalls, programArgs } = await programSetup(t);

  await assert.rejects(build(programArgs({ arch: 'x64' })), failsWith('arm64 или x86_64'));

  assert.deepEqual(await swiftcCalls(), []);
});

test('build-launcher.sh --program с версией не в виде ГГГГ.ММ.ДД[.N] завершается с кодом 1', { skip: MAC_ONLY }, async t => {
  const { build, swiftcCalls, programArgs } = await programSetup(t);

  for (const version of ['1.0', '2026.12.1', '2026.12.20-beta', 'v2026.12.20']) {
    await assert.rejects(build(programArgs({ version })), failsWith('ГГГГ.ММ.ДД'), version);
  }
  await build(programArgs({ version: '2026.12.20.2' }));

  assert.equal((await swiftcCalls()).length, 1);
});

test('build-launcher.sh --program без бинаря node или без запускальщика в содержимом завершается с кодом 1', { skip: MAC_ONLY }, async t => {
  const { content, build, swiftcCalls, programArgs } = await programSetup(t);

  await assert.rejects(build(programArgs({ node: path.join(content, 'нет-node') })), failsWith('нет-node'));
  await assert.rejects(build(programArgs({ content: path.join(content, 'server') })), failsWith('program-launch-main.ts'));

  assert.deepEqual(await swiftcCalls(), []);
});

test('build-launcher.sh --program не заменяет чужой Worklog.app и заменяет свою прежнюю сборку', { skip: MAC_ONLY }, async t => {
  const { outApp, build, swiftcCalls, programArgs } = await programSetup(t);
  const plist = path.join(outApp, 'Contents', 'Info.plist');
  await mkdir(path.dirname(plist), { recursive: true });
  await run('plutil', ['-create', 'xml1', plist]);
  await run('plutil', ['-insert', 'CFBundleIdentifier', '-string', 'com.example.other', plist]);

  await assert.rejects(build(programArgs()), failsWith('уже есть и это не Worklog'));
  assert.equal(await plistValue(outApp, 'CFBundleIdentifier'), 'com.example.other');
  assert.deepEqual(await swiftcCalls(), []);

  await rm(outApp, { recursive: true });
  await build(programArgs({ version: '2026.12.20' }));
  await build(programArgs({ version: '2026.12.21' }));
  assert.equal(await plistValue(outApp, 'WorklogShellVersion'), '2026.12.21');
  assert.deepEqual(await readdir(path.dirname(outApp)), ['Worklog.app']);
});

/** the program built into the clone's target folder, as if moved to ~/Applications */
async function programAt(app: string, t: TestContext): Promise<void> {
  const { outApp, build, programArgs } = await programSetup(t);
  await build(programArgs());
  await mkdir(path.dirname(app), { recursive: true });
  await cp(outApp, app, { recursive: true, verbatimSymlinks: true });
}

test('build-launcher.sh клона не заменяет программу на своём месте', { skip: MAC_ONLY }, async t => {
  const { app, build, swiftcCalls } = await setup(t);
  await programAt(app, t);

  await assert.rejects(build(), failsWith('уже есть и это не Worklog'));

  assert.equal(await plistValue(app, 'CFBundleIdentifier'), 'local.worklog.program');
  assert.equal(await plistValue(app, 'WorklogMode'), 'program');
  assert.deepEqual(await swiftcCalls(), []);
});

test('build-launcher.sh --update ничего не делает, когда на месте программа', { skip: MAC_ONLY }, async t => {
  const { app, build, swiftcCalls } = await setup(t);
  await programAt(app, t);

  const { stdout, stderr } = await build(['--update']);

  assert.equal(stdout, '');
  assert.equal(stderr, '');
  assert.equal(await plistValue(app, 'CFBundleIdentifier'), 'local.worklog.program');
  assert.deepEqual(await swiftcCalls(), []);
});

const SWIFTC_MISSING = MAC_ONLY || (spawnSync('swiftc', ['--version']).status === 0 ? false : 'нет swiftc');

test('launcher/Worklog.swift компилируется настоящим swiftc под macOS 14', { skip: SWIFTC_MISSING }, async () => {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  await run('swiftc', ['-typecheck', '-target', `${arch}-apple-macos14.0`, path.join(ROOT_DIR, 'launcher', 'Worklog.swift')]);
});
