import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildProgramMac } from './build-program-mac.ts';
import type { ProgramMacDeps } from './build-program-mac.ts';

const MAC_ONLY = process.platform === 'darwin' ? false : 'zip программы упаковывает ditto, он есть только на macOS';
const VERSION = '2026.12.14';
const NODE_VERSION = '24.24.0';
/** what a version cannot run without, as server/content-dir.ts checks it */
const CONTENT_FILES = ['server/main.ts', 'cli/worklog.ts', 'web/dist/web/browser/index.html'];
const SUMS = { 'darwin-arm64': 'a'.repeat(64), 'darwin-x64': 'b'.repeat(64), 'win-x64': 'c'.repeat(64) };

interface Calls {
  fetchNode: { version: string; platform: string; arch: string; expectedSha256: string | undefined }[];
  buildApp: { arch: string; version: string; contentFiles: string[] }[];
}

/** a release folder with the content archive, as `npm run content` leaves it */
function releaseDir(t: TestContext, version = VERSION, without: string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), 'wl-program-mac-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stage = join(dir, 'stage');
  mkdirSync(stage);
  writeFileSync(join(stage, 'package.json'), `${JSON.stringify({ name: 'worklog', version }, null, 2)}\n`);
  for (const file of ['server/program-launch-main.ts', ...CONTENT_FILES.filter(file => !without.includes(file))]) {
    mkdirSync(join(stage, file, '..'), { recursive: true });
    writeFileSync(join(stage, file), file === 'server/program-launch-main.ts' ? '// launcher\n' : '');
  }
  const release = join(dir, 'release');
  mkdirSync(release);
  const top = readdirSync(stage).sort();
  const tar = spawnSync('tar', ['-czf', join(release, `worklog-content-${VERSION}.tar.gz`), '-C', stage, ...top], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  assert.equal(tar.status, 0);
  return release;
}

/** stands in for fetchNode and build-launcher.sh: a fake node, and a Worklog.app with the content copied in */
function stubs(): { deps: ProgramMacDeps; calls: Calls } {
  const calls: Calls = { fetchNode: [], buildApp: [] };
  const deps: ProgramMacDeps = {
    async fetchNode(opts) {
      calls.fetchNode.push({ version: opts.version, platform: opts.platform, arch: opts.arch, expectedSha256: opts.expectedSha256 });
      const node = join(opts.outDir, `node-${opts.platform}-${opts.arch}`, 'bin', 'node');
      mkdirSync(join(node, '..'), { recursive: true });
      writeFileSync(node, '#!/bin/sh\n', { mode: 0o755 });
      return node;
    },
    buildApp(opts) {
      calls.buildApp.push({ arch: opts.arch, version: opts.version, contentFiles: readdirSync(opts.content).sort() });
      const resources = join(opts.out, 'Worklog.app', 'Contents', 'Resources');
      mkdirSync(join(resources, 'node', 'bin'), { recursive: true });
      cpSync(opts.node, join(resources, 'node', 'bin', 'node'));
      cpSync(opts.content, join(resources, 'content'), { recursive: true });
    },
  };
  return { deps, calls };
}

function unzip(t: TestContext, zip: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'wl-program-mac-unzip-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(spawnSync('ditto', ['-x', '-k', zip, dir]).status, 0);
  return dir;
}

test('программа для мака: release/Worklog-mac-arm64.zip, внутри Worklog.app с содержимым выпуска', { skip: MAC_ONLY }, async t => {
  const release = releaseDir(t);
  const { deps, calls } = stubs();
  const zip = await buildProgramMac({ version: VERSION, arch: 'arm64', releaseDir: release, nodeVersion: NODE_VERSION, nodeSums: SUMS, deps });
  assert.equal(zip, join(release, 'Worklog-mac-arm64.zip'));
  const unpacked = unzip(t, zip);
  assert.deepEqual(readdirSync(unpacked), ['Worklog.app']);
  const content = join(unpacked, 'Worklog.app', 'Contents', 'Resources', 'content');
  assert.equal(JSON.parse(readFileSync(join(content, 'package.json'), 'utf8')).version, VERSION);
  assert.equal(readFileSync(join(content, 'server', 'program-launch-main.ts'), 'utf8'), '// launcher\n');
  assert.deepEqual(calls.fetchNode, [{ version: NODE_VERSION, platform: 'darwin', arch: 'arm64', expectedSha256: SUMS['darwin-arm64'] }]);
  assert.deepEqual(calls.buildApp, [{ arch: 'arm64', version: VERSION, contentFiles: ['cli', 'package.json', 'server', 'web'] }]);
  assert.deepEqual(readdirSync(release).sort(), ['Worklog-mac-arm64.zip', `worklog-content-${VERSION}.tar.gz`]);
});

