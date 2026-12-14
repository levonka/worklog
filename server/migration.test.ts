import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { InstallMode, MigrationView } from '../shared/model.ts';
import { createApp } from './app.ts';
import { MIGRATION_FILE, migrationView, recordMigration } from './migration.ts';

const DAY_MS = 24 * 60 * 60_000;
const AT = '2026-12-01T09:00:00.000Z';

async function tempDir(t: TestContext, name: string): Promise<string> {
  // real path: tmpdir() on the Mac is a link, and the record keeps the real one
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), `worklog-migration-${name}-`)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** a clone folder with .git and the data folder that records the move to it */
async function setup(t: TestContext): Promise<{ dataDir: string; clone: string }> {
  const dataDir = await tempDir(t, 'data');
  const clone = await tempDir(t, 'clone');
  await mkdir(path.join(clone, '.git'));
  return { dataDir, clone };
}

async function writeRecord(dataDir: string, record: unknown): Promise<void> {
  await writeFile(path.join(dataDir, MIGRATION_FILE), JSON.stringify(record));
}

function after(days: number): () => Date {
  return () => new Date(Date.parse(AT) + days * DAY_MS);
}

function view(dataDir: string, mode: InstallMode, now: () => Date, log: (line: string) => void = () => {}): Promise<MigrationView> {
  return migrationView({ dataDir, mode, now, log });
}

test('без записи о переезде напоминания нет', async t => {
  const { dataDir } = await setup(t);
  assert.deepEqual(await view(dataDir, 'program', after(30)), { mode: 'program', clone: null, remind: false });
});

test('через 6 дней напоминания нет, через 7 — есть', async t => {
  const { dataDir, clone } = await setup(t);
  await writeRecord(dataDir, { clone, at: AT });
  assert.deepEqual(await view(dataDir, 'program', () => new Date(Date.parse(AT) + 7 * DAY_MS - 1)), { mode: 'program', clone, remind: false });
  assert.equal((await view(dataDir, 'program', after(6))).remind, false);
  assert.deepEqual(await view(dataDir, 'program', after(7)), { mode: 'program', clone, remind: true });
});

test('клон без .git или удалённый — напоминания нет, файл не трогается', async t => {
  const { dataDir, clone } = await setup(t);
  await writeRecord(dataDir, { clone, at: AT });
  const before = await readFile(path.join(dataDir, MIGRATION_FILE), 'utf8');

  await rm(path.join(clone, '.git'), { recursive: true });
  assert.equal((await view(dataDir, 'program', after(8))).remind, false);

  await rm(clone, { recursive: true });
  assert.deepEqual(await view(dataDir, 'program', after(8)), { mode: 'program', clone, remind: false });
  assert.equal(await readFile(path.join(dataDir, MIGRATION_FILE), 'utf8'), before);
});

test('скрытое напоминание не показывается', async t => {
  const { dataDir, clone } = await setup(t);
  await writeRecord(dataDir, { clone, at: AT, dismissedAt: '2026-12-09T09:00:00.000Z' });
  assert.equal((await view(dataDir, 'program', after(8))).remind, false);
});

test('в клоне напоминания нет', async t => {
  const { dataDir, clone } = await setup(t);
  await writeRecord(dataDir, { clone, at: AT });
  assert.deepEqual(await view(dataDir, 'clone', after(8)), { mode: 'clone', clone, remind: false });
});

test('битый файл — напоминания нет и одна строка в логе', async t => {
  const { dataDir } = await setup(t);
  for (const text of ['{ не json', JSON.stringify({ clone: 5, at: AT }), JSON.stringify({ clone: '/x', at: 'вчера' })]) {
    await writeFile(path.join(dataDir, MIGRATION_FILE), text);
    const lines: string[] = [];
    assert.deepEqual(await view(dataDir, 'program', after(8), line => lines.push(line)), { mode: 'program', clone: null, remind: false });
    assert.equal(lines.length, 1);
    assert.match(lines[0], new RegExp(MIGRATION_FILE.replace('.', '\\.')));
  }
});

