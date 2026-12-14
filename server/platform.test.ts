import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { chromeDir, platformFrom, platformOf, samePath, SECRET_STORE_LABEL, secretRefused } from './platform.ts';
import { WIN_SKIP } from './win-skip.ts';

test('platformOf: win32 — win, остальное — mac', () => {
  assert.equal(platformOf('win32'), 'win');
  assert.equal(platformOf('darwin'), 'mac');
  assert.equal(platformOf('linux'), 'mac');
});

test('platformFrom: WORKLOG_PLATFORM главнее системы, чужое значение — ошибка', () => {
  assert.equal(platformFrom(undefined, 'win32'), 'win');
  assert.equal(platformFrom('', 'darwin'), 'mac');
  assert.equal(platformFrom('win', 'darwin'), 'win');
  assert.equal(platformFrom('mac', 'win32'), 'mac');
  assert.throws(() => platformFrom('linux', 'darwin'), { message: 'Некорректное значение WORKLOG_PLATFORM: linux (mac, win)' });
});

test('CHROME_DIR по платформе: мак — как раньше, Windows — User Data в LOCALAPPDATA', () => {
  assert.equal(chromeDir('mac', {}, '/Users/test'), '/Users/test/Library/Application Support/Google/Chrome');
  assert.equal(chromeDir('win', { LOCALAPPDATA: 'C:\\Users\\Тест Тестов\\AppData\\Local' }, 'C:\\Users\\Тест Тестов'), 'C:\\Users\\Тест Тестов\\AppData\\Local\\Google\\Chrome\\User Data');
  assert.equal(chromeDir('win', {}, 'C:\\Users\\Тест Тестов'), 'C:\\Users\\Тест Тестов\\AppData\\Local\\Google\\Chrome\\User Data');
});

test('тексты о хранилище секретов: на маке прежние', () => {
  assert.equal(`нет токена в ${SECRET_STORE_LABEL.mac} (x)`, 'нет токена в связке ключей (x)');
  assert.equal(SECRET_STORE_LABEL.win, 'Диспетчере учётных данных Windows');
  assert.equal(secretRefused('mac', 'worklog-jira-token'), 'Связка ключей не приняла значение (worklog-jira-token)');
  assert.equal(secretRefused('win', 'worklog-jira-token'), 'Диспетчер учётных данных Windows не принял значение (worklog-jira-token)');
});

function configWith(extra: Record<string, string>) {
  const script = "const c = await import('./server/config.ts'); console.log(JSON.stringify({ platform: c.PLATFORM, chromeDir: c.CHROME_DIR, secretsBin: c.SECRETS_BIN }))";
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('WORKLOG_')));
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...base, WORKLOG_ENV_FILE: '/nonexistent/worklog-env', WORKLOG_PROFILE: '/nonexistent/worklog-profile.json', WORKLOG_UPDATE_CHECK: 'off', HOME: '/Users/test', ...extra },
    encoding: 'utf8',
  });
}

test('config: без WORKLOG_PLATFORM платформа системная, CHROME_DIR от HOME (мак) или LOCALAPPDATA (Windows), SECRETS_BIN пуст', () => {
  const localAppData = 'C:\\Users\\Тест Тестов\\AppData\\Local';
  const system = configWith({ LOCALAPPDATA: localAppData });
  assert.equal(system.status, 0, system.stderr);
  const chrome = WIN_SKIP ? path.win32.join(localAppData, 'Google', 'Chrome', 'User Data') : '/Users/test/Library/Application Support/Google/Chrome';
  assert.deepEqual(JSON.parse(system.stdout), { platform: platformOf(process.platform), chromeDir: chrome, secretsBin: '' });
});

test('config: PLATFORM и CHROME_DIR из WORKLOG_PLATFORM, SECRETS_BIN из WORKLOG_SECRETS_BIN', () => {
  const win = configWith({ WORKLOG_PLATFORM: 'win', LOCALAPPDATA: 'C:\\Users\\Тест Тестов\\AppData\\Local', WORKLOG_SECRETS_BIN: '/opt/worklog-secrets' });
  assert.equal(win.status, 0, win.stderr);
  assert.deepEqual(JSON.parse(win.stdout), { platform: 'win', chromeDir: 'C:\\Users\\Тест Тестов\\AppData\\Local\\Google\\Chrome\\User Data', secretsBin: '/opt/worklog-secrets' });
  const wrong = configWith({ WORKLOG_PLATFORM: 'linux' });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /Некорректное значение WORKLOG_PLATFORM: linux/);
});

test('samePath: на Windows регистр, / и \\, хвостовой разделитель и \\\\?\\ не важны', () => {
  assert.equal(samePath('win', 'C:\\Users\\Тест Тестов\\app.bot\\base', 'c:/users/тест тестов/APP.BOT/base'), true);
  assert.equal(samePath('win', 'C:\\Users\\Тест Тестов\\Worklog\\', 'C:\\Users\\Тест Тестов\\Worklog'), true);
  assert.equal(samePath('win', '\\\\?\\C:\\Users\\Тест Тестов\\Worklog', 'C:/Users/Тест Тестов/Worklog/'), true);
  assert.equal(samePath('win', 'C:\\', 'c:/'), true);
  assert.equal(samePath('win', 'C:\\Users\\Тест Тестов\\Worklog', 'C:\\Users\\Тест Тестов\\Worklog2'), false);
  assert.equal(samePath('win', 'C:\\Worklog', 'D:\\Worklog'), false);
});

test('samePath: на маке строго, после path.resolve', () => {
  assert.equal(samePath('mac', '/Users/test/app/', '/Users/test/app'), true);
  assert.equal(samePath('mac', '/Users/test/x/../app', '/Users/test/app'), true);
  assert.equal(samePath('mac', '/Users/test/App', '/Users/test/app'), false);
  assert.equal(samePath('mac', '/Users/test/app\\x', '/Users/test/app/x'), false);
});
