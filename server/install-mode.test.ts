import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dataDirOf, installModeOf, installPlaces, linksBrowserOf, programHome, programPaths } from './install-mode.ts';

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-mode-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('режим: .git в корне — клон, без него — программа, настройка перекрывает', async t => {
  const root = await tempDir(t);
  assert.equal(installModeOf(root), 'program');
  await mkdir(path.join(root, '.git'));
  assert.equal(installModeOf(root), 'clone');
  assert.equal(installModeOf(root, 'program'), 'program');
  assert.equal(installModeOf(root, 'clone'), 'clone');
});

test('режим: .git файлом (рабочее дерево) — тоже клон', async t => {
  const root = await tempDir(t);
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path.join(root, '.git'), 'gitdir: /elsewhere\n');
  assert.equal(installModeOf(root), 'clone');
});

test('режим: неизвестное значение настройки не перекрывает', async t => {
  const root = await tempDir(t);
  assert.equal(installModeOf(root, 'другое'), 'program');
  assert.equal(installModeOf(root, ''), 'program');
});

test('папка программы по системе', () => {
  assert.equal(programHome('darwin', {}, '/Users/u'), '/Users/u/Library/Application Support/Worklog');
  assert.equal(programHome('win32', { LOCALAPPDATA: 'C:\\Users\\Лев\\AppData\\Local' }, 'C:\\Users\\Лев'), path.win32.join('C:\\Users\\Лев\\AppData\\Local', 'Worklog'));
  assert.equal(programHome('darwin', { WORKLOG_HOME: '/tmp/w' }, '/Users/u'), '/tmp/w');
});

test('папка программы: Windows без LOCALAPPDATA и другие системы', () => {
  assert.equal(programHome('win32', {}, 'C:\\Users\\Лев'), path.win32.join('C:\\Users\\Лев', 'AppData', 'Local', 'Worklog'));
  assert.equal(programHome('linux', {}, '/home/u'), '/home/u/.local/share/worklog');
  assert.equal(programHome('linux', { WORKLOG_HOME: '' }, '/home/u'), '/home/u/.local/share/worklog');
});

test('части папки программы', () => {
  const p = programPaths('/h');
  assert.deepEqual(p, { app: '/h/app', current: '/h/app/current', data: '/h/data', snapshots: '/h/snapshots', logs: '/h/logs', downloads: '/h/downloads' });
  assert.equal(programPaths('C:\\W', path.win32).data, 'C:\\W\\data');
});

test('папка данных: настройка, иначе своя у программы и у клона', () => {
  assert.equal(dataDirOf('clone', '/c', '/h', undefined), '/c/data');
  assert.equal(dataDirOf('program', '/c', '/h', undefined), '/h/data');
  assert.equal(dataDirOf('program', '/c', '/h', '/d'), '/d');
  assert.equal(dataDirOf('program', 'C:\\c', 'C:\\h', undefined, path.win32), 'C:\\h\\data');
});

test('where в клоне: корень — клон, папки программы нет, инструкция в корне', async t => {
  const root = await tempDir(t);
  await mkdir(path.join(root, '.git'));
  const places = installPlaces('mac', root, {}, {}, '/Users/u');
  assert.deepEqual(places, { mode: 'clone', root, home: null, data: path.join(root, 'data'), install: path.join(root, 'INSTALL.md') });
});

test('where в программе на маке: папка программы, её данные, инструкция в версии', async t => {
  const root = path.join(await tempDir(t), 'app', '2026.12.14');
  const byDefault = installPlaces('mac', root, { installMode: 'program' }, {}, '/Users/u');
  assert.deepEqual(byDefault, {
    mode: 'program',
    root,
    home: '/Users/u/Library/Application Support/Worklog',
    data: '/Users/u/Library/Application Support/Worklog/data',
    install: path.join(root, 'INSTALL.md'),
  });
  const moved = installPlaces('mac', root, { installMode: 'program', home: '/tmp/w', dataDir: '/tmp/d' }, {}, '/Users/u');
  assert.equal(moved.home, '/tmp/w');
  assert.equal(moved.data, '/tmp/d');
});

test('where: WORKLOG_DATA_DIR перекрывает данные и в клоне', async t => {
  const root = await tempDir(t);
  await mkdir(path.join(root, '.git'));
  assert.equal(installPlaces('mac', root, { dataDir: '/tmp/d' }, {}, '/Users/u').data, '/tmp/d');
});

test('where на Windows: пути через path.win32', () => {
  const root = 'C:\\Users\\u\\AppData\\Local\\Worklog\\app\\2026.12.14';
  const places = installPlaces('win', root, {}, { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'C:\\Users\\u');
  assert.deepEqual(places, {
    mode: 'program',
    root,
    home: 'C:\\Users\\u\\AppData\\Local\\Worklog',
    data: 'C:\\Users\\u\\AppData\\Local\\Worklog\\data',
    install: `${root}\\INSTALL.md`,
  });
  const moved = installPlaces('win', root, { home: 'D:\\W', dataDir: 'D:\\data' }, {}, 'C:\\Users\\u');
  assert.equal(moved.home, 'D:\\W');
  assert.equal(moved.data, 'D:\\data');
  for (const place of [places.root, places.home ?? '', places.data, places.install]) assert.ok(path.win32.isAbsolute(place), place);
});

test('ссылки: в клоне Chrome, в программе браузер по умолчанию, настройка перекрывает', () => {
  assert.equal(linksBrowserOf('clone', undefined), 'chrome');
  assert.equal(linksBrowserOf('program', undefined), 'system');
  assert.equal(linksBrowserOf('clone', 'system'), 'system');
  assert.equal(linksBrowserOf('program', 'chrome'), 'chrome');
  assert.equal(linksBrowserOf('program', 'safari'), 'system');
});
