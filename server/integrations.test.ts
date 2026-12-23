import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Profile } from '../shared/model.ts';
import { TEST_PROFILE } from '../shared/test-profile.ts';
import type { IntegrationsEnv } from './integrations.ts';
import { applyIntegrationSetting, readIntegrations, saveChat } from './integrations.ts';
import type { SecretWrite } from './secrets.ts';
import { secretStore } from './secrets.ts';

const NO_CERT: Profile = { ...TEST_PROFILE, jira: { url: 'https://jira.example.com', clientCert: false, stages: {} } };

async function rig(t: TestContext, profile: Profile | null = TEST_PROFILE): Promise<{ dir: string; env: IntegrationsEnv; keychain: Record<string, string>; bins: Record<string, string>; asked: { jira: number } }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-integrations-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'Terminal.app'), '');
  const keychain: Record<string, string> = {};
  const bins: Record<string, string> = {};
  const asked = { jira: 0 };
  const env: IntegrationsEnv = {
    profile,
    envFile: path.join(dir, 'env'),
    profilePath: path.join(dir, 'profile.json'),
    jiraOn: false,
    jiraFiles: { p12Path: path.join(dir, 'jira.p12'), caPath: path.join(dir, 'jira-ca.crt'), keychainService: 'test-p12', tokenService: 'test-token' },
    transcribe: { whisperBin: undefined, model: undefined, lang: 'auto', ffmpegBin: 'ffmpeg', tmpDir: dir },
    agents: { main: 'claude', bins: { claude: '/bin/sh' } },
    terminal: 'terminal',
    editor: null,
    platform: 'mac',
    talkOrigin: null,
    talkService: 'worklog-talk-token',
    chatOrigin: null,
    chatUser: null,
    chatService: 'worklog-chat-token',
    branch: {},
    models: {},
    home: dir,
    terminalApps: { warp: path.join(dir, 'Warp.app'), iterm: path.join(dir, 'iTerm.app'), terminal: path.join(dir, 'Terminal.app') },
    probes: {
      run: async () => ({ code: 0, stdout: '', stderr: '' }),
      readPassword: async service => (Object.hasOwn(keychain, service) ? keychain[service] : null),
      secretsPlatform: 'mac',
      jiraRequest: async () => {
        asked.jira++;
        return { status: 401, body: '' };
      },
      health: async () => 'free',
      findBin: async name => (Object.hasOwn(bins, name) ? bins[name] : null),
    },
  };
  return { dir, env, keychain, bins, asked };
}

const envText = (env: IntegrationsEnv): Promise<string> => readFile(env.envFile, 'utf8').catch(() => '');

test('readIntegrations: Jira is absent without the profile and «не подключена» with nothing saved', async t => {
  assert.equal((await readIntegrations((await rig(t, null)).env)).jira, null);
  const { env, asked } = await rig(t);
  const jira = (await readIntegrations(env)).jira;
  assert.ok(jira !== null);
  assert.deepEqual([jira.state, jira.steps], ['none', { cert: 'todo', password: 'todo', token: 'todo' }]);
  assert.equal(jira.tokenPageUrl, 'https://jira.example.com/secure/ViewProfile.jspa?selectedTab=com.atlassian.pats.pats-plugin:jira-user-personal-access-tokens');
  assert.equal(asked.jira, 0);
});

test('readIntegrations: Jira steps follow the saved certificate, password and token', async t => {
  const { env, keychain } = await rig(t);
  await writeFile(env.jiraFiles.p12Path, 'not a real certificate');
  await chmod(env.jiraFiles.p12Path, 0o600);
  keychain['test-p12'] = 'pass';
  keychain['test-token'] = 'token';
  const jira = (await readIntegrations(env)).jira;
  assert.deepEqual(jira?.steps, { cert: 'done', password: 'todo', token: 'done' });
  assert.equal(jira?.state, 'none');
});

test('readIntegrations: Jira without a certificate is «отключена» when off and «ошибка» when on and failing', async t => {
  const { env, keychain, asked } = await rig(t, NO_CERT);
  keychain['test-token'] = 'token';
  const off = (await readIntegrations(env)).jira;
  assert.deepEqual([off?.state, off?.steps], ['off', { cert: 'skip', password: 'skip', token: 'done' }]);
  assert.equal(asked.jira, 0);
  const on = (await readIntegrations({ ...env, jiraOn: true })).jira;
  assert.equal(on?.state, 'error');
  assert.equal(asked.jira, 1);
  assert.ok(on?.fix !== undefined);
});

