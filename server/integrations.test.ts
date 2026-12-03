import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Profile } from '../shared/model.ts';
import { TEST_PROFILE } from '../shared/test-profile.ts';
import type { IntegrationsEnv } from './integrations.ts';
import { applyIntegrationSetting, readIntegrations } from './integrations.ts';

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
    jiraOn: false,
    jiraFiles: { p12Path: path.join(dir, 'jira.p12'), caPath: path.join(dir, 'jira-ca.crt'), keychainService: 'test-p12', tokenService: 'test-token' },
    transcribe: { whisperBin: undefined, model: undefined, lang: 'auto', ffmpegBin: 'ffmpeg', tmpDir: dir },
    agents: { main: 'claude', bins: { claude: '/bin/sh' } },
    terminal: 'terminal',
    editor: null,
    talkOrigin: null,
    talkService: 'worklog-talk-token',
    terminalApps: { warp: path.join(dir, 'Warp.app'), iterm: path.join(dir, 'iTerm.app'), terminal: path.join(dir, 'Terminal.app') },
    probes: {
      run: async () => ({ code: 0, stdout: '', stderr: '' }),
      readPassword: async service => (Object.hasOwn(keychain, service) ? keychain[service] : null),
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
  const find = binFinder(`${path.join(dir, 'a')}:${path.join(dir, 'b')}`);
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
