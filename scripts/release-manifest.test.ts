import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseReleaseManifest } from '../shared/model.ts';
import { verifyRelease } from '../server/release-sign.ts';
import { releaseManifest, writeRelease } from './release-manifest.ts';

const BASE = 'https://github.com/example/worklog/releases/download/v2026.12.14';

function workDir(): string {
  return mkdtempSync(join(tmpdir(), 'wl-manifest-'));
}

test('манифест: суммы совпадают с sha256sum, результат проходит разбор', () => {
  const dir = workDir();
  try {
    const archive = join(dir, 'worklog-content-2026.12.14.tar.gz');
    writeFileSync(archive, 'content bytes');
    const manifest = releaseManifest({
      version: '2026.12.14',
      shellMin: '2026.12.01',
      base: BASE,
      files: { 'worklog-content-2026.12.14.tar.gz': archive },
    });
    const sum = spawnSync('shasum', ['-a', '256', archive], { encoding: 'utf8' }).stdout.split(' ')[0];
    assert.equal(manifest.content.sha256, sum);
    assert.equal(manifest.content.url, `${BASE}/worklog-content-2026.12.14.tar.gz`);
    assert.equal(manifest.page, 'https://github.com/example/worklog/releases/tag/v2026.12.14');
    assert.deepEqual(manifest.shells, {});
    assert.deepEqual(parseReleaseManifest(JSON.parse(JSON.stringify(manifest))), manifest);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('манифест: файл оболочки попадает в shells по её имени', () => {
  const dir = workDir();
  try {
    const archive = join(dir, 'worklog-content-2026.12.14.tar.gz');
    const shell = join(dir, 'Worklog-mac-arm64.zip');
    writeFileSync(archive, 'a');
    writeFileSync(shell, 'shell');
    const manifest = releaseManifest({
      version: '2026.12.14',
      shellMin: '2026.12.14',
      base: BASE,
      files: { 'worklog-content-2026.12.14.tar.gz': archive, 'Worklog-mac-arm64.zip': shell },
    });
    assert.deepEqual(manifest.shells, {
      'mac-arm64': { url: `${BASE}/Worklog-mac-arm64.zip`, sha256: createHash('sha256').update('shell').digest('hex') },
    });
    assert.throws(() => releaseManifest({ version: '2026.12.14', shellMin: '2026.12.01', base: BASE, files: { 'other.bin': shell, 'worklog-content-2026.12.14.tar.gz': archive } }), /other\.bin/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('манифест: версия v12, плохая минимальная оболочка и нет архива — ошибка', () => {
  const dir = workDir();
  try {
    const archive = join(dir, 'worklog-content-v12.tar.gz');
    writeFileSync(archive, 'a');
    const files = { 'worklog-content-v12.tar.gz': archive };
    assert.throws(() => releaseManifest({ version: 'v12', shellMin: '2026.12.01', base: BASE, files }), /версия/i);
    assert.throws(() => releaseManifest({ version: '2026.12.14', shellMin: 'old', base: BASE, files }), /оболочк/i);
    assert.throws(() => releaseManifest({ version: '2026.12.14', shellMin: '2026.12.01', base: BASE, files: {} }), /архив/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('выпуск: latest.json и подпись рядом, подпись сходится с открытым ключом', () => {
  const dir = workDir();
  try {
    const archive = join(dir, 'worklog-content-2026.12.14.tar.gz');
    writeFileSync(archive, 'a');
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeRelease({
      version: '2026.12.14',
      shellMin: '2026.12.01',
      repo: 'example/worklog',
      files: [archive],
      outDir: dir,
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    });
    const text = readFileSync(join(dir, 'latest.json'), 'utf8');
    const signature = readFileSync(join(dir, 'latest.json.sig'), 'utf8');
    assert.ok(verifyRelease(text, signature, publicKey.export({ type: 'spki', format: 'pem' }).toString()));
    assert.equal(parseReleaseManifest(JSON.parse(text))?.content.url, `${BASE}/worklog-content-2026.12.14.tar.gz`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('release.yml: тег v*, право записи, ключ только из секретов шага манифеста', () => {
  const yml = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  assert.match(yml, /on:\n\s+push:\n\s+tags:\n\s+- 'v\*'/);
  assert.match(yml, /permissions:\n\s+contents: write/);
  assert.match(yml, /node-version: '24\.x'/);
  const secrets = yml.split('\n').filter(line => line.includes('secrets.'));
  assert.deepEqual(secrets.map(line => line.trim()), ['WORKLOG_RELEASE_KEY: ${{ secrets.WORKLOG_RELEASE_KEY }}']);
  const steps = yml.split('\n      - ');
  const withKey = steps.filter(step => step.includes('secrets.WORKLOG_RELEASE_KEY'));
  assert.equal(withKey.length, 1);
  assert.ok(withKey[0]?.includes('npm run release:manifest'), 'ключ только в шаге манифеста');
  assert.match(withKey[0] ?? '', /env:\n\s+WORKLOG_RELEASE_KEY:/);
  assert.doesNotMatch(yml, /echo[^\n]*RELEASE_KEY|set -x|cat[^\n]*RELEASE_KEY/);
  const order = ['npm ci\n', 'npm ci --prefix web', 'npm test', 'npm run typecheck', 'npm run build', 'npm run content', 'npm run release:manifest', 'gh release create'];
  let at = -1;
  for (const step of order) {
    const next = yml.indexOf(step, at + 1);
    assert.ok(next > at, step);
    at = next;
  }
  assert.ok(yml.indexOf('--draft ') > yml.indexOf('gh release create') && yml.indexOf('--draft=false') > yml.indexOf('--draft '), 'черновик, потом публикация');
  assert.match(yml, /VERSION_PATTERN/);
  assert.ok(yml.indexOf('VERSION_PATTERN') < yml.indexOf('npm ci'), 'версия проверяется первой');
});