test('readIntegrations: transcription and the second agent', async t => {
  const { dir, env, bins } = await rig(t);
  const view = await readIntegrations(env);
  assert.equal(view.transcribe.state, 'none');
  assert.equal(view.secondAgent, null);
  bins.codex = '/opt/codex';
  assert.deepEqual(await readIntegrations(env).then(v => [v.secondAgent?.agent, v.secondAgent?.state]), ['codex', 'none']);
  const set = { ...env, agents: { main: 'claude' as const, bins: { claude: '/bin/sh', codex: '/bin/sh' } } };
  assert.equal((await readIntegrations(set)).secondAgent?.state, 'on');
  const broken = { ...env, agents: { main: 'claude' as const, bins: { claude: '/bin/sh', codex: path.join(dir, 'nowhere') } } };
  assert.equal((await readIntegrations(broken)).secondAgent?.state, 'error');
  const half = { ...env, transcribe: { ...env.transcribe, whisperBin: '/bin/sh' } };
  assert.equal((await readIntegrations(half)).transcribe.state, 'error');
});

test('readIntegrations: only installed terminals and editors are offered', async t => {
  const { env, bins } = await rig(t);
  bins.code = '/usr/local/bin/code';
  const view = await readIntegrations(env);
  assert.deepEqual(view.terminal, { value: 'terminal', installed: ['terminal'] });
  assert.deepEqual(view.editor, { value: null, installed: ['vscode'] });
});

test('Windows: предлагаются только терминалы Windows, окно знает платформу', async t => {
  const { dir, env } = await rig(t);
  for (const name of ['Warp.app', 'wt.exe', 'powershell.exe']) await writeFile(path.join(dir, name), '');
  const win: IntegrationsEnv = {
    ...env,
    platform: 'win',
    terminal: 'powershell',
    terminalApps: { ...env.terminalApps, 'windows-terminal': path.join(dir, 'wt.exe'), powershell: path.join(dir, 'powershell.exe') },
  };
  const view = await readIntegrations(win);
  assert.equal(view.platform, 'win');
  assert.deepEqual(view.terminal, { value: 'powershell', installed: ['windows-terminal', 'powershell'] });
  assert.equal((await readIntegrations({ ...win, platform: 'mac' })).platform, 'mac');
  assert.deepEqual((await readIntegrations({ ...win, platform: 'mac' })).terminal.installed, ['warp', 'terminal']);
  await assert.rejects(applyIntegrationSetting(win, 'terminal', 'warp'), /Неизвестный терминал: warp \(windows-terminal, powershell\)/);
  await applyIntegrationSetting(win, 'terminal', 'windows-terminal');
  assert.match(await envText(win), /^WORKLOG_TERMINAL=windows-terminal$/m);
});

test('applyIntegrationSetting: terminal and editor', async t => {
  const { env, bins } = await rig(t);
  await assert.rejects(applyIntegrationSetting(env, 'terminal', 'iterm'), /Не установлен/);
  assert.equal(await envText(env), '');
  await applyIntegrationSetting(env, 'terminal', 'terminal');
  assert.match(await envText(env), /^WORKLOG_TERMINAL=terminal$/m);
  await assert.rejects(applyIntegrationSetting(env, 'editor', 'vscode'), /Не найдена команда code/);
  bins.code = '/usr/local/bin/code';
  await applyIntegrationSetting(env, 'editor', 'vscode');
  assert.match(await envText(env), /^WORKLOG_EDITOR=vscode$/m);
  assert.match(await envText(env), /^WORKLOG_EDITOR_BIN=\/usr\/local\/bin\/code$/m);
  await applyIntegrationSetting(env, 'editor', 'none');
  assert.match(await envText(env), /^WORKLOG_EDITOR=none$/m);
  assert.doesNotMatch(await envText(env), /WORKLOG_EDITOR_BIN/);
});

test('applyIntegrationSetting: Jira turns on only with every step passed', async t => {
  const { env, keychain } = await rig(t);
  keychain['test-token'] = 'token';
  await assert.rejects(applyIntegrationSetting(env, 'jira', 'on'), /Сначала: сертификат, пароль сертификата$/);
  assert.equal(await envText(env), '');
  const noCert = { ...env, profile: NO_CERT };
  await applyIntegrationSetting(noCert, 'jira', 'on');
  assert.match(await envText(env), /^WORKLOG_JIRA=on$/m);
  await applyIntegrationSetting(noCert, 'jira', 'off');
  assert.match(await envText(env), /^WORKLOG_JIRA=off$/m);
  await assert.rejects(applyIntegrationSetting({ ...env, profile: null }, 'jira', 'on'), /В профиле нет Jira/);
});

