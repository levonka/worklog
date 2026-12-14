import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { buildProgramWin, findIscc, INSTALLER_SCRIPT, programWinArgs } from './build-program-win.ts';
import type { ProgramWinDeps } from './build-program-win.ts';
import { tarCommand } from './fetch-node.ts';

const VERSION = '2026.12.14';
const NODE_VERSION = '24.24.0';
/** what a version cannot run without, as server/content-dir.ts checks it */
const CONTENT_FILES = ['server/main.ts', 'cli/worklog.ts', 'web/dist/web/browser/index.html'];
const SUMS = { 'darwin-arm64': 'a'.repeat(64), 'darwin-x64': 'b'.repeat(64), 'win-x64': 'c'.repeat(64) };
const INSTALLER = 'Worklog-setup-win-x64.exe';

/** what `dotnet publish` of each project leaves, .pdb included */
const PUBLISHED: Record<string, string[]> = {
  Worklog: [
    'Worklog.exe',
    'Worklog.exe.config',
    'Worklog.pdb',
    'Microsoft.Web.WebView2.Core.dll',
    'Microsoft.Web.WebView2.WinForms.dll',
    'runtimes/win-arm64/native/WebView2Loader.dll',
    'runtimes/win-x64/native/WebView2Loader.dll',
  ],
  WorklogCli: ['worklog.exe', 'worklog.exe.config', 'worklog.pdb'],
  WorklogSecrets: ['worklog-secrets.exe', 'worklog-secrets.exe.config', 'worklog-secrets.pdb'],
};

interface Calls {
  fetchNode: { version: string; platform: string; arch: string; expectedSha256: string | undefined }[];
  publish: { project: string; args: string[] }[];
  iscc: string[][];
}

