import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { homedir } from 'node:os';
import type { SettingName } from './env-file.ts';
import { botSettingsIn, parseEnvFile, readEnvFile, settingProblem, withEnvValue } from './env-file.ts';
import { BOT_DEFAULTS } from '../shared/model.ts';

test('parseEnvFile keeps the value verbatim after the first =', () => {
  assert.deepEqual(parseEnvFile('WORKLOG_CODE_ROOT=/Users/x/My Projects/a=b\n'), { WORKLOG_CODE_ROOT: '/Users/x/My Projects/a=b' });
});

test('parseEnvFile skips comments, blank and foreign lines, the last line wins', () => {
  assert.deepEqual(parseEnvFile('# x\n\nPATH=/bin\nWORKLOG_EDITOR=vscode\r\nWORKLOG_EDITOR=cursor\n'), { WORKLOG_EDITOR: 'cursor' });
});

test('readEnvFile gives nothing without a file', async (t: TestContext) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-env-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.deepEqual(readEnvFile(path.join(dir, 'env')), {});
});

test('parseEnvFile drops one pair of surrounding quotes and expands a leading ~/', () => {
  assert.deepEqual(parseEnvFile('WORKLOG_CODE_ROOT="/Users/x/My Projects/app"\nWORKLOG_CLAUDE_BIN=~/.local/bin/claude\nWORKLOG_EDITOR_BIN=\'/opt/it\'s\'\n'), {
    WORKLOG_CODE_ROOT: '/Users/x/My Projects/app',
    WORKLOG_CLAUDE_BIN: path.join(homedir(), '.local/bin/claude'),
    WORKLOG_EDITOR_BIN: "/opt/it's",
  });
});

test('parseEnvFile refuses a line it would otherwise drop silently', () => {
  for (const line of ['export WORKLOG_EDITOR=vscode', 'WORKLOG_TERMINAL = iterm', 'WORKLOG_CODE_ROOT']) {
    assert.throws(() => parseEnvFile(`# ok\n${line}\n`), { message: `Не понял строку 2 файла настроек: ${line} (нужно WORKLOG_ИМЯ=значение)` }, line);
  }
});

test('withEnvValue replaces the first line of a name and drops its repeats', () => {
  const text = '# мой\nWORKLOG_EDITOR=vscode\nWORKLOG_PORT=1\nWORKLOG_EDITOR=cursor\n';
  assert.equal(withEnvValue(text, 'WORKLOG_EDITOR', 'jetbrains'), '# мой\nWORKLOG_EDITOR=jetbrains\nWORKLOG_PORT=1\n');
});

test('withEnvValue appends a missing name and removes one set to empty', () => {
  assert.equal(withEnvValue('', 'WORKLOG_TERMINAL', 'warp'), 'WORKLOG_TERMINAL=warp\n');
  assert.equal(withEnvValue('# x\n\nWORKLOG_PORT=1', 'WORKLOG_TERMINAL', 'warp'), '# x\n\nWORKLOG_PORT=1\nWORKLOG_TERMINAL=warp\n');
  assert.equal(withEnvValue('WORKLOG_TERMINAL=warp\nWORKLOG_PORT=1\n', 'WORKLOG_TERMINAL', ''), 'WORKLOG_PORT=1\n');
  assert.equal(withEnvValue('WORKLOG_TERMINAL=warp\n', 'WORKLOG_TERMINAL', ''), '');
});

test('withEnvValue keeps a value with spaces, = and quotes readable as is', () => {
  for (const value of ['/a b/c=d', '"x"', "'y'", "it's", '"half']) {
    assert.equal(parseEnvFile(withEnvValue('', 'WORKLOG_CODE_ROOT', value)).WORKLOG_CODE_ROOT, value);
  }
});

test('withEnvValue refuses a value with a line break', () => {
  assert.throws(() => withEnvValue('', 'WORKLOG_CODE_ROOT', '/a\nWORKLOG_PORT=1'), /перенос строки/);
});

test('settingProblem takes decimal digits within the limit and named choices only', () => {
  for (const raw of ['0x10', '1e3', '-1', ' 1', '1.5', '70000']) assert.match(settingProblem('WORKLOG_PORT', raw) ?? '', /до 65535/);
  assert.equal(settingProblem('WORKLOG_PORT', '65535'), null);
  assert.equal(settingProblem('WORKLOG_IDLE_MS', 'soon'), 'нужно целое число');
  assert.equal(settingProblem('WORKLOG_TERMINAL', 'termnal'), 'warp, iterm, terminal, windows-terminal, powershell');
  assert.equal(settingProblem('WORKLOG_CODE_ROOT', 'Projects/app'), 'нужен полный путь');
  assert.equal(settingProblem('WORKLOG_CLAUDE_BIN', 'claude'), null);
});

