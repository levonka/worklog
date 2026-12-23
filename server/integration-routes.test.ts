import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TEST_PROFILE } from '../shared/test-profile.ts';
import { createApp } from './app.ts';
import { HttpError, matchRoute } from './http.ts';
import type { IntegrationRoutesOptions } from './integration-routes.ts';
import { createIntegrationRoutes } from './integration-routes.ts';
import { secretStore } from './secrets.ts';

const IDLE_MS = 60_000;
const SECRET = 's3cr3t-value';
const NO_LINKS = async () => ({ added: 0, present: 0 });

interface Rig {
  base: string;
  options: IntegrationRoutesOptions;
  restarts: { count: number; jiraAskedBefore: number[] };
  live: { jiraOn: boolean; jiraAsked: number };
  written: Array<{ service: string; secret: string }>;
}

async function rig(t: TestContext, { jiraOn = false, failWrite = false } = {}): Promise<Rig> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-integration-routes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'Terminal.app'), '');
  const live = { jiraOn, jiraAsked: 0 };
  const restarts: Rig['restarts'] = { count: 0, jiraAskedBefore: [] };
  const written: Array<{ service: string; secret: string }> = [];
  const options: IntegrationRoutesOptions = {
    env: () => ({
      profile: TEST_PROFILE,
      envFile: path.join(dir, 'env'),
      profilePath: path.join(dir, 'profile.json'),
      jiraOn: live.jiraOn,
      jiraFiles: { p12Path: path.join(dir, 'config', 'jira.p12'), caPath: path.join(dir, 'jira-ca.crt'), keychainService: 'test-p12', tokenService: 'test-token' },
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
        readPassword: async () => {
          live.jiraAsked++;
          return null;
        },
        secretsPlatform: 'mac',
        jiraRequest: async () => {
          live.jiraAsked++;
          return { status: 401, body: '' };
        },
        health: async () => 'free',
        findBin: async () => null,
      },
    }),
    writeSecret: async (service, secret) => {
      if (failWrite) throw new Error(`security: could not add ${secret}`);
      written.push({ service, secret });
    },
    restart: () => {
      restarts.count++;
      restarts.jiraAskedBefore.push(live.jiraAsked);
    },
  };
  const app = await createApp({ dataDir: path.join(dir, 'data'), port: 0, staticDir: path.join(dir, 'missing'), idleMs: IDLE_MS, profile: TEST_PROFILE, integrations: options });
  t.after(() => app.close());
  return { base: app.url, options, restarts, written, live };
}

async function errorOf(answer: Response): Promise<unknown> {
  const body: unknown = await answer.json();
  return typeof body === 'object' && body !== null && 'error' in body ? body.error : null;
}

