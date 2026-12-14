import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runCli } from './commands.ts';

async function tempDir(t: TestContext, name: string): Promise<string> {
  // real path: tmpdir() on the Mac is a link, and the record keeps the real one
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), `worklog-cli-migration-${name}-`)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function setup(t: TestContext): Promise<{ dataDir: string; clone: string; file: string }> {
  const dataDir = await tempDir(t, 'data');
  const clone = await tempDir(t, 'clone');
  await mkdir(path.join(clone, '.git'));
  return { dataDir, clone, file: path.join(dataDir, 'migration.json') };
}

async function record(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, 'utf8'));
}

test('migration done записывает абсолютный путь клона и время', async t => {
  const { dataDir, clone, file } = await setup(t);
  const before = Date.now();
  const result = await runCli(['migration', 'done', path.join(clone, '..', path.basename(clone))], { dataDir });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stdout.includes(clone), result.stdout);

  const saved = await record(file);
  assert.ok(typeof saved === 'object' && saved !== null && 'clone' in saved && 'at' in saved);
  assert.equal(saved.clone, clone);
  assert.equal(typeof saved.at, 'string');
  const at = Date.parse(String(saved.at));
  assert.ok(at >= before - 1000 && at <= Date.now(), String(saved.at));
  assert.deepEqual(Object.keys(saved).sort(), ['at', 'clone']);
});

test('migration done ещё раз перезаписывает запись и снимает скрытие', async t => {
  const { dataDir, clone, file } = await setup(t);
  await writeFile(file, JSON.stringify({ clone: '/old/place', at: '2026-01-01T00:00:00.000Z', dismissedAt: '2026-01-09T00:00:00.000Z' }));
  assert.equal((await runCli(['migration', 'done', clone], { dataDir })).code, 0);
  const saved = await record(file);
  assert.ok(typeof saved === 'object' && saved !== null);
  assert.equal('clone' in saved ? saved.clone : null, clone);
  assert.equal('dismissedAt' in saved, false);
});

test('migration done отказывает на несуществующую папку и папку без .git', async t => {
  const { dataDir, clone, file } = await setup(t);
  const missing = await runCli(['migration', 'done', path.join(clone, 'нет-такой')], { dataDir });
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /Нет такой папки/);

  await rm(path.join(clone, '.git'), { recursive: true });
  const plain = await runCli(['migration', 'done', clone], { dataDir });
  assert.equal(plain.code, 1);
  assert.match(plain.stderr, /нет \.git/);

  await assert.rejects(readFile(file), { code: 'ENOENT' });
});

test('migration done по ссылке на клон пишет настоящий путь', async t => {
  const { dataDir, clone, file } = await setup(t);
  const links = await tempDir(t, 'links');
  const link = path.join(links, 'worklog');
  await symlink(clone, link);
  assert.equal((await runCli(['migration', 'done', link], { dataDir })).code, 0);
  await rm(link);
  const saved = await record(file);
  assert.equal(typeof saved === 'object' && saved !== null && 'clone' in saved ? saved.clone : null, clone);
});

test('migration done принимает клон, где .git — файл (worktree)', async t => {
  const { dataDir, clone, file } = await setup(t);
  await rm(path.join(clone, '.git'), { recursive: true });
  await writeFile(path.join(clone, '.git'), 'gitdir: /elsewhere/.git/worktrees/worklog\n');
  const result = await runCli(['migration', 'done', clone], { dataDir });
  assert.equal(result.code, 0, result.stderr);
  const saved = await record(file);
  assert.equal(typeof saved === 'object' && saved !== null && 'clone' in saved ? saved.clone : null, clone);
});

test('migration done без пути — подсказка использования', async t => {
  const { dataDir } = await setup(t);
  const result = await runCli(['migration', 'done'], { dataDir });
  assert.equal(result.code, 1);
  assert.ok(result.stderr.includes('Использование: worklog migration done <путь к клону>'), result.stderr);
});

test('в общем списке команд есть migration done', async t => {
  const { dataDir } = await setup(t);
  const result = await runCli(['нет-такой-команды'], { dataDir });
  assert.ok(result.stderr.includes('  worklog migration done <путь к клону>'), result.stderr);
});