test('settingProblem lets the editor be none and Jira be switched off', () => {
  assert.equal(settingProblem('WORKLOG_EDITOR', 'none'), null);
  assert.equal(settingProblem('WORKLOG_JIRA', 'off'), null);
  assert.equal(settingProblem('WORKLOG_JIRA', 'on'), null);
  assert.equal(settingProblem('WORKLOG_JIRA', 'no'), 'on, off');
  assert.equal(settingProblem('WORKLOG_UPDATE_CHECK', 'off'), null);
  assert.equal(settingProblem('WORKLOG_UPDATE_CHECK', 'on'), null);
  assert.equal(settingProblem('WORKLOG_UPDATE_CHECK', 'never'), 'on, off');
});

test('settingProblem: настройки бота', () => {
  assert.equal(settingProblem('WORKLOG_BOT', 'yes'), 'on, off');
  assert.equal(settingProblem('WORKLOG_BOT', 'on'), null);
  assert.equal(settingProblem('WORKLOG_BOT_LIMIT', '1001'), 'нужно целое число до 1000');
  assert.equal(settingProblem('WORKLOG_BOT_LIMIT', '20'), null);
});

test('botSettingsIn: значения по умолчанию, список логинов, включение без списка', () => {
  const from = (values: Partial<Record<SettingName, string>>) => botSettingsIn(name => values[name]);
  assert.deepEqual(from({}), { on: false, people: [], trigger: 'бот', model: 'haiku', effort: null, limit: 20, prefix: BOT_DEFAULTS.prefix });
  assert.deepEqual(from({ WORKLOG_BOT_PEOPLE: ' ivanov_aa, ,petrova_bb ' }).people, ['ivanov_aa', 'petrova_bb']);
  assert.equal(from({ WORKLOG_BOT: 'on' }).on, false);
  assert.equal(from({ WORKLOG_BOT: 'on', WORKLOG_BOT_PEOPLE: 'ivanov_aa' }).on, true);
  assert.deepEqual(from({ WORKLOG_BOT_TRIGGER: 'робот', WORKLOG_BOT_MODEL: 'sonnet', WORKLOG_BOT_LIMIT: '5', WORKLOG_BOT_PREFIX: '🤖 Ответ:' }), { on: false, people: [], trigger: 'робот', model: 'sonnet', effort: null, limit: 5, prefix: '🤖 Ответ:' });
});

test('settingProblem принимает режим работы clone и program и только их', () => {
  assert.equal(settingProblem('WORKLOG_INSTALL_MODE', 'clone'), null);
  assert.equal(settingProblem('WORKLOG_INSTALL_MODE', 'program'), null);
  assert.equal(settingProblem('WORKLOG_INSTALL_MODE', 'cloud'), 'clone, program');
});

test('settingProblem: адрес выпусков — https или 127.0.0.1, без пароля', () => {
  assert.equal(settingProblem('WORKLOG_RELEASES_URL', 'https://example.com/o/r/releases'), null);
  assert.equal(settingProblem('WORKLOG_RELEASES_URL', 'http://127.0.0.1:4500'), null);
  for (const raw of ['http://example.com/r', 'ftp://example.com', 'example.com', 'https://user:pw@example.com/r']) assert.notEqual(settingProblem('WORKLOG_RELEASES_URL', raw), null);
});

test('settingProblem: модель и effort агентов и бота — по спискам агента', () => {
  assert.equal(settingProblem('WORKLOG_CLAUDE_MODEL', 'opus'), null);
  assert.equal(settingProblem('WORKLOG_CODEX_EFFORT', 'minimal'), null);
  assert.equal(settingProblem('WORKLOG_BOT_EFFORT', 'low'), null);
  assert.match(settingProblem('WORKLOG_CLAUDE_EFFORT', 'minimal') ?? '', /low, medium, high, xhigh, max/);
  assert.match(settingProblem('WORKLOG_CODEX_MODEL', 'a b') ?? '', /без пробелов/);
  assert.match(settingProblem('WORKLOG_BOT_EFFORT', 'minimal') ?? '', /low, medium/);
});

test('settingProblem: шаблон ветки кончается на {keys}, разделитель — 1–3 символа', () => {
  for (const ok of ['{keys}', 'feature/{keys}', 'my.fix-{keys}']) assert.equal(settingProblem('WORKLOG_BRANCH_TEMPLATE', ok), null);
  for (const bad of ['{keys}-x', 'a b{keys}', 'feature/']) assert.match(settingProblem('WORKLOG_BRANCH_TEMPLATE', bad) ?? '', /кончается на \{keys\}/);
  for (const ok of ['_', '-', '__']) assert.equal(settingProblem('WORKLOG_BRANCH_SEPARATOR', ok), null);
  for (const bad of ['a b', '/', '____']) assert.match(settingProblem('WORKLOG_BRANCH_SEPARATOR', bad) ?? '', /1–3 символа/);
});
