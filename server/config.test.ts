import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

test('Jira files and the profile default to ~/.config/worklog', () => {
  const script = "const c = await import('./server/config.ts'); console.log(JSON.stringify({ ...c.JIRA_FILES, pollMs: c.JIRA_POLL_MS, profile: c.PROFILE_PATH }))";
  const env = Object.fromEntries(Object.entries({ ...process.env, HOME: '/Users/someone' }).filter(([name]) => !name.startsWith('WORKLOG_JIRA_') && name !== 'WORKLOG_PROFILE' && name !== 'WORKLOG_ENV_FILE'));
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: path.resolve(import.meta.dirname, '..'), env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    p12Path: '/Users/someone/.config/worklog/jira.p12',
    caPath: '/Users/someone/.config/worklog/jira-ca.crt',
    keychainService: 'worklog-jira-p12',
    tokenService: 'worklog-jira-token',
    pollMs: 300000,
    profile: '/Users/someone/.config/worklog/profile.json',
  });
});

const CONFIG_KEYS = ['WORKLOG_CODE_ROOT', 'WORKLOG_EDITOR', 'WORKLOG_EDITOR_BIN', 'WORKLOG_TERMINAL', 'WORKLOG_CLAUDE_BIN', 'WORKLOG_CODEX_BIN', 'WORKLOG_AGENT', 'WORKLOG_JIRA', 'WORKLOG_ENV_FILE'];

function configIn(envFile: string, extra: Record<string, string> = {}) {
  const script = "const c = await import('./server/config.ts'); console.log(JSON.stringify({ codeRoot: c.CODE_ROOT ?? null, editor: c.EDITOR, terminal: c.TERMINAL, agents: c.AGENT_SETUP, jiraOn: c.JIRA_ON }))";
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !CONFIG_KEYS.includes(name)));
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...base, WORKLOG_ENV_FILE: envFile, ...extra },
    encoding: 'utf8',
  });
}

function tempEnvFile(text: string | null): { file: string; done: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), 'worklog-config-'));
  const file = path.join(dir, 'env');
  if (text !== null) writeFileSync(file, text);
  return { file, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('config prefers the environment over the env file over the default', t => {
  const env = tempEnvFile('WORKLOG_CODE_ROOT=/from/file\nWORKLOG_EDITOR=vscode\n');
  t.after(env.done);
  const result = configIn(env.file, { WORKLOG_EDITOR: 'cursor' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { codeRoot: '/from/file', editor: { name: 'cursor', bin: 'cursor' }, terminal: 'terminal', agents: { main: 'claude', bins: { claude: 'claude' } }, jiraOn: true });
});

test('config leaves the code root unset without env', t => {
  const env = tempEnvFile(null);
  t.after(env.done);
  const result = configIn(env.file);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { codeRoot: null, editor: null, terminal: 'terminal', agents: { main: 'claude', bins: { claude: 'claude' } }, jiraOn: true });
});

test('config takes WORKLOG_EDITOR=none as no editor and WORKLOG_JIRA=off as Jira put off', t => {
  const env = tempEnvFile('WORKLOG_EDITOR=none\nWORKLOG_EDITOR_BIN=/usr/local/bin/zed\nWORKLOG_JIRA=off\n');
  t.after(env.done);
  const result = configIn(env.file);
  assert.equal(result.status, 0, result.stderr);
  const { editor, jiraOn } = JSON.parse(result.stdout);
  assert.equal(editor, null);
  assert.equal(jiraOn, false);
});

test('config refuses an unknown terminal or editor', t => {
  const env = tempEnvFile('WORKLOG_TERMINAL=termnal\n');
  t.after(env.done);
  const terminal = configIn(env.file);
  assert.notEqual(terminal.status, 0);
  assert.match(terminal.stderr, /Некорректное значение WORKLOG_TERMINAL: termnal/);
  const editor = configIn(env.file, { WORKLOG_TERMINAL: 'warp', WORKLOG_EDITOR: 'vim' });
  assert.notEqual(editor.status, 0);
  assert.match(editor.stderr, /Некорректное значение WORKLOG_EDITOR: vim/);
});

test('config refuses a relative code root', t => {
  const env = tempEnvFile('WORKLOG_CODE_ROOT=Projects/app\n');
  t.after(env.done);
  const result = configIn(env.file);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Некорректное значение WORKLOG_CODE_ROOT: Projects\/app \(нужен полный путь\)/);
});