test('recordMigration пишет абсолютный путь и время, повтор перезаписывает и снимает скрытие', async t => {
  const { dataDir, clone } = await setup(t);
  const first = await recordMigration(dataDir, path.join(clone, '..', path.basename(clone)), new Date(AT));
  assert.deepEqual(first, { clone, at: AT });
  assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, MIGRATION_FILE), 'utf8')), { clone, at: AT });

  await writeRecord(dataDir, { clone, at: AT, dismissedAt: '2026-12-09T09:00:00.000Z' });
  const later = '2026-12-10T09:00:00.000Z';
  await recordMigration(dataDir, clone, new Date(later));
  assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, MIGRATION_FILE), 'utf8')), { clone, at: later });
});

test('recordMigration отказывает на несуществующую папку и папку без .git', async t => {
  const { dataDir, clone } = await setup(t);
  await assert.rejects(recordMigration(dataDir, path.join(clone, 'нет-такой'), new Date(AT)), /Нет такой папки/);
  await rm(path.join(clone, '.git'), { recursive: true });
  await assert.rejects(recordMigration(dataDir, clone, new Date(AT)), /нет \.git/);
  await assert.rejects(readFile(path.join(dataDir, MIGRATION_FILE)), { code: 'ENOENT' });
});

test('recordMigration по ссылке на клон пишет настоящий путь: ссылку убрали — напоминание есть', async t => {
  const { dataDir, clone } = await setup(t);
  const links = await tempDir(t, 'links');
  const link = path.join(links, 'worklog');
  await symlink(clone, link);
  assert.deepEqual(await recordMigration(dataDir, link, new Date(AT)), { clone, at: AT });
  await rm(link);
  assert.deepEqual(await view(dataDir, 'program', after(8)), { mode: 'program', clone, remind: true });
});

test('.git файлом (worktree): переезд записывается и напоминание есть', async t => {
  const { dataDir, clone } = await setup(t);
  await rm(path.join(clone, '.git'), { recursive: true });
  await writeFile(path.join(clone, '.git'), 'gitdir: /elsewhere/.git/worktrees/worklog\n');
  assert.deepEqual(await recordMigration(dataDir, clone, new Date(AT)), { clone, at: AT });
  assert.equal((await view(dataDir, 'program', after(8))).remind, true);
});

async function start(t: TestContext, dataDir: string, mode: InstallMode, now: () => Date): Promise<string> {
  const app = await createApp({ dataDir, port: 0, staticDir: path.join(dataDir, 'missing'), idleMs: 60_000, migration: { mode, now, log: () => {} } });
  t.after(() => app.close());
  return app.url;
}

function dismiss(base: string): Promise<Response> {
  return fetch(`${base}/api/migration/dismiss`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
}

test('GET /api/migration отдаёт режим, клон и напоминание; POST dismiss скрывает', async t => {
  const { dataDir, clone } = await setup(t);
  await writeRecord(dataDir, { clone, at: AT });
  const base = await start(t, dataDir, 'program', after(8));
  assert.deepEqual(await (await fetch(`${base}/api/migration`)).json(), { mode: 'program', clone, remind: true });

  const response = await dismiss(base);
  assert.equal(response.status, 204);
  const saved: unknown = JSON.parse(await readFile(path.join(dataDir, MIGRATION_FILE), 'utf8'));
  assert.deepEqual(saved, { clone, at: AT, dismissedAt: after(8)().toISOString() });
  assert.deepEqual(await (await fetch(`${base}/api/migration`)).json(), { mode: 'program', clone, remind: false });
});

test('POST /api/migration/dismiss без записи о переезде ничего не создаёт', async t => {
  const { dataDir } = await setup(t);
  const base = await start(t, dataDir, 'program', after(8));
  assert.equal((await dismiss(base)).status, 204);
  await assert.rejects(readFile(path.join(dataDir, MIGRATION_FILE)), { code: 'ENOENT' });
});

test('GET /api/migration в клоне отвечает режимом клона', async t => {
  const { dataDir } = await setup(t);
  const base = await start(t, dataDir, 'clone', after(8));
  assert.deepEqual(await (await fetch(`${base}/api/migration`)).json(), { mode: 'clone', clone: null, remind: false });
});
