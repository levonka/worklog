import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installModeOf, linksBrowserOf, programHome, programPaths } from './install-mode.ts';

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
});

test('ссылки: в клоне Chrome, в программе браузер по умолчанию, настройка перекрывает', () => {
  assert.equal(linksBrowserOf('clone', undefined), 'chrome');
  assert.equal(linksBrowserOf('program', undefined), 'system');
  assert.equal(linksBrowserOf('clone', 'system'), 'system');
  assert.equal(linksBrowserOf('program', 'chrome'), 'chrome');
  assert.equal(linksBrowserOf('program', 'safari'), 'system');
});
