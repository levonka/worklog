import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

test('манифест: оболочки только по точным именам из выпуска, чужое имя — ошибка', () => {
  const dir = workDir();
  try {
    const archive = join(dir, 'worklog-content-2026.12.14.tar.gz');
    writeFileSync(archive, 'a');
    const names = ['Worklog-mac-arm64.zip', 'Worklog-mac-x64.zip', 'Worklog-setup-win-x64.exe'];
    for (const name of names) writeFileSync(join(dir, name), name);
    const manifest = releaseManifest({
      version: '2026.12.14',
      shellMin: '2026.12.14',
      base: BASE,
      files: { 'worklog-content-2026.12.14.tar.gz': archive, ...Object.fromEntries(names.map(name => [name, join(dir, name)])) },
    });
    assert.deepEqual(Object.keys(manifest.shells).sort(), ['mac-arm64', 'mac-x64', 'win-x64']);
    assert.equal(manifest.shells['win-x64']?.url, `${BASE}/Worklog-setup-win-x64.exe`);
    for (const wrong of ['Worklog-mac-arm64-old.zip', 'mac-x64.zip', 'Worklog-win-x64.exe']) {
      writeFileSync(join(dir, wrong), 'x');
      assert.throws(() => releaseManifest({ version: '2026.12.14', shellMin: '2026.12.01', base: BASE, files: { 'worklog-content-2026.12.14.tar.gz': archive, [wrong]: join(dir, wrong) } }), new RegExp(wrong.replace(/\./g, '\\.')));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('выпуск: два файла с одним именем — ошибка, ничего не записано', () => {
  const dir = workDir();
  try {
    const archive = join(dir, 'worklog-content-2026.12.14.tar.gz');
    writeFileSync(archive, 'a');
    mkdirSync(join(dir, 'a'));
    mkdirSync(join(dir, 'b'));
    writeFileSync(join(dir, 'a', 'Worklog-mac-x64.zip'), 'one');
    writeFileSync(join(dir, 'b', 'Worklog-mac-x64.zip'), 'two');
    const { privateKey } = generateKeyPairSync('ed25519');
    const out = join(dir, 'out');
    assert.throws(
      () =>
        writeRelease({
          version: '2026.12.14',
          shellMin: '2026.12.01',
          repo: 'example/worklog',
          files: [archive, join(dir, 'a', 'Worklog-mac-x64.zip'), join(dir, 'b', 'Worklog-mac-x64.zip')],
          outDir: out,
          privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        }),
      /Worklog-mac-x64\.zip/,
    );
    assert.equal(existsSync(join(out, 'latest.json')), false);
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

/** the jobs of release.yml by name: the lines under `  <name>:` up to the next job */
function jobsOf(yml: string): Record<string, string> {
  const body = yml.slice(yml.indexOf('\njobs:\n') + '\njobs:\n'.length);
  const parts = body.split(/^ {2}(?=[a-z-]+:\n)/m).filter(part => part.trim() !== '');
  return Object.fromEntries(parts.map(part => [part.slice(0, part.indexOf(':')), part]));
}

function inOrder(text: string, steps: string[]): void {
  let at = -1;
  for (const step of steps) {
    const next = text.indexOf(step, at + 1);
    assert.ok(next > at, step);
    at = next;
  }
}

test('release.yml: тег v* и пробный запуск вручную, по умолчанию прав нет', () => {
  const yml = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  assert.match(yml, /on:\n\s+push:\n\s+tags:\n\s+- 'v\*'\n\s+workflow_dispatch:/);
  assert.match(yml, /\npermissions: \{\}\n/);
  assert.deepEqual(Object.keys(jobsOf(yml)), ['build', 'sign-publish']);
  const uses = yml.split('\n').filter(line => line.trim().startsWith('- uses:') || line.trim().startsWith('uses:'));
  assert.ok(uses.length >= 5);
  for (const line of uses) assert.match(line, /uses: [\w-]+\/[\w-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, line);
  assert.equal(yml.match(/contents: write/g)?.length, 1);
  assert.doesNotMatch(yml, /echo[^\n]*RELEASE_KEY|set -x|cat[^\n]*RELEASE_KEY/);
  assert.doesNotMatch(yml, /run:[^\n]*\$\{\{ (inputs|github\.event)\./, 'ввод вручную — только через env');
});

test('release.yml: сборка без секретов и права записи, архив — артефактом', () => {
  const build = jobsOf(readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8'))['build'] ?? '';
  assert.doesNotMatch(build, /secrets\./);
  assert.doesNotMatch(build, /environment:/);
  assert.match(build, /permissions:\n\s+contents: read/);
  assert.match(build, /persist-credentials: false/);
  assert.match(build, /node-version: '24\.x'/);
  assert.match(build, /VERSION_PATTERN/);
  inOrder(build, [
    'VERSION_PATTERN',
    'npm ci\n',
    'npm ci --prefix web',
    'npm test',
    'npm run typecheck',
    'npm run build',
    'npm run content',
    'npm run program:mac -- "$VERSION" arm64',
    'npm run program:mac -- "$VERSION" x64',
    'actions/upload-artifact',
  ]);
  assert.match(build, /if-no-files-found: error/);
  const steps = build.split('\n      - ');
  const content = steps.find(step => step.includes('npm run content')) ?? '';
  assert.match(content, /env:\n(\s+\w+: [^\n]+\n)*\s+COPYFILE_DISABLE: '1'\n/);
  const upload = steps.find(step => step.includes('actions/upload-artifact')) ?? '';
  for (const file of ['release/worklog-content-${{ steps.version.outputs.value }}.tar.gz', 'release/Worklog-mac-arm64.zip', 'release/Worklog-mac-x64.zip']) {
    assert.ok(upload.includes(file), file);
  }
});

test('release.yml: подпись и выпуск — без npm, ключ только в шаге манифеста из окружения release', () => {
  const job = jobsOf(readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8'))['sign-publish'] ?? '';
  assert.match(job, /needs: build/);
  assert.match(job, /environment: release/);
  assert.match(job, /permissions:\n\s+contents: write/);
  assert.match(job, /persist-credentials: false/);
  assert.doesNotMatch(job, /\bnpm\b/);
  const secrets = job.split('\n').filter(line => line.includes('secrets.'));
  assert.deepEqual(secrets.map(line => line.trim()), ['WORKLOG_RELEASE_KEY: ${{ secrets.WORKLOG_RELEASE_KEY }}']);
  const steps = job.split('\n      - ');
  const withKey = steps.filter(step => step.includes('secrets.WORKLOG_RELEASE_KEY'));
  assert.equal(withKey.length, 1);
  assert.match(withKey[0] ?? '', /env:\n\s+WORKLOG_RELEASE_KEY:/);
  assert.match(withKey[0] ?? '', /run: node scripts\/release-manifest\.ts /);
  inOrder(job, ['actions/download-artifact', 'scripts/release-manifest.ts', 'gh release create', '--draft ', 'gh release edit', '--draft=false --latest']);
  const download = steps.find(step => step.includes('actions/download-artifact')) ?? '';
  assert.match(download, /path: \$\{\{ runner\.temp \}\}\/release$/m, 'артефакт — вне рабочей копии');
  const shells = ['Worklog-mac-arm64.zip', 'Worklog-mac-x64.zip'];
  const manifest = withKey[0] ?? '';
  assert.match(manifest, /release-manifest\.ts "\$VERSION" "\$RUNNER_TEMP\/release" /);
  for (const file of ['worklog-content-$VERSION.tar.gz', ...shells]) assert.ok(manifest.includes(`"$RUNNER_TEMP/release/${file}"`), file);
  const publish = steps.find(step => step.includes('gh release create')) ?? '';
  assert.match(publish, /if: github\.event_name == 'push'/);
  for (const file of ['worklog-content-$VERSION.tar.gz', ...shells, 'latest.json', 'latest.json.sig']) assert.ok(publish.includes(`"$RUNNER_TEMP/release/${file}"`), file);
  const dryRun = steps.find(step => step.includes('actions/upload-artifact')) ?? '';
  assert.match(dryRun, /if: github\.event_name == 'workflow_dispatch'/);
  for (const file of ['worklog-content-${{ needs.build.outputs.version }}.tar.gz', ...shells, 'latest.json', 'latest.json.sig']) {
    assert.ok(dryRun.includes(`\${{ runner.temp }}/release/${file}`), file);
  }
  assert.doesNotMatch(job, /^\s+release\/|"release\//m, 'ничего из рабочей копии в выпуск');
});

test('скрипт манифеста обходится встроенными модулями node и файлами репозитория', () => {
  const seen = new Set<string>();
  const visit = (url: URL): void => {
    if (seen.has(url.href)) return;
    seen.add(url.href);
    const text = readFileSync(url, 'utf8');
    for (const [, typeOnly, spec = ''] of text.matchAll(/^import (type )?[^;]*?'([^']+)';$/gm)) {
      if (typeOnly !== undefined || spec.startsWith('node:')) continue;
      assert.ok(spec.startsWith('.') && spec.endsWith('.ts'), `${url.pathname}: ${spec}`);
      visit(new URL(spec, url));
    }
  };
  visit(new URL('./release-manifest.ts', import.meta.url));
  assert.ok(seen.size > 1);
});

const WINDOWS_TESTED_FILES = [
  'server/win-command.test.ts',
  'server/secrets.test.ts',
  'server/platform.test.ts',
  'server/program-links.test.ts',
  'server/program-launch.test.ts',
  'server/fs-utils.test.ts',
  'server/port-owner.test.ts',
  'server/agent-launch.test.ts',
];

const pinnedActions = (yml: string): string[] => [...yml.matchAll(/uses: ([\w-]+\/[\w-]+@[0-9a-f]{40}) # v\d+\.\d+\.\d+$/gm)].map(match => match[1] ?? '');

test('windows-tests.yml: пуш в main и запуск вручную, права только на чтение, одна задача на windows-latest', () => {
  const yml = readFileSync(new URL('../.github/workflows/windows-tests.yml', import.meta.url), 'utf8');
  assert.match(yml, /on:\n\s+push:\n\s+branches:\n\s+- main\n\s+workflow_dispatch:/);
  assert.match(yml, /\npermissions:\n\s+contents: read\n/);
  assert.match(yml, /\nconcurrency:\n\s+group: windows-tests-\$\{\{ github\.ref \}\}\n\s+cancel-in-progress: true\n/);
  assert.deepEqual(Object.keys(jobsOf(yml)), ['layer']);
  assert.match(yml, /runs-on: windows-latest/);
  assert.doesNotMatch(yml, /\$\{\{ secrets\.|environment:|contents: write|pull_request/);
});

test('windows-tests.yml: действия по тем же хэшам, что в release.yml, без токена в рабочей копии', () => {
  const yml = readFileSync(new URL('../.github/workflows/windows-tests.yml', import.meta.url), 'utf8');
  const release = pinnedActions(readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8'));
  const uses = yml.split('\n').filter(line => line.trim().startsWith('- uses:') || line.trim().startsWith('uses:'));
  assert.equal(uses.length, 2);
  for (const line of uses) assert.match(line, /uses: [\w-]+\/[\w-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, line);
  assert.deepEqual(pinnedActions(yml), ['actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce']);
  for (const action of pinnedActions(yml)) assert.ok(release.includes(action), action);
  assert.match(yml, /persist-credentials: false/);
});

test('windows-tests.yml: Node ровно worklogNode из package.json', () => {
  const yml = readFileSync(new URL('../.github/workflows/windows-tests.yml', import.meta.url), 'utf8');
  const raw: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(typeof raw === 'object' && raw !== null && 'worklogNode' in raw && typeof raw.worklogNode === 'string');
  assert.match(yml, new RegExp(`node-version: '${raw.worklogNode.replaceAll('.', '\\.')}'`));
});

test('windows-tests.yml: npm ci без скриптов, затем node --test по списку файлов слоя на настоящем win32', () => {
  const yml = readFileSync(new URL('../.github/workflows/windows-tests.yml', import.meta.url), 'utf8');
  const job = jobsOf(yml)['layer'] ?? '';
  inOrder(job, ['actions/checkout', 'actions/setup-node', 'npm ci --ignore-scripts', 'node --test']);
  assert.doesNotMatch(job, /npm ci --prefix web|npm test|npm run build/);
  const steps = job.split('\n      - ');
  const run = steps.find(step => step.includes('node --test')) ?? '';
  assert.match(run, /run: node --test [^\n]+\n/);
  const files = /node --test ([^\n]+)\n/.exec(run)?.[1]?.trim().split(' ');
  assert.deepEqual(files, WINDOWS_TESTED_FILES);
  for (const file of WINDOWS_TESTED_FILES) assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file);
  // the real system: the platform is never forced, and no setting of a user's is read
  assert.doesNotMatch(yml, /WORKLOG_PLATFORM:/);
  assert.match(run, /env:\n(\s+\w+: [^\n]+\n)*\s+WORKLOG_ENV_FILE: [^\n]+\n/);
  assert.match(run, /WORKLOG_PROFILE: [^\n]+\n/);
  assert.match(run, /WORKLOG_UPDATE_CHECK: off\n/);
});