test('applyIntegrationSetting: the second agent is only switched off here', async t => {
  const { env } = await rig(t);
  await writeFile(env.envFile, 'WORKLOG_CLAUDE_BIN=/bin/sh\nWORKLOG_CODEX_BIN=/opt/codex\n');
  await assert.rejects(applyIntegrationSetting(env, 'second-agent', 'on'), /Подключает агент: «подключи второго агента в worklog»/);
  await applyIntegrationSetting(env, 'second-agent', 'off');
  assert.equal(await envText(env), 'WORKLOG_CLAUDE_BIN=/bin/sh\n');
});

test('JetBrains is found by webstorm or by idea', async t => {
  const { env, bins } = await rig(t);
  bins.idea = '/usr/local/bin/idea';
  assert.deepEqual((await readIntegrations(env)).editor.installed, ['jetbrains']);
  await applyIntegrationSetting(env, 'editor', 'jetbrains');
  assert.match(await envText(env), /^WORKLOG_EDITOR_BIN=\/usr\/local\/bin\/idea$/m);
  bins.webstorm = '/usr/local/bin/webstorm';
  await applyIntegrationSetting(env, 'editor', 'jetbrains');
  assert.match(await envText(env), /^WORKLOG_EDITOR_BIN=\/usr\/local\/bin\/webstorm$/m);
});

test('binFinder with a search path looks only in its folders and only for programs', async t => {
  const { dir } = await rig(t);
  const { binFinder } = await import('./integrations.ts');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(path.join(dir, 'a'));
  await mkdir(path.join(dir, 'b'));
  await writeFile(path.join(dir, 'b', 'code'), '#!/bin/sh\n');
  await chmod(path.join(dir, 'b', 'code'), 0o755);
  await writeFile(path.join(dir, 'a', 'cursor'), 'not a program');
  const find = binFinder(`${path.join(dir, 'a')}:${path.join(dir, 'b')}`, 'mac');
  assert.equal(await find('code'), path.join(await realpathOf(dir), 'b', 'code'));
  assert.equal(await find('cursor'), null);
  assert.equal(await find('codex'), null);
});

async function realpathOf(dir: string): Promise<string> {
  const { realpath } = await import('node:fs/promises');
  return realpath(dir);
}

test('readIntegrations: Толк подключён, когда есть и адрес пространства, и ключ', async t => {
  const { env, keychain } = await rig(t);
  assert.deepEqual((await readIntegrations(env)).talk, { state: 'none', detail: 'нет адреса пространства и ключа', url: null });
  keychain['worklog-talk-token'] = 'talkusr.secret';
  assert.equal((await readIntegrations(env)).talk.detail, 'нет адреса пространства');
  const on = (await readIntegrations({ ...env, talkOrigin: 'https://talk.example.com' })).talk;
  assert.deepEqual(on, { state: 'on', detail: 'ключ в связке ключей', url: 'https://talk.example.com' });
  delete keychain['worklog-talk-token'];
  assert.equal((await readIntegrations({ ...env, talkOrigin: 'https://talk.example.com' })).talk.detail, 'нет ключа');
});

test('readIntegrations: Rocket.Chat подключён, когда есть адрес, user id и токен', async t => {
  const { env, keychain } = await rig(t);
  assert.deepEqual((await readIntegrations(env)).chat, { state: 'none', detail: 'нет адреса, нет user id, нет токена', url: null, userId: null });
  keychain['worklog-chat-token'] = 'chat-secret-token';
  assert.equal((await readIntegrations(env)).chat.detail, 'нет адреса, нет user id');
  const noToken = { ...env, chatOrigin: 'https://chat.example.com', chatUser: 'abc123' };
  delete keychain['worklog-chat-token'];
  assert.equal((await readIntegrations(noToken)).chat.detail, 'нет токена');
  keychain['worklog-chat-token'] = 'chat-secret-token';
  const on = (await readIntegrations(noToken)).chat;
  assert.deepEqual(on, { state: 'on', detail: 'токен в связке ключей', url: 'https://chat.example.com', userId: 'abc123' });
  assert.doesNotMatch(JSON.stringify(on), /chat-secret-token/);
  assert.equal((await readIntegrations({ ...noToken, chatUser: null })).chat.detail, 'нет user id');
});

