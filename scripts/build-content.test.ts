import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildContent, CONTENT_PATHS } from './build-content.ts';

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'wl-content-'));
  const files: Record<string, string> = {
    'server/main.ts': 'export {};\n',
    'server/store.test.ts': 'export {};\n',
    'server/node_modules/dep/index.js': '',
    'server/store.fixture.ts': 'export {};\n',
    'server/data/note.md': 'x',
    'shared/model.ts': 'export {};\n',
    'shared/model.test.ts': 'export {};\n',
    'cli/worklog.ts': 'export {};\n',
    'skills/worklog/SKILL.md': 'skill',
    'INSTALL.md': 'install',
    'README.md': 'readme',
    'package.json': JSON.stringify({ name: 'worklog', private: true, scripts: { test: 'x' } }),
    'web/dist/web/browser/index.html': '<html></html>',
    'web/dist/web/browser/assets/data/x.json': '{}',
    'web/dist/web/browser/assets/logs/y.json': '{}',
    'web/src/app/app.ts': 'export {};\n',
    'data/todos.json': '[]',
    'logs/server.log': 'log',
    'node_modules/dep/index.js': '',
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

function list(archive: string): string[] {
  const run = spawnSync('tar', ['-tzf', archive], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.split('\n').filter(line => line !== '').map(line => line.replace(/^\.\//, ''));
}

test('содержимое: в архиве код, страницы и скиллы, без тестов, данных и логов', async () => {
  const root = fixture();
  const out = mkdtempSync(join(tmpdir(), 'wl-content-out-'));
  try {
    const archive = await buildContent({ rootDir: root, version: '2026.12.14', outDir: out });
    assert.equal(archive, join(out, 'worklog-content-2026.12.14.tar.gz'));
    const names = list(archive);
    for (const name of ['server/main.ts', 'shared/model.ts', 'cli/worklog.ts', 'skills/worklog/SKILL.md', 'INSTALL.md', 'README.md', 'package.json', 'web/dist/web/browser/index.html']) {
      assert.ok(names.includes(name), name);
    }
    assert.ok(!names.some(name => name.endsWith('.test.ts') || name.endsWith('.fixture.ts')), 'тесты и заготовки');
    assert.ok(!names.includes('data/todos.json') && !names.includes('logs/server.log'), 'data и logs корня');
    assert.ok(!names.some(name => name.split('/').includes('node_modules')), 'node_modules');
    assert.ok(names.includes('web/dist/web/browser/assets/data/x.json'), 'папка data среди страниц остаётся');
    assert.ok(names.includes('web/dist/web/browser/assets/logs/y.json'), 'папка logs среди страниц остаётся');
    assert.ok(!names.some(name => name.startsWith('web/src')), 'исходники web');
    assert.ok(!names.some(name => name.split('/').some(part => part.startsWith('._'))), 'служебные файлы mac');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test('содержимое: package.json в архиве несёт версию, исходный не меняется', async () => {
  const root = fixture();
  const out = mkdtempSync(join(tmpdir(), 'wl-content-out-'));
  try {
    const archive = await buildContent({ rootDir: root, version: '2026.12.14.2', outDir: out });
    const run = spawnSync('tar', ['-xzOf', archive, 'package.json'], { encoding: 'utf8' });
    assert.equal(JSON.parse(run.stdout).version, '2026.12.14.2');
    assert.equal(JSON.parse(run.stdout).name, 'worklog');
    assert.ok(!readFileSync(join(root, 'package.json'), 'utf8').includes('2026.12.14.2'));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test('содержимое: плохая версия и недостающая часть — ошибка, архива нет', async () => {
  const root = fixture();
  const out = mkdtempSync(join(tmpdir(), 'wl-content-out-'));
  try {
    await assert.rejects(buildContent({ rootDir: root, version: 'v12', outDir: out }), /версия/i);
    rmSync(join(root, 'web/dist'), { recursive: true });
    await assert.rejects(buildContent({ rootDir: root, version: '2026.12.14', outDir: out }), /web\/dist\/web\/browser/);
    assert.equal(spawnSync('ls', [out], { encoding: 'utf8' }).stdout, '');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test('содержимое: список частей — как ждёт программа', () => {
  assert.deepEqual([...CONTENT_PATHS], ['server', 'shared', 'cli', 'skills', 'INSTALL.md', 'README.md', 'package.json', 'web/dist/web/browser']);
});