function put(base: string, route: string, body: unknown): Promise<Response> {
  return fetch(base + route, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

test('a setting from the window is written and the server restarts once', async t => {
  const { base, options, restarts } = await rig(t);
  const answer = await put(base, '/api/integrations/editor', { value: 'none' });
  assert.equal(answer.status, 202);
  assert.deepEqual(await answer.json(), { restarting: true });
  assert.equal(restarts.count, 1);
  assert.match(await readFile(options.env().envFile, 'utf8'), /^WORKLOG_EDITOR=none$/m);
  assert.equal((await put(base, '/api/integrations/editor', { value: 'vim' })).status, 400);
  assert.equal((await put(base, '/api/integrations/nope', { value: 'x' })).status, 400);
  assert.equal(restarts.count, 1);
});

test('GET /api/integrations answers the view', async t => {
  const { base } = await rig(t);
  const view = await (await fetch(`${base}/api/integrations`)).json();
  assert.equal(view.jira.state, 'none');
  assert.deepEqual(view.terminal, { value: 'terminal', installed: ['terminal'] });
});

test('a secret reaches the keychain writer and never the answer', async t => {
  const { base, written, restarts } = await rig(t);
  const answer = await put(base, '/api/integrations/jira/secret', { kind: 'token', value: SECRET });
  assert.equal(answer.status, 200);
  assert.doesNotMatch(await answer.text(), new RegExp(SECRET));
  assert.deepEqual(written, [{ service: 'test-token', secret: SECRET }]);
  assert.equal(restarts.count, 0);
  const multiline = await put(base, '/api/integrations/jira/secret', { kind: 'cert-password', value: `${SECRET}\nmore` });
  assert.equal(multiline.status, 400);
  assert.doesNotMatch(await multiline.text(), new RegExp(SECRET));
  assert.equal((await put(base, '/api/integrations/jira/secret', { kind: 'other', value: SECRET })).status, 400);
});

test('a failing keychain answers 500 without the secret', async t => {
  const { base } = await rig(t, { failWrite: true });
  const answer = await put(base, '/api/integrations/jira/secret', { kind: 'cert-password', value: SECRET });
  assert.equal(answer.status, 500);
  assert.doesNotMatch(await answer.text(), new RegExp(SECRET));
});

test('Windows без программы секретов: окно получает «Не найдена программа…», страница отвечает', async t => {
  const { base, options } = await rig(t);
  const store = secretStore('win', { securityBin: '/nonexistent/security', secretsBin: '' });
  const env = options.env;
  options.env = () => {
    const current = env();
    return { ...current, probes: { ...current.probes, secretsPlatform: 'win', readPassword: service => store.read(service) } };
  };
  options.writeSecret = (service, secret) => store.write(service, secret);
  const missing = 'Не найдена программа секретов Worklog (WORKLOG_SECRETS_BIN)';
  const jira = await put(base, '/api/integrations/jira/secret', { kind: 'token', value: SECRET });
  assert.equal(jira.status, 500);
  assert.equal(await errorOf(jira), missing);
  const chat = await put(base, '/api/integrations/chat', { url: 'https://chat.example.com', userId: 'abc123', token: SECRET });
  assert.equal(chat.status, 500);
  assert.equal(await errorOf(chat), missing);
  const view = await fetch(`${base}/api/integrations`);
  assert.equal(view.status, 200);
  assert.deepEqual((await view.json()).talk, { state: 'error', detail: missing, url: null });
});

test('with Jira on, a new secret or certificate restarts the server', async t => {
  const { base, options, restarts } = await rig(t, { jiraOn: true });
  assert.equal((await put(base, '/api/integrations/jira/secret', { kind: 'token', value: SECRET })).status, 200);
  assert.equal(restarts.count, 1);
  assert.equal((await put(base, '/api/integrations/jira/cert', { p12: Buffer.from('cert').toString('base64') })).status, 200);
  assert.equal(await readFile(options.env().jiraFiles.p12Path, 'utf8'), 'cert');
  assert.equal(restarts.count, 2);
  assert.equal((await put(base, '/api/integrations/jira/cert', { p12: 'not base64!' })).status, 400);
});

test('while Worklog updates a setting is refused without a write or a restart', async t => {
  const { options, restarts } = await rig(t);
  const routes = createIntegrationRoutes(options, async () => 'Идёт обновление Worklog', NO_LINKS);
  const match = matchRoute(routes, 'PUT', '/api/integrations/editor');
  assert.ok(match !== null);
  await assert.rejects(match.route.handler({ params: match.params, query: new URLSearchParams(), readBody: async () => ({ value: 'none' }) }), (error: unknown) => {
    assert.ok(error instanceof HttpError);
    assert.equal(error.status, 409);
    assert.match(error.message, /Идёт обновление/);
    return true;
  });
  assert.equal(restarts.count, 0);
  await assert.rejects(readFile(options.env().envFile, 'utf8'), /ENOENT/);
});

test('with Jira on, the answer is ready before the restart: the old server must not die mid-answer', async t => {
  const { base, restarts } = await rig(t, { jiraOn: true });
  assert.equal((await put(base, '/api/integrations/jira/secret', { kind: 'token', value: SECRET })).status, 200);
  assert.equal(restarts.jiraAskedBefore.length, 1);
  assert.ok(restarts.jiraAskedBefore[0] > 0, 'the view is read before the restart');
});

test('with Jira on and an update running, a secret is refused before it is written', async t => {
  const { options, written, restarts } = await rig(t, { jiraOn: true });
  const routes = createIntegrationRoutes(options, async () => 'Идёт обновление Worklog', NO_LINKS);
  for (const [route, body] of [['/api/integrations/jira/secret', { kind: 'token', value: SECRET }], ['/api/integrations/jira/cert', { p12: 'Y2VydA==' }]] as const) {
    const match = matchRoute(routes, 'PUT', route);
    assert.ok(match !== null);
    await assert.rejects(match.route.handler({ params: match.params, query: new URLSearchParams(), readBody: async () => body }), /Идёт обновление/);
  }
  assert.deepEqual(written, []);
  assert.equal(restarts.count, 0);
  await assert.rejects(readFile(options.env().jiraFiles.p12Path), /ENOENT/);
});

test('GET /api/integrations reads the settings anew each time', async t => {
  const { base, live } = await rig(t);
  live.jiraOn = true;
  const view = await (await fetch(`${base}/api/integrations`)).json();
  assert.equal(view.jira.state, 'error');
});

test('POST /api/integrations/restart restarts unless busy', async t => {
  const { base, options, restarts } = await rig(t);
  const answer = await fetch(`${base}/api/integrations/restart`, { method: 'POST' });
  assert.equal(answer.status, 202);
  assert.equal(restarts.count, 1);
  const match = matchRoute(createIntegrationRoutes(options, async () => 'Идёт обновление Worklog', NO_LINKS), 'POST', '/api/integrations/restart');
  assert.ok(match !== null);
  await assert.rejects(match.route.handler({ params: [], query: new URLSearchParams(), readBody: async () => undefined }), /Идёт обновление/);
  assert.equal(restarts.count, 1);
});

test('Толк: адрес пространства в настройки, ключ в связку ключей и не в ответ', async t => {
  const { base, options, written, restarts } = await rig(t);
  const answer = await put(base, '/api/integrations/talk', { url: 'https://talk.example.com/recordings', key: SECRET });
  assert.equal(answer.status, 200);
  assert.doesNotMatch(await answer.text(), new RegExp(SECRET));
  assert.deepEqual(written, [{ service: 'worklog-talk-token', secret: SECRET }]);
  assert.match(await readFile(options.env().envFile, 'utf8'), /^WORKLOG_TALK_URL=https:\/\/talk\.example\.com$/m);
  assert.equal(restarts.count, 0);
  assert.equal((await put(base, '/api/integrations/talk', { url: 'http://talk.example.com', key: SECRET })).status, 400);
  const noKey = await put(base, '/api/integrations/talk', { url: 'https://talk.example.com' });
  assert.equal(noKey.status, 400);
  assert.match((await noKey.json()).error, /ключ/);
});

test('Rocket.Chat: адрес и user id в настройки, токен в связку ключей и не в ответ', async t => {
  const { base, options, written, restarts } = await rig(t);
  const answer = await put(base, '/api/integrations/chat', { url: 'https://chat.example.com/direct/x', userId: 'abc123', token: SECRET });
  assert.equal(answer.status, 200);
  assert.doesNotMatch(await answer.text(), new RegExp(SECRET));
  assert.deepEqual(written, [{ service: 'worklog-chat-token', secret: SECRET }]);
  const envText = await readFile(options.env().envFile, 'utf8');
  assert.match(envText, /^WORKLOG_CHAT_URL=https:\/\/chat\.example\.com$/m);
  assert.match(envText, /^WORKLOG_CHAT_USER=abc123$/m);
  assert.equal(restarts.count, 0);
  const bad = await put(base, '/api/integrations/chat', { url: 'http://chat.example.com', userId: 'abc123', token: SECRET });
  assert.equal(bad.status, 400);
  assert.doesNotMatch(await bad.text(), new RegExp(SECRET));
  const noToken = await put(base, '/api/integrations/chat', { url: 'https://chat.example.com', userId: 'abc123' });
  assert.equal(noToken.status, 400);
  assert.match((await noToken.json()).error, /токен/);
});

test('Rocket.Chat: отказ связки ключей не называет токен', async t => {
  const { base } = await rig(t, { failWrite: true });
  const answer = await put(base, '/api/integrations/chat', { url: 'https://chat.example.com', userId: 'abc123', token: SECRET });
  assert.equal(answer.status, 500);
  assert.doesNotMatch(await answer.text(), new RegExp(SECRET));
});

test('Jenkins: логин и токен в связку ключей под именем хоста, токен не в ответ', async t => {
  const { base, written, restarts } = await rig(t);
  const answer = await put(base, '/api/integrations/jenkins', { host: 'ci.example.com', user: ' dev ', token: ` ${SECRET} ` });
  assert.equal(answer.status, 200);
  const text = await answer.text();
  assert.doesNotMatch(text, new RegExp(SECRET));
  assert.deepEqual(JSON.parse(text)[0].host, 'ci.example.com');
  assert.deepEqual(written, [{ service: 'worklog-jenkins-ci.example.com', secret: `dev:${SECRET}` }]);
  assert.equal(restarts.count, 0);
});

test('Jenkins: чужой хост, пустой логин и отказ связки ключей', async t => {
  const { base, written } = await rig(t);
  assert.equal((await put(base, '/api/integrations/jenkins', { host: 'evil.example.com', user: 'dev', token: SECRET })).status, 400);
  assert.equal((await put(base, '/api/integrations/jenkins', { host: 'ci.example.com', user: 'a:b', token: SECRET })).status, 400);
  assert.equal((await put(base, '/api/integrations/jenkins', { host: 'ci.example.com', user: 'dev', token: '' })).status, 400);
  assert.deepEqual(written, []);
  const failing = await rig(t, { failWrite: true });
  const answer = await put(failing.base, '/api/integrations/jenkins', { host: 'ci.example.com', user: 'dev', token: SECRET });
  assert.equal(answer.status, 500);
  assert.doesNotMatch(await answer.text(), new RegExp(SECRET));
});

test('шаблон ветки из окна пишется в env и перезапускает сервер, некорректный — 400', async t => {
  const { base, options, restarts } = await rig(t);
  assert.equal((await put(base, '/api/integrations/branch-template', { value: '{keys}' })).status, 202);
  assert.equal(restarts.count, 1);
  assert.match(await readFile(options.env().envFile, 'utf8'), /^WORKLOG_BRANCH_TEMPLATE=\{keys\}$/m);
  assert.equal((await put(base, '/api/integrations/branch-template', { value: 'x' })).status, 400);
  assert.equal(restarts.count, 1);
});

test('профиль из окна сохраняется, его ссылки попадают в сайдбар, сервер перезапускается один раз', async t => {
  const { base, options, restarts } = await rig(t);
  const text = JSON.stringify({ ...TEST_PROFILE, links: [...(TEST_PROFILE.links ?? []), { title: 'Доки', links: [{ title: 'Вики', url: 'https://wiki.example.com' }] }] });
  const answer = await put(base, '/api/profile', { text });
  assert.equal(answer.status, 202);
  assert.deepEqual(await answer.json(), { added: 1, present: 0, skipped: ['Мои MR'] });
  assert.equal(restarts.count, 1);
  assert.equal(await readFile(options.env().profilePath, 'utf8'), text);
  assert.match(await (await fetch(`${base}/api/state`)).text(), /https:\/\/wiki\.example\.com/);
});

test('негодный профиль: 400 с причиной, без записи и перезапуска', async t => {
  const { base, options, restarts } = await rig(t);
  const answer = await put(base, '/api/profile', { text: '{"version":1,"projects":[],"segments":5}' });
  assert.equal(answer.status, 400);
  assert.match(String(await errorOf(answer)), /^Профиль из файла: segments/);
  assert.equal((await put(base, '/api/profile', {})).status, 400);
  assert.equal(restarts.count, 0);
  await assert.rejects(readFile(options.env().profilePath), /ENOENT/);
});

test('пока идёт обновление Worklog, профиль не принимается', async t => {
  const { options, restarts } = await rig(t);
  const match = matchRoute(createIntegrationRoutes(options, async () => 'Идёт обновление Worklog', NO_LINKS), 'PUT', '/api/profile');
  assert.ok(match !== null);
  await assert.rejects(match.route.handler({ params: [], query: new URLSearchParams(), readBody: async () => ({ text: JSON.stringify(TEST_PROFILE) }) }), /Идёт обновление/);
  assert.equal(restarts.count, 0);
  await assert.rejects(readFile(options.env().profilePath), /ENOENT/);
});

test('профиль не записался: окно получает причину и совет повторить, перезапуска нет', async t => {
  const { base, options, restarts } = await rig(t);
  await mkdir(path.join(options.env().profilePath, 'занято'), { recursive: true });
  const answer = await put(base, '/api/profile', { text: JSON.stringify(TEST_PROFILE) });
  assert.equal(answer.status, 500);
  assert.match(String(await errorOf(answer)), /^Профиль не сохранён: .+\. Попробуйте ещё раз$/);
  assert.equal(restarts.count, 0);
});
