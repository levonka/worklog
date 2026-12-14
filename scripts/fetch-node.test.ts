import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchNode, tarCommand, unpackCommand } from './fetch-node.ts';

const VERSION = '24.24.0';
const HAS_ZIP = spawnSync('zip', ['-v']).status === 0;
/** bsdtar reads .zip (macOS, Windows); GNU tar does not */
const TAR_READS_ZIP = /bsdtar/.test(spawnSync(tarCommand(), ['--version'], { encoding: 'utf8' }).stdout ?? '');

function workDir(): string {
  return mkdtempSync(join(tmpdir(), 'wl-fetch-node-'));
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** a small stand-in for the official archive: the binary, LICENSE and a file that must not be unpacked */
function buildArchive(dir: string, name: string, kind: 'tar' | 'zip', binary: string): Buffer {
  const root = join(dir, 'src', name.replace(/\.(tar\.gz|zip)$/, ''));
  mkdirSync(join(root, 'bin'), { recursive: true });
  mkdirSync(join(root, 'include'), { recursive: true });
  const binPath = binary === 'node.exe' ? join(root, 'node.exe') : join(root, 'bin', 'node');
  writeFileSync(binPath, '#!/bin/sh\necho fake node\n', { mode: 0o755 });
  writeFileSync(join(root, 'LICENSE'), 'license text');
  writeFileSync(join(root, 'include', 'node.h'), 'header');
  const out = join(dir, name);
  const parent = join(dir, 'src');
  const rootName = name.replace(/\.(tar\.gz|zip)$/, '');
  const result = kind === 'tar' ? spawnSync('tar', ['-czf', out, '-C', parent, rootName]) : spawnSync('zip', ['-qr', out, rootName], { cwd: parent });
  assert.equal(result.status, 0);
  return readFileSync(out);
}

function fakeFetch(files: Record<string, Buffer>, requested: string[] = []): (url: string) => Promise<Buffer> {
  return async url => {
    requested.push(url);
    const file = files[url];
    if (file === undefined) throw new Error(`нет ${url}`);
    return file;
  };
}

const base = `https://nodejs.org/dist/v${VERSION}`;

test('верная сумма: бинарь и LICENSE на месте, бинарь исполняемый, лишнего нет', async () => {
  const dir = workDir();
  try {
    const name = `node-v${VERSION}-darwin-arm64.tar.gz`;
    const archive = buildArchive(dir, name, 'tar', 'node');
    const sums = Buffer.from(`${'0'.repeat(64)}  node-v${VERSION}-darwin-x64.tar.gz\n${sha256(archive)}  ${name}\n`);
    const requested: string[] = [];
    const outDir = join(dir, 'out');
    const binary = await fetchNode({
      version: VERSION,
      platform: 'darwin',
      arch: 'arm64',
      outDir,
      fetchBytes: fakeFetch({ [`${base}/SHASUMS256.txt`]: sums, [`${base}/${name}`]: archive }, requested),
    });
    assert.equal(binary, join(outDir, 'node-darwin-arm64', 'bin', 'node'));
    assert.ok(statSync(binary).mode & 0o100);
    assert.equal(readFileSync(join(outDir, 'node-darwin-arm64', 'LICENSE'), 'utf8'), 'license text');
    assert.equal(existsSync(join(outDir, 'node-darwin-arm64', 'include')), false);
    assert.deepEqual(requested, [`${base}/SHASUMS256.txt`, `${base}/${name}`]);
    assert.equal(spawnSync(binary, { encoding: 'utf8' }).stdout, 'fake node\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('неверная сумма: ошибка «сумма не сошлась», ничего не распаковано', async () => {
  const dir = workDir();
  try {
    const name = `node-v${VERSION}-darwin-x64.tar.gz`;
    const archive = buildArchive(dir, name, 'tar', 'node');
    const sums = Buffer.from(`${'a'.repeat(64)}  ${name}\n`);
    const outDir = join(dir, 'out');
    await assert.rejects(
      fetchNode({
        version: VERSION,
        platform: 'darwin',
        arch: 'x64',
        outDir,
        fetchBytes: fakeFetch({ [`${base}/SHASUMS256.txt`]: sums, [`${base}/${name}`]: archive }),
      }),
      /сумма не сошлась/,
    );
    assert.equal(existsSync(outDir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('неверная сумма не затирает ранее распакованный бинарь', async () => {
  const dir = workDir();
  try {
    const name = `node-v${VERSION}-darwin-arm64.tar.gz`;
    const archive = buildArchive(dir, name, 'tar', 'node');
    const outDir = join(dir, 'out');
    const target = join(outDir, 'node-darwin-arm64', 'bin');
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'node'), 'old');
    await assert.rejects(
      fetchNode({
        version: VERSION,
        platform: 'darwin',
        arch: 'arm64',
        outDir,
        fetchBytes: fakeFetch({ [`${base}/SHASUMS256.txt`]: Buffer.from(`${'b'.repeat(64)}  ${name}\n`), [`${base}/${name}`]: archive }),
      }),
      /сумма не сошлась/,
    );
    assert.equal(readFileSync(join(target, 'node'), 'utf8'), 'old');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('файла нет в SHASUMS256.txt: ошибка, архив не скачивается', async () => {
  const dir = workDir();
  try {
    const requested: string[] = [];
    await assert.rejects(
      fetchNode({
        version: VERSION,
        platform: 'darwin',
        arch: 'arm64',
        outDir: join(dir, 'out'),
        fetchBytes: fakeFetch({ [`${base}/SHASUMS256.txt`]: Buffer.from(`${'c'.repeat(64)}  node-v${VERSION}-linux-x64.tar.gz\n`) }, requested),
      }),
      /нет в SHASUMS256\.txt/,
    );
    assert.deepEqual(requested, [`${base}/SHASUMS256.txt`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('версия ниже 24.2: ошибка до любой загрузки', async () => {
  const requested: string[] = [];
  for (const version of ['24.1.0', '22.12.0', 'latest']) {
    await assert.rejects(
      fetchNode({ version, platform: 'darwin', arch: 'arm64', outDir: join(tmpdir(), 'wl-never'), fetchBytes: fakeFetch({}, requested) }),
      /версия/i,
    );
  }
  assert.deepEqual(requested, []);
});

test('версия 24.2.0 и новее проходит проверку версии', async () => {
  for (const version of ['24.2.0', '24.10.0', '25.0.0']) {
    await assert.rejects(
      fetchNode({ version, platform: 'darwin', arch: 'arm64', outDir: join(tmpdir(), 'wl-never'), fetchBytes: fakeFetch({}) }),
      /нет https:\/\/nodejs\.org/,
    );
  }
});

test('закреплённая сумма совпала с архивом и SHASUMS256.txt: бинарь на месте', async () => {
  const dir = workDir();
  try {
    const name = `node-v${VERSION}-darwin-x64.tar.gz`;
    const archive = buildArchive(dir, name, 'tar', 'node');
    const outDir = join(dir, 'out');
    const binary = await fetchNode({
      version: VERSION,
      platform: 'darwin',
      arch: 'x64',
      outDir,
      expectedSha256: sha256(archive).toUpperCase(),
      fetchBytes: fakeFetch({ [`${base}/SHASUMS256.txt`]: Buffer.from(`${sha256(archive)}  ${name}\n`), [`${base}/${name}`]: archive }),
    });
    assert.equal(binary, join(outDir, 'node-darwin-x64', 'bin', 'node'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('закреплённая сумма не совпала с SHASUMS256.txt: «сумма не сошлась», ничего не распаковано', async () => {
  const dir = workDir();
  try {
    const name = `node-v${VERSION}-darwin-arm64.tar.gz`;
    const archive = buildArchive(dir, name, 'tar', 'node');
    const outDir = join(dir, 'out');
    await assert.rejects(
      fetchNode({
        version: VERSION,
        platform: 'darwin',
        arch: 'arm64',
        outDir,
        expectedSha256: 'd'.repeat(64),
        fetchBytes: fakeFetch({ [`${base}/SHASUMS256.txt`]: Buffer.from(`${sha256(archive)}  ${name}\n`), [`${base}/${name}`]: archive }),
      }),
      /сумма не сошлась/,
    );
    assert.equal(existsSync(outDir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('закреплённая сумма совпала с архивом, а SHASUMS256.txt другой: «сумма не сошлась»', async () => {
  const dir = workDir();
  try {
    const name = `node-v${VERSION}-darwin-arm64.tar.gz`;
    const archive = buildArchive(dir, name, 'tar', 'node');
    const outDir = join(dir, 'out');
    await assert.rejects(
      fetchNode({
        version: VERSION,
        platform: 'darwin',
        arch: 'arm64',
        outDir,
        expectedSha256: sha256(archive),
        fetchBytes: fakeFetch({ [`${base}/SHASUMS256.txt`]: Buffer.from(`${'e'.repeat(64)}  ${name}\n`), [`${base}/${name}`]: archive }),
      }),
      /сумма не сошлась/,
    );
    assert.equal(existsSync(outDir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('windows: из .zip берутся node.exe и LICENSE', { skip: HAS_ZIP && TAR_READS_ZIP ? false : 'нужны zip и bsdtar' }, async () => {
  const dir = workDir();
  try {
    const name = `node-v${VERSION}-win-x64.zip`;
    const archive = buildArchive(dir, name, 'zip', 'node.exe');
    const outDir = join(dir, 'out');
    const binary = await fetchNode({
      version: VERSION,
      platform: 'win',
      arch: 'x64',
      outDir,
      fetchBytes: fakeFetch({ [`${base}/SHASUMS256.txt`]: Buffer.from(`${sha256(archive)}  ${name}\n`), [`${base}/${name}`]: archive }),
    });
    assert.equal(binary, join(outDir, 'node-win-x64', 'node.exe'));
    assert.ok(existsSync(binary));
    assert.equal(readFileSync(join(outDir, 'node-win-x64', 'LICENSE'), 'utf8'), 'license text');
    assert.equal(existsSync(join(outDir, 'node-win-x64', 'include')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('распаковка: .zip — tar -xf, unzip не нужен; .tar.gz — tar -xzf; берутся только нужные файлы', () => {
  const members = ['node-v24.24.0-win-x64/node.exe', 'node-v24.24.0-win-x64/LICENSE'];
  assert.deepEqual(unpackCommand('/w/node.zip', members, '/w/raw', 'darwin', {}), { command: 'tar', args: ['-xf', '/w/node.zip', '-C', '/w/raw', ...members] });
  assert.equal(unpackCommand('/w/node.zip', members, '/w/raw', 'linux', {}).command, 'tar');
  assert.deepEqual(unpackCommand('/w/node.tar.gz', ['a/bin/node'], '/w/raw', 'darwin', {}), { command: 'tar', args: ['-xzf', '/w/node.tar.gz', '-C', '/w/raw', 'a/bin/node'] });
});

test('распаковка на Windows: tar.exe из System32 (bsdtar), а не первый tar в PATH', () => {
  assert.equal(tarCommand('win32', { SystemRoot: 'D:\\Win' }), 'D:\\Win\\System32\\tar.exe');
  assert.equal(tarCommand('win32', {}), 'C:\\Windows\\System32\\tar.exe');
  assert.equal(unpackCommand('C:\\w\\node.zip', ['n/node.exe'], 'C:\\w\\raw', 'win32', { SystemRoot: 'C:\\Windows' }).command, 'C:\\Windows\\System32\\tar.exe');
  assert.equal(tarCommand('darwin', { SystemRoot: 'C:\\Windows' }), 'tar');
});
