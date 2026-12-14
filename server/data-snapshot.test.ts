import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dailySnapshot, dataSnapshotsFor, listSnapshots, restoreSnapshot, SNAPSHOT_KEEP, takeSnapshot } from './data-snapshot.ts';
import { LOCK_DIR_NAMES, TMP_MARKER } from './fs-utils.ts';

async function fill(root: string, files: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), text);
  }
}

async function dataWith(t: TestContext, files: Record<string, string>, folder = 'data'): Promise<{ root: string; data: string; snaps: string }> {
  const root = await mkdtemp(path.join(tmpdir(), 'worklog-snapshot-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = path.join(root, folder);
  await fill(data, files);
  return { root, data, snaps: path.join(root, 'snapshots') };
}

async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await listFiles(path.join(dir, entry.name), rel)));
    else found.push(rel);
  }
  return found.sort();
}

test('снимок копирует данные без .git, блокировок и полуписаных файлов', async t => {
  const { data, snaps } = await dataWith(t, { 'todos.json': '[]', 'notes/a.md': 'x', '.git/HEAD': 'r', [`x${TMP_MARKER}1`]: '', [`${LOCK_DIR_NAMES[0]}/owner`]: '1' });
  const dir = await takeSnapshot(data, snaps, new Date('2026-12-20T10:00:00'));
  assert.equal(path.basename(dir), '2026-12-20T10-00-00');
  assert.deepEqual(await listFiles(dir), ['notes/a.md', 'todos.json']);
});

test('хранится не больше 14 снимков, уходят старейшие', async t => {
  const { data, snaps } = await dataWith(t, { 'todos.json': '[]' });
  for (let day = 1; day <= 16; day++) await takeSnapshot(data, snaps, new Date(2026, 11, day, 10, 0, 0));
  const names = await listSnapshots(snaps);
  assert.equal(SNAPSHOT_KEEP, 14);
  assert.equal(names.length, 14);
  assert.equal(names[0], '2026-12-03T10-00-00');
  assert.equal(names[13], '2026-12-16T10-00-00');
});

test('два снимка в одну секунду не склеиваются', async t => {
  const { data, snaps } = await dataWith(t, { 'todos.json': '[]' });
  const now = new Date('2026-12-20T10:00:00');
  const first = await takeSnapshot(data, snaps, now);
  const second = await takeSnapshot(data, snaps, now);
  assert.notEqual(first, second);
  assert.equal((await listSnapshots(snaps)).length, 2);
});

test('восстановление возвращает данные и не трогает .git', async t => {
  const { data, snaps } = await dataWith(t, { 'todos.json': '[1]', 'notes/a.md': 'x', '.git/HEAD': 'ref' });
  const dir = await takeSnapshot(data, snaps, new Date('2026-12-20T10:00:00'));
  await writeFile(path.join(data, 'todos.json'), '[1,2]');
  await fill(data, { 'new.json': '{}', 'notes/b.md': 'y' });

  assert.equal(await restoreSnapshot(dir, data), true);
  assert.deepEqual(await listFiles(data), ['.git/HEAD', 'notes/a.md', 'todos.json']);
  assert.equal(await readFile(path.join(data, 'todos.json'), 'utf8'), '[1]');
  assert.equal(await readFile(path.join(data, '.git', 'HEAD'), 'utf8'), 'ref');
  assert.equal(await restoreSnapshot(dir, data), false);
});

test('ежедневный — один за локальный день', async t => {
  const { data, snaps } = await dataWith(t, { 'todos.json': '[]' });
  assert.notEqual(await dailySnapshot(data, snaps, new Date('2026-12-20T00:05:00')), null);
  assert.equal(await dailySnapshot(data, snaps, new Date('2026-12-20T23:55:00')), null);
  assert.notEqual(await dailySnapshot(data, snaps, new Date('2026-12-21T00:05:00')), null);
  assert.equal((await listSnapshots(snaps)).length, 2);
});

test('ежедневный без папки данных ничего не делает', async t => {
  const { root, snaps } = await dataWith(t, {});
  assert.equal(await dailySnapshot(path.join(root, 'нет'), snaps, new Date('2026-12-20T10:00:00')), null);
  assert.deepEqual(await listSnapshots(snaps), []);
});

test('путь с пробелом и кириллицей', async t => {
  const { root, snaps } = await dataWith(t, { 'todos.json': '[1]' }, 'Мои данные/Worklog');
  const data = path.join(root, 'Мои данные', 'Worklog');
  const spaced = path.join(root, 'Мои снимки', 'Worklog');
  const dir = await takeSnapshot(data, spaced, new Date('2026-12-20T10:00:00'));
  await writeFile(path.join(data, 'todos.json'), '[]');
  assert.equal(await restoreSnapshot(dir, data), true);
  assert.equal(await readFile(path.join(data, 'todos.json'), 'utf8'), '[1]');
  assert.equal((await stat(snaps).catch(() => null)), null);
});

test('в программе снимки данных — копии, в клоне — git', async t => {
  const { data, snaps } = await dataWith(t, { 'todos.json': '[]' });
  const program = dataSnapshotsFor('program', data, snaps);
  const dir = await program.take('метка', new Date('2026-12-20T10:00:00'));
  assert.equal(dir, path.join(snaps, '2026-12-20T10-00-00'));
  assert.equal(await program.daily(new Date('2026-12-20T11:00:00')), null);

  const clone = dataSnapshotsFor('clone', data, snaps);
  await assert.rejects(clone.take('метка', new Date('2026-12-21T10:00:00')), /нет своего git/);
  assert.deepEqual(await listSnapshots(snaps), ['2026-12-20T10-00-00']);
});
