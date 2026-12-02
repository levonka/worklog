import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TEST_PROFILE } from '../shared/test-profile.ts';
import { createApp } from './app.ts';
import { HttpError, matchRoute } from './http.ts';
import type { IntegrationRoutesOptions } from './integration-routes.ts';
import { createIntegrationRoutes } from './integration-routes.ts';

const IDLE_MS = 60_000;
const SECRET = 's3cr3t-value';

interface Rig {
  base: string;
  options: IntegrationRoutesOptions;
  restarts: { count: number };
  written: Array<{ service: string; secret: string }>;
}

async function rig(t: TestContext, { jiraOn = false, failWrite = false } = {}): Promise<Rig> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-integration-routes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'Terminal.app'), '');
  const restarts = { count: 0 };
  const written: Array<{ service: string; secret: string }> = [];
  const options: IntegrationRoutesOptions = {
    env: {
      profile: TEST_PROFILE,
      envFile: path.join(dir, 'env'),
      jiraOn,
      jiraFiles: { p12Path: path.join(dir, 'config', 'jira.p12'), caPath: path.join(dir, 'jira-ca.crt'), keychainService: 'test-p12', tokenService: 'test-token' },
      transcribe: { whisperBin: undefined, model: undefined, lang: 'auto', ffmpegBin: 'ffmpeg', tmpDir: dir },
      agents: { main: 'claude', bins: { claude: '/bin/sh' } },
      terminal: 'terminal',
      editor: null,
      terminalApps: { warp: path.join(dir, 'Warp.app'), iterm: path.join(dir, 'iTerm.app'), terminal: path.join(dir, 'Terminal.app') },
      probes: {
        run: async () => ({ code: 0, stdout: '', stderr: '' }),
        readPassword: async () => null,
        jiraRequest: async () => ({ status: 401, body: '' }),
        health: async () => 'free',
        findBin: async () => null,
      },
    },
    writeSecret: async (service, secret) => {
      if (failWrite) throw new Error(`security: could not add ${secret}`);
      written.push({ service, secret });
    },
    restart: () => {
      restarts.count++;
    },
  };
  const app = await createApp({ dataDir: path.join(dir, 'data'), port: 0, staticDir: path.join(dir, 'missing'), idleMs: IDLE_MS, profile: TEST_PROFILE, integrations: options });
  t.after(() => app.close());
  return { base: app.url, options, restarts, written };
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
  assert.match(await readFile(options.env.envFile, 'utf8'), /^WORKLOG_EDITOR=none$/m);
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

test('with Jira on, a new secret or certificate restarts the server', async t => {
  const { base, options, restarts } = await rig(t, { jiraOn: true });
  assert.equal((await put(base, '/api/integrations/jira/secret', { kind: 'token', value: SECRET })).status, 200);
  assert.equal(restarts.count, 1);
  assert.equal((await put(base, '/api/integrations/jira/cert', { p12: Buffer.from('cert').toString('base64') })).status, 200);
  assert.equal(await readFile(options.env.jiraFiles.p12Path, 'utf8'), 'cert');
  assert.equal(restarts.count, 2);
  assert.equal((await put(base, '/api/integrations/jira/cert', { p12: 'not base64!' })).status, 400);
});

test('while the daily is being built a setting is refused without a write or a restart', async t => {
  const { options, restarts } = await rig(t);
  const routes = createIntegrationRoutes(options, async () => 'Идёт сборка дейлика из сессий — поменяйте после неё');
  const match = matchRoute(routes, 'PUT', '/api/integrations/editor');
  assert.ok(match !== null);
  await assert.rejects(match.route.handler({ params: match.params, query: new URLSearchParams(), readBody: async () => ({ value: 'none' }) }), (error: unknown) => {
    assert.ok(error instanceof HttpError);
    assert.equal(error.status, 409);
    assert.match(error.message, /сборка дейлика/);
    return true;
  });
  assert.equal(restarts.count, 0);
  await assert.rejects(readFile(options.env.envFile, 'utf8'), /ENOENT/);
});