test('the test run never reads the real env file', () => {
  assert.notEqual(process.env.WORKLOG_ENV_FILE, undefined);
  assert.notEqual(path.resolve(process.env.WORKLOG_ENV_FILE ?? ''), path.join(homedir(), '.config', 'worklog', 'env'));
});

test('integration settings are read anew from the env file, the start values stay', t => {
  const env = tempEnvFile('WORKLOG_JIRA=off\n');
  t.after(env.done);
  const script = [
    "const c = await import('./server/config.ts');",
    "const { writeFileSync } = await import('node:fs');",
    "writeFileSync(c.ENV_FILE, 'WORKLOG_JIRA=on\\nWORKLOG_CODEX_BIN=/opt/codex\\nWORKLOG_WHISPER_BIN=/opt/whisper\\nWORKLOG_WHISPER_MODEL=/opt/model.bin\\nWORKLOG_EDITOR=vscode\\nWORKLOG_TERMINAL=warp\\n');",
    'const fresh = c.integrationSettings();',
    'console.log(JSON.stringify({ startJira: c.JIRA_ON, jiraOn: fresh.jiraOn, codex: fresh.agents.bins.codex, whisper: fresh.transcribe.whisperBin, editor: fresh.editor?.name, terminal: fresh.terminal }));',
  ].join(' ');
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !CONFIG_KEYS.includes(name) && !name.startsWith('WORKLOG_WHISPER')));
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: path.resolve(import.meta.dirname, '..'), env: { ...base, WORKLOG_ENV_FILE: env.file }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { startJira: false, jiraOn: true, codex: '/opt/codex', whisper: '/opt/whisper', editor: 'vscode', terminal: 'warp' });
});

test('chat settings: the address is its https origin, the user id is trimmed, anything else is null', t => {
  const run = (text: string): unknown => {
    const env = tempEnvFile(text);
    t.after(env.done);
    const script = "const c = await import('./server/config.ts'); console.log(JSON.stringify({ origin: c.CHAT_ORIGIN, user: c.CHAT_USER }));";
    const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !CONFIG_KEYS.includes(name)));
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: path.resolve(import.meta.dirname, '..'), env: { ...base, WORKLOG_ENV_FILE: env.file }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(run('WORKLOG_CHAT_URL=https://chat.example.com/home\nWORKLOG_CHAT_USER=  uid1 \n'), { origin: 'https://chat.example.com', user: 'uid1' });
  assert.deepEqual(run('WORKLOG_CHAT_URL=http://chat.example.com\nWORKLOG_CHAT_USER=   \n'), { origin: null, user: null });
});

function dirsIn(extra: Record<string, string>) {
  const script = "const c = await import('./server/config.ts'); console.log(JSON.stringify({ mode: c.INSTALL_MODE, home: c.PROGRAM_HOME, data: c.DATA_DIR, logs: c.LOGS_DIR, snapshots: c.SNAPSHOT_PLACE, update: c.UPDATE_RUN_FILE }))";
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('WORKLOG_') || name === 'WORKLOG_UPDATE_CHECK'));
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...base, WORKLOG_ENV_FILE: '/nonexistent/worklog-env', ...extra },
    encoding: 'utf8',
  });
}

test('config в режиме программы кладёт данные, логи и снимки в папку программы', t => {
  const home = mkdtempSync(path.join(tmpdir(), 'worklog-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const result = dirsIn({ WORKLOG_INSTALL_MODE: 'program', WORKLOG_HOME: home });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    mode: 'program',
    home,
    data: path.join(home, 'data'),
    logs: path.join(home, 'logs'),
    snapshots: { installMode: 'program', snapshotsDir: path.join(home, 'snapshots') },
    update: path.join(home, 'logs', 'update.json'),
  });
});

