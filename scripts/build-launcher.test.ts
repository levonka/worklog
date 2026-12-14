import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, appendFile, chmod, cp, mkdir, mkdtemp, readdir, readFile, readlink, rm, writeFile } from 'node:fs/promises';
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