test('saveChat: адрес и user id в настройки, токен в связку ключей', async t => {
  const { env, keychain } = await rig(t);
  const written: Array<[string, string]> = [];
  const write: SecretWrite = async (service, secret) => {
    written.push([service, secret]);
  };
  await saveChat(env, 'https://chat.example.com/direct/x', 'abc123', 'chat-secret-token', write);
  assert.deepEqual(written, [['worklog-chat-token', 'chat-secret-token']]);
  const text = await envText(env);
  assert.match(text, /^WORKLOG_CHAT_URL=https:\/\/chat\.example\.com$/m);
  assert.match(text, /^WORKLOG_CHAT_USER=abc123$/m);
  assert.doesNotMatch(text, /chat-secret-token/);
  keychain['worklog-chat-token'] = 'chat-secret-token';
  written.length = 0;
  await saveChat(env, 'https://chat.example.com', 'def456', '', write);
  assert.deepEqual(written, []);
  assert.match(await envText(env), /^WORKLOG_CHAT_USER=def456$/m);
});

test('Windows: тексты о токенах называют Диспетчер учётных данных', async t => {
  const { env, keychain } = await rig(t);
  env.probes.secretsPlatform = 'win';
  keychain['worklog-chat-token'] = 'chat-secret-token';
  const view = await readIntegrations({ ...env, chatOrigin: 'https://chat.example.com', chatUser: 'abc123' });
  assert.equal(view.chat.detail, 'токен в Диспетчере учётных данных Windows');
  const refused: SecretWrite = async () => {
    throw new Error('нет доступа');
  };
  await assert.rejects(saveChat(env, 'https://chat.example.com', 'abc123', 'chat-secret-token', refused), { message: 'Диспетчер учётных данных Windows не принял значение (worklog-chat-token)' });
});

test('Windows: программа секретов упала — строки с причиной, страница отвечает', async t => {
  const { dir, env } = await rig(t);
  const helper = path.join(dir, 'worklog-secrets');
  await writeFile(helper, '#!/bin/sh\necho "хранилище заблокировано" >&2\nexit 2\n');
  await chmod(helper, 0o755);
  const store = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: helper });
  env.probes.secretsPlatform = 'win';
  env.probes.readPassword = service => store.read(service);
  const view = await readIntegrations({ ...env, talkOrigin: 'https://talk.example.com', chatOrigin: 'https://chat.example.com', chatUser: 'abc123' });
  const reason = /^Программа секретов Worklog не справилась \([^)]+\): хранилище заблокировано$/;
  for (const line of [view.talk, view.chat, ...view.jenkins, view.jira ?? { state: 'none', detail: '' }]) {
    assert.equal(line.state, 'error');
    assert.match(line.detail, reason);
  }
  assert.ok(view.jenkins.length > 0);
});

test('saveChat: ошибки не называют токен', async t => {
  const { env } = await rig(t);
  const write: SecretWrite = async () => {
    throw new Error('security: could not add chat-secret-token');
  };
  await assert.rejects(saveChat(env, 'http://chat.example.com', 'abc123', 'chat-secret-token', write), /Адрес чата — https-ссылка, например https:\/\/chat\.example\.com/);
  await assert.rejects(saveChat(env, 'https://chat.example.com', 'ab c', 'chat-secret-token', write), /User id — из Учетная запись → Токены для личного доступа/);
  await assert.rejects(saveChat(env, 'https://chat.example.com', '', 'chat-secret-token', write), /User id/);
  await assert.rejects(saveChat(env, 'https://chat.example.com', 'abc123', '', write), /Нужен персональный токен: аватар → Учетная запись → Токены для личного доступа/);
  await assert.rejects(saveChat(env, 'https://chat.example.com', 'abc123', 'line\nbreak', write), /Токен не сохранён/);
  await assert.rejects(
    saveChat(env, 'https://chat.example.com', 'abc123', 'chat-secret-token', write),
    (error: unknown) => error instanceof Error && !error.message.includes('chat-secret-token') && /worklog-chat-token/.test(error.message),
  );
  assert.equal(await envText(env), '');
});