test('config в клоне держит данные и логи в папке клона', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const result = dirsIn({ WORKLOG_INSTALL_MODE: 'clone' });
  assert.equal(result.status, 0, result.stderr);
  const dirs = JSON.parse(result.stdout);
  assert.equal(dirs.mode, 'clone');
  assert.equal(dirs.data, path.join(root, 'data'));
  assert.equal(dirs.logs, path.join(root, 'logs'));
  assert.equal(dirs.update, path.join(root, 'logs', 'update.json'));
  assert.deepEqual(dirs.snapshots, { installMode: 'clone' });
});

test('config отвергает режим вне clone и program', () => {
  const result = dirsIn({ WORKLOG_INSTALL_MODE: 'cloud' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /WORKLOG_INSTALL_MODE/);
});

test('config: WORKLOG_DATA_DIR перекрывает папку данных программы', t => {
  const home = mkdtempSync(path.join(tmpdir(), 'worklog-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const result = dirsIn({ WORKLOG_INSTALL_MODE: 'program', WORKLOG_HOME: home, WORKLOG_DATA_DIR: path.join(home, 'elsewhere') });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).data, path.join(home, 'elsewhere'));
});

test('LINKS_BROWSER: по режиму и с перекрытием из настройки', () => {
  const script = "const c = await import('./server/config.ts'); console.log(c.LINKS_BROWSER)";
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'WORKLOG_LINKS_BROWSER' && name !== 'WORKLOG_INSTALL_MODE'));
  const env = tempEnvFile(null);
  try {
    const links = (extra: Record<string, string>): string => {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: path.resolve(import.meta.dirname, '..'), env: { ...base, WORKLOG_ENV_FILE: env.file, ...extra }, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    assert.equal(links({ WORKLOG_INSTALL_MODE: 'clone' }), 'chrome');
    assert.equal(links({ WORKLOG_INSTALL_MODE: 'program' }), 'system');
    assert.equal(links({ WORKLOG_INSTALL_MODE: 'program', WORKLOG_LINKS_BROWSER: 'chrome' }), 'chrome');
    assert.equal(links({ WORKLOG_INSTALL_MODE: 'clone', WORKLOG_LINKS_BROWSER: 'system' }), 'system');
  } finally {
    env.done();
  }
});

function secretsBinIn(extra: Record<string, string>): string {
  const script = "const c = await import('./server/config.ts'); console.log(JSON.stringify(c.SECRETS_BIN))";
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('WORKLOG_')));
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...base, WORKLOG_ENV_FILE: '/nonexistent/worklog-env', WORKLOG_PROFILE: '/nonexistent/worklog-profile.json', WORKLOG_UPDATE_CHECK: 'off', ...extra },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('SECRETS_BIN: программа на Windows — worklog-secrets.exe в bin папки программы, настройка перекрывает; клон и мак — пусто', t => {
  const home = mkdtempSync(path.join(tmpdir(), 'worklog-home-Тест Тестов-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const program = { WORKLOG_INSTALL_MODE: 'program', WORKLOG_HOME: home };
  assert.equal(secretsBinIn({ ...program, WORKLOG_PLATFORM: 'win' }), path.win32.join(home, 'bin', 'worklog-secrets.exe'));
  assert.equal(secretsBinIn({ ...program, WORKLOG_PLATFORM: 'win', WORKLOG_SECRETS_BIN: '/opt/worklog-secrets' }), '/opt/worklog-secrets');
  assert.equal(secretsBinIn({ WORKLOG_INSTALL_MODE: 'clone', WORKLOG_HOME: home, WORKLOG_PLATFORM: 'win' }), '');
  assert.equal(secretsBinIn({ ...program, WORKLOG_PLATFORM: 'mac' }), '');
  assert.equal(secretsBinIn({ WORKLOG_INSTALL_MODE: 'clone', WORKLOG_PLATFORM: 'mac' }), '');
});