/** a release folder with the content archive, as `npm run content` leaves it */
function releaseDir(t: TestContext, version = VERSION, without: string[] = [], archiveVersion = VERSION): string {
  const dir = mkdtempSync(join(tmpdir(), 'wl-program-win-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stage = join(dir, 'stage');
  mkdirSync(stage);
  writeFileSync(join(stage, 'package.json'), `${JSON.stringify({ name: 'worklog', version }, null, 2)}\n`);
  for (const file of ['server/program-launch-main.ts', ...CONTENT_FILES].filter(file => !without.includes(file))) {
    mkdirSync(join(stage, file, '..'), { recursive: true });
    writeFileSync(join(stage, file), file === 'server/program-launch-main.ts' ? '// launcher\n' : '');
  }
  const release = join(dir, 'release');
  mkdirSync(release);
  const top = readdirSync(stage).sort();
  const tar = spawnSync(tarCommand(), ['-czf', join(release, `worklog-content-${archiveVersion}.tar.gz`), '-C', stage, ...top], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  assert.equal(tar.status, 0);
  return release;
}

/** stands in for fetchNode, dotnet and ISCC: a fake node.exe, the files publish leaves, an installer */
function stubs(release: string): { deps: ProgramWinDeps; calls: Calls } {
  const calls: Calls = { fetchNode: [], publish: [], iscc: [] };
  const deps: ProgramWinDeps = {
    async fetchNode(opts) {
      calls.fetchNode.push({ version: opts.version, platform: opts.platform, arch: opts.arch, expectedSha256: opts.expectedSha256 });
      const dir = join(opts.outDir, `node-${opts.platform}-${opts.arch}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'node.exe'), 'MZ node');
      writeFileSync(join(dir, 'LICENSE'), 'node license');
      return join(dir, 'node.exe');
    },
    publish(opts) {
      calls.publish.push({ project: opts.project, args: opts.args });
      for (const file of PUBLISHED[opts.project] ?? []) {
        mkdirSync(join(opts.out, file, '..'), { recursive: true });
        writeFileSync(join(opts.out, file), `${opts.project} ${file}`);
      }
    },
    iscc(args) {
      calls.iscc.push(args);
      writeFileSync(join(release, INSTALLER), 'MZ setup');
    },
  };
  return { deps, calls };
}

/** every file under `dir`, with `/` separators */
function files(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

function build(release: string, deps: ProgramWinDeps, extra: { version?: string; installer?: boolean; nodeSums?: Record<string, string> } = {}) {
  return buildProgramWin({ version: extra.version ?? VERSION, releaseDir: release, nodeVersion: NODE_VERSION, nodeSums: extra.nodeSums ?? SUMS, installer: extra.installer ?? false, deps });
}

test('программа для Windows: папка release/win-x64/Worklog — окно в корне, node, content, bin, без .pdb', async t => {
  const release = releaseDir(t);
  const { deps, calls } = stubs(release);
  const result = await build(release, deps);
  const folder = join(release, 'win-x64', 'Worklog');
  assert.deepEqual(result, { folder, installer: null });
  assert.deepEqual(files(folder), [
    'Microsoft.Web.WebView2.Core.dll',
    'Microsoft.Web.WebView2.WinForms.dll',
    'Worklog.exe',
    'Worklog.exe.config',
    'bin/worklog-secrets.exe',
    'bin/worklog-secrets.exe.config',
    'bin/worklog.exe',
    'bin/worklog.exe.config',
    'content/cli/worklog.ts',
    'content/package.json',
    'content/server/main.ts',
    'content/server/program-launch-main.ts',
    'content/web/dist/web/browser/index.html',
    'node/LICENSE',
    'node/node.exe',
    'runtimes/win-arm64/native/WebView2Loader.dll',
    'runtimes/win-x64/native/WebView2Loader.dll',
  ]);
  assert.equal(readFileSync(join(folder, 'node', 'node.exe'), 'utf8'), 'MZ node');
  assert.equal(readFileSync(join(folder, 'bin', 'worklog.exe'), 'utf8'), 'WorklogCli worklog.exe');
  assert.equal(readFileSync(join(folder, 'content', 'server', 'program-launch-main.ts'), 'utf8'), '// launcher\n');
  assert.deepEqual(calls.fetchNode, [{ version: NODE_VERSION, platform: 'win', arch: 'x64', expectedSha256: SUMS['win-x64'] }]);
  assert.deepEqual(calls.iscc, []);
  assert.deepEqual(readdirSync(release).sort(), ['win-x64', `worklog-content-${VERSION}.tar.gz`]);
  assert.deepEqual(readdirSync(join(release, 'win-x64')), ['Worklog']);
});

test('программа для Windows: dotnet publish трёх проектов, Release, числовая версия и версия выпуска', async t => {
  const release = releaseDir(t);
  const { deps, calls } = stubs(release);
  await build(release, deps);
  assert.deepEqual(
    calls.publish.map(call => call.project),
    ['Worklog', 'WorklogCli', 'WorklogSecrets'],
  );
  for (const { project, args } of calls.publish) {
    assert.equal(args[0], 'publish');
    assert.equal(args[1], join(INSTALLER_SCRIPT, '..', project, `${project}.csproj`));
    for (const arg of ['-p:Version=2026.12.14', '-p:InformationalVersion=2026.12.14', '-p:ContinuousIntegrationBuild=true']) assert.ok(args.includes(arg), `${project}: ${arg}`);
    assert.equal(args[args.indexOf('-c') + 1], 'Release');
    assert.ok(args.includes('-o'), project);
  }
});

test('программа для Windows: версия с номером и нулями — Version числами, InformationalVersion как есть', async t => {
  const release = releaseDir(t, '2026.01.05.7', [], '2026.01.05.7');
  const { deps, calls } = stubs(release);
  await build(release, deps, { version: '2026.01.05.7' });
  const args = calls.publish[0]?.args ?? [];
  assert.ok(args.includes('-p:Version=2026.1.5.7'), args.join(' '));
  assert.ok(args.includes('-p:InformationalVersion=2026.01.05.7'), args.join(' '));
});

test('программа для Windows: часть версии больше 65535 — ошибка до загрузки и сборки', async t => {
  const release = releaseDir(t);
  const { deps, calls } = stubs(release);
  await assert.rejects(build(release, deps, { version: '2026.12.14.70000' }), /65535/);
  assert.deepEqual(calls, { fetchNode: [], publish: [], iscc: [] });
});

test('программа для Windows: установщик — ISCC с версией, папкой, release и именем, путь к нему в ответе', async t => {
  const release = releaseDir(t);
  const { deps, calls } = stubs(release);
  const result = await build(release, deps, { installer: true });
  const folder = join(release, 'win-x64', 'Worklog');
  assert.deepEqual(result, { folder, installer: join(release, INSTALLER) });
  assert.deepEqual(calls.iscc, [[`/DAppVersion=${VERSION}`, `/DSourceDir=${folder}`, `/DOutputDir=${release}`, '/DOutputBaseFilename=Worklog-setup-win-x64', INSTALLER_SCRIPT]]);
});

test('программа для Windows: ISCC не оставил установщик — ошибка', async t => {
  const release = releaseDir(t);
  const { deps } = stubs(release);
  await assert.rejects(build(release, { ...deps, iscc() {} }, { installer: true }), /Worklog-setup-win-x64\.exe/);
});

test('программа для Windows: нет закреплённой суммы Node для win-x64 — ошибка до загрузки', async t => {
  const release = releaseDir(t);
  const { deps, calls } = stubs(release);
  await assert.rejects(build(release, deps, { nodeSums: { 'darwin-arm64': SUMS['darwin-arm64'] } }), /worklogNodeSums.*win-x64/);
  assert.deepEqual(calls, { fetchNode: [], publish: [], iscc: [] });
});

test('программа для Windows: без архива содержимого или с плохой версией — ошибка, папки нет', async t => {
  const release = releaseDir(t);
  const { deps, calls } = stubs(release);
  await assert.rejects(build(release, deps, { version: '2026.12.15' }), /worklog-content-2026\.12\.15\.tar\.gz/);
  await assert.rejects(build(release, deps, { version: 'v12' }), /Версия/);
  assert.deepEqual(calls, { fetchNode: [], publish: [], iscc: [] });
  assert.equal(existsSync(join(release, 'win-x64')), false);
});

test('программа для Windows: версия в архиве не та, что у выпуска, — ошибка до сборки, папки нет', async t => {
  const release = releaseDir(t, '2026.12.01');
  const { deps, calls } = stubs(release);
  await assert.rejects(build(release, deps), /2026\.12\.01/);
  assert.deepEqual(calls, { fetchNode: [], publish: [], iscc: [] });
  assert.equal(existsSync(join(release, 'win-x64', 'Worklog')), false);
});

test('программа для Windows: в архиве содержимого нет обязательного файла — ошибка до загрузки и сборки', async t => {
  const release = releaseDir(t, VERSION, ['cli/worklog.ts']);
  const { deps, calls } = stubs(release);
  await assert.rejects(build(release, deps), /В архиве содержимого нет cli\/worklog\.ts/);
  assert.deepEqual(calls, { fetchNode: [], publish: [], iscc: [] });
  assert.equal(existsSync(join(release, 'win-x64', 'Worklog')), false);
});

test('программа для Windows: в архиве нет server/program-launch-main.ts — ошибка, папка не появляется', async t => {
  const release = releaseDir(t, VERSION, ['server/program-launch-main.ts']);
  const { deps } = stubs(release);
  await assert.rejects(build(release, deps), /content\/server\/program-launch-main\.ts/);
  assert.equal(existsSync(join(release, 'win-x64', 'Worklog')), false);
});

test('программа для Windows: сборка упала — прежняя папка не тронута, временных файлов не осталось', async t => {
  const release = releaseDir(t);
  const folder = join(release, 'win-x64', 'Worklog');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'Worklog.exe'), 'old');
  const { deps } = stubs(release);
  const failing: ProgramWinDeps = {
    ...deps,
    publish(opts) {
      if (opts.project === 'WorklogSecrets') throw new Error('dotnet упал');
      deps.publish(opts);
    },
  };
  await assert.rejects(build(release, failing), /dotnet упал/);
  assert.deepEqual(files(join(release, 'win-x64')), ['Worklog/Worklog.exe']);
  assert.equal(readFileSync(join(folder, 'Worklog.exe'), 'utf8'), 'old');
});

test('программа для Windows: publish без окна или runtimes\\win-x64 — ошибка, папка не появляется', async t => {
  const release = releaseDir(t);
  const { deps } = stubs(release);
  const partial: ProgramWinDeps = {
    ...deps,
    publish(opts) {
      deps.publish(opts);
      rmSync(join(opts.out, 'runtimes', 'win-x64'), { recursive: true, force: true });
    },
  };
  await assert.rejects(build(release, partial), /runtimes\/win-x64\/native\/WebView2Loader\.dll/);
  assert.equal(existsSync(join(release, 'win-x64', 'Worklog')), false);
});

test('ISCC: сначала переменная ISCC, потом Inno Setup 6 в Program Files (x86) и Program Files', () => {
  const x86 = 'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe';
  const x64 = 'C:\\Program Files\\Inno Setup 6\\ISCC.exe';
  const env = { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files' };
  assert.equal(findIscc({ ...env, ISCC: 'D:\\tools\\ISCC.exe' }, () => true), 'D:\\tools\\ISCC.exe');
  assert.equal(findIscc(env, path => path === x86 || path === x64), x86);
  assert.equal(findIscc(env, path => path === x64), x64);
  assert.throws(() => findIscc({ ...env, ISCC: 'D:\\nope\\ISCC.exe' }, path => path === x86), /D:\\nope\\ISCC\.exe/);
});

test('ISCC не найден — ошибка с тем, как поставить Inno Setup', () => {
  for (const env of [{}, { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files' }]) {
    assert.throws(
      () => findIscc(env, () => false),
      (error: unknown) => error instanceof Error && error.message.includes('choco install innosetup') && error.message.includes('https://jrsoftware.org/isdl.php'),
    );
  }
});

test('installer.iss: без прав администратора, в %LOCALAPPDATA%\\Programs\\Worklog, данные не удаляет', () => {
  const iss = readFileSync(INSTALLER_SCRIPT, 'utf8');
  const lines = iss.split(/\r?\n/).filter(line => !line.trimStart().startsWith(';'));
  const code = lines.join('\n');
  for (const line of [
    'PrivilegesRequired=lowest',
    'PrivilegesRequiredOverridesAllowed=',
    'DefaultDirName={localappdata}\\Programs\\Worklog',
    'DisableDirPage=yes',
    'CloseApplications=yes',
    'AppVersion={#AppVersion}',
    'UninstallDisplayIcon={app}\\Worklog.exe',
  ]) {
    assert.ok(lines.some(text => text.trim() === line), line);
  }
  assert.match(code, /^AppId=\{\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}$/m);
  assert.match(code, /Name: "russian"/);
  assert.match(code, /Name: "english"/);
  assert.match(code, /\{autoprograms\}\\Worklog/);
  assert.match(code, /\{autodesktop\}\\Worklog.*Tasks: desktopicon/);
  assert.doesNotMatch(code, /Name: "?desktopicon"?;.*unchecked/);
  assert.match(code, /\{app\}\\Worklog\.exe.*nowait postinstall skipifsilent/);
  assert.doesNotMatch(code, /\{app\}\\\.\./);
  assert.doesNotMatch(code, /\{localappdata\}\\Worklog/i);
  assert.doesNotMatch(code, /\{userappdata\}|\{%LOCALAPPDATA/i);
  const uninstall = /\[UninstallDelete\]([^[]*)/.exec(code)?.[1] ?? '';
  for (const entry of uninstall.split('\n').filter(line => line.trim() !== '')) assert.match(entry, /Name: "\{app\}/, entry);
});

test('аргументы program:win: версия и --no-installer в любом порядке, лишнее — ошибка с подсказкой', () => {
  assert.deepEqual(programWinArgs(['2026.12.14']), { version: '2026.12.14', installer: true });
  assert.deepEqual(programWinArgs(['2026.12.14', '--no-installer']), { version: '2026.12.14', installer: false });
  assert.deepEqual(programWinArgs(['--no-installer', '2026.12.14']), { version: '2026.12.14', installer: false });
  assert.deepEqual(programWinArgs([]), { version: '', installer: true });
  assert.throws(() => programWinArgs(['2026.12.14', '--no-instaler']), /--no-instaler.*program:win -- <версия> \[--no-installer\]/);
  assert.throws(() => programWinArgs(['2026.12.14', 'x64']), /x64.*program:win -- <версия>/);
});