test('программа для мака: x64 собирается как x86_64 с Node для x64 и своей суммой', { skip: MAC_ONLY }, async t => {
  const release = releaseDir(t);
  const { deps, calls } = stubs();
  const zip = await buildProgramMac({ version: VERSION, arch: 'x64', releaseDir: release, nodeVersion: NODE_VERSION, nodeSums: SUMS, deps });
  assert.equal(zip, join(release, 'Worklog-mac-x64.zip'));
  assert.deepEqual(calls.fetchNode, [{ version: NODE_VERSION, platform: 'darwin', arch: 'x64', expectedSha256: SUMS['darwin-x64'] }]);
  assert.equal(calls.buildApp[0]?.arch, 'x86_64');
  assert.ok(existsSync(join(unzip(t, zip), 'Worklog.app', 'Contents', 'Resources', 'node', 'bin', 'node')));
});

test('программа для мака: неверная архитектура — ошибка до загрузки и сборки', async t => {
  const release = releaseDir(t);
  const { deps, calls } = stubs();
  for (const arch of ['x86_64', 'universal', '']) {
    await assert.rejects(buildProgramMac({ version: VERSION, arch, releaseDir: release, nodeVersion: NODE_VERSION, nodeSums: SUMS, deps }), /архитектур/i, arch);
  }
  assert.deepEqual(calls, { fetchNode: [], buildApp: [] });
});

test('программа для мака: нет закреплённой суммы Node для архитектуры — ошибка до загрузки', async t => {
  const release = releaseDir(t);
  const { deps, calls } = stubs();
  await assert.rejects(
    buildProgramMac({ version: VERSION, arch: 'x64', releaseDir: release, nodeVersion: NODE_VERSION, nodeSums: { 'darwin-arm64': SUMS['darwin-arm64'] }, deps }),
    /worklogNodeSums.*darwin-x64/,
  );
  assert.deepEqual(calls, { fetchNode: [], buildApp: [] });
});

test('программа для мака: без архива содержимого или с плохой версией — ошибка, zip не появляется', async t => {
  const release = releaseDir(t);
  const { deps, calls } = stubs();
  await assert.rejects(buildProgramMac({ version: '2026.12.15', arch: 'arm64', releaseDir: release, nodeVersion: NODE_VERSION, nodeSums: SUMS, deps }), /worklog-content-2026\.12\.15\.tar\.gz/);
  await assert.rejects(buildProgramMac({ version: 'v12', arch: 'arm64', releaseDir: release, nodeVersion: NODE_VERSION, nodeSums: SUMS, deps }), /Версия/);
  assert.deepEqual(calls, { fetchNode: [], buildApp: [] });
  assert.equal(existsSync(join(release, 'Worklog-mac-arm64.zip')), false);
});

test('программа для мака: версия в архиве не та, что у выпуска, — ошибка, zip не появляется', async t => {
  const release = releaseDir(t, '2026.12.01');
  const { deps, calls } = stubs();
  await assert.rejects(buildProgramMac({ version: VERSION, arch: 'arm64', releaseDir: release, nodeVersion: NODE_VERSION, nodeSums: SUMS, deps }), /2026\.12\.01/);
  assert.deepEqual(calls.buildApp, []);
  assert.equal(existsSync(join(release, 'Worklog-mac-arm64.zip')), false);
});

test('программа для мака: в архиве содержимого нет обязательного файла — ошибка до загрузки и сборки, zip не появляется', async t => {
  const release = releaseDir(t, VERSION, ['web/dist/web/browser/index.html']);
  const { deps, calls } = stubs();
  await assert.rejects(
    buildProgramMac({ version: VERSION, arch: 'arm64', releaseDir: release, nodeVersion: NODE_VERSION, nodeSums: SUMS, deps }),
    /В архиве содержимого нет web\/dist\/web\/browser\/index\.html/,
  );
  assert.deepEqual(calls, { fetchNode: [], buildApp: [] });
  assert.equal(existsSync(join(release, 'Worklog-mac-arm64.zip')), false);
});

test('программа для мака: сборка упала — прежний zip не тронут, временных файлов не осталось', { skip: MAC_ONLY }, async t => {
  const release = releaseDir(t);
  writeFileSync(join(release, 'Worklog-mac-arm64.zip'), 'old');
  const { deps } = stubs();
  const failing: ProgramMacDeps = {
    ...deps,
    buildApp() {
      throw new Error('swiftc упал');
    },
  };
  await assert.rejects(buildProgramMac({ version: VERSION, arch: 'arm64', releaseDir: release, nodeVersion: NODE_VERSION, nodeSums: SUMS, deps: failing }), /swiftc упал/);
  assert.equal(readFileSync(join(release, 'Worklog-mac-arm64.zip'), 'utf8'), 'old');
  assert.deepEqual(readdirSync(release).sort(), ['Worklog-mac-arm64.zip', `worklog-content-${VERSION}.tar.gz`]);
});