test('readIntegrations: Jenkins — строка на хост сборок, токен проверяется входом', async t => {
  const { env, keychain } = await rig(t);
  const none = (await readIntegrations(env)).jenkins;
  assert.deepEqual(none, [{ host: 'ci.example.com', user: null, tokenPageUrl: 'https://ci.example.com/me/security/', state: 'none', detail: 'нет токена' }]);
  keychain['worklog-jenkins-ci.example.com'] = 'dev:abc';
  const jenkins = { states: async () => [], start: async () => [], whoAmI: async () => 'dev' };
  assert.deepEqual((await readIntegrations({ ...env, jenkins })).jenkins[0], { host: 'ci.example.com', user: 'dev', tokenPageUrl: 'https://ci.example.com/me/security/', state: 'on', detail: 'вход как dev' });
  const refused = { ...jenkins, whoAmI: async () => Promise.reject(new Error('ci.example.com не принял токен')) };
  assert.equal((await readIntegrations({ ...env, jenkins: refused })).jenkins[0].state, 'error');
  assert.deepEqual((await readIntegrations((await rig(t, null)).env)).jenkins, []);
});

test('readIntegrations: ветки — свои значения и шаблон исходного профиля, null без branch в профиле', async t => {
  const { env } = await rig(t);
  assert.deepEqual((await readIntegrations({ ...env, branch: { template: '{keys}' } })).branch, {
    template: '{keys}',
    separator: null,
    profile: { prefix: TEST_PROFILE.branch?.prefix ?? '', separator: TEST_PROFILE.branch?.separator ?? '' },
  });
  const { branch: _branch, ...withoutBranch } = TEST_PROFILE;
  assert.equal((await readIntegrations({ ...env, profile: withoutBranch })).branch, null);
});

test('readIntegrations: модели установленных агентов — выбранное в Worklog и своё у агента', async t => {
  const { env, dir } = await rig(t);
  await mkdir(path.join(dir, '.claude'));
  await writeFile(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ model: 'sonnet' }));
  assert.deepEqual((await readIntegrations({ ...env, models: { claude: { effort: 'high' } } })).models, [{ agent: 'claude', chosen: { effort: 'high' }, own: { model: 'sonnet' } }]);
});

test('applyIntegrationSetting: модель и effort агента пишутся, неизвестное — отказ, пустое — как в агенте', async t => {
  const { env } = await rig(t);
  await applyIntegrationSetting(env, 'claude-model', 'opus');
  await applyIntegrationSetting(env, 'codex-effort', 'minimal');
  assert.match(await envText(env), /^WORKLOG_CLAUDE_MODEL=opus$/m);
  assert.match(await envText(env), /^WORKLOG_CODEX_EFFORT=minimal$/m);
  await assert.rejects(applyIntegrationSetting(env, 'claude-effort', 'minimal'), /low, medium, high, xhigh, max/);
  await applyIntegrationSetting(env, 'claude-model', '');
  assert.doesNotMatch(await envText(env), /^WORKLOG_CLAUDE_MODEL=.+$/m);
});

test('applyIntegrationSetting: шаблон ветки пишется, некорректный — отказ, пустой — очищает', async t => {
  const { env } = await rig(t);
  await applyIntegrationSetting(env, 'branch-template', '{keys}');
  await applyIntegrationSetting(env, 'branch-separator', '-');
  assert.match(await envText(env), /^WORKLOG_BRANCH_TEMPLATE=\{keys\}$/m);
  assert.match(await envText(env), /^WORKLOG_BRANCH_SEPARATOR=-$/m);
  await assert.rejects(applyIntegrationSetting(env, 'branch-template', 'x'), /кончается на \{keys\}/);
  await applyIntegrationSetting(env, 'branch-template', '');
  assert.doesNotMatch(await envText(env), /^WORKLOG_BRANCH_TEMPLATE=.+$/m);
});

test('readIntegrations: профиль не загружен, загружен, не читается', async t => {
  const { env } = await rig(t);
  assert.deepEqual((await readIntegrations(env)).profile, { state: 'none', detail: 'не загружен' });
  await writeFile(env.profilePath, JSON.stringify(TEST_PROFILE));
  assert.deepEqual((await readIntegrations(env)).profile, { state: 'on', detail: 'Jira, проектов: 2' });
  await writeFile(env.profilePath, '{');
  const broken = (await readIntegrations(env)).profile;
  assert.equal(broken.state, 'error');
  assert.match(broken.detail, /не JSON/);
});
