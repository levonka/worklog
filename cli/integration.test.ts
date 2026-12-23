import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TEST_PROFILE } from '../shared/test-profile.ts';

const BIN = path.resolve(import.meta.dirname, '..', 'bin', 'worklog');

async function rig(t: TestContext): Promise<{ envFile: string; env: Record<string, string> }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-integration-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const envFile = path.join(dir, 'env');
  const profile = path.join(dir, 'profile.json');
  await writeFile(profile, JSON.stringify(TEST_PROFILE));
  return {
    envFile,
    env: {
      WORKLOG_ENV_FILE: envFile,
      WORKLOG_PROFILE: profile,
      WORKLOG_PORT: '1',
      WORKLOG_JIRA_P12: path.join(dir, 'missing.p12'),
      WORKLOG_JIRA_KEYCHAIN: 'worklog-test-missing-p12',
      WORKLOG_JIRA_TOKEN_KEYCHAIN: 'worklog-test-missing-token',
      WORKLOG_TALK_KEYCHAIN: 'worklog-test-missing-talk',
      WORKLOG_CHAT_KEYCHAIN: 'worklog-test-missing-chat',
      WORKLOG_DATA_DIR: path.join(dir, 'data'),
      WORKLOG_BIN_PATH: dir,
    },
  };
}

async function runBin(args: string[], env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(BIN, args, { env: { ...process.env, WORKLOG_NODE: process.execPath, ...env } });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => (stdout += chunk));
  child.stderr.on('data', chunk => (stderr += chunk));
  const code = await new Promise<number | null>(resolve => child.on('close', resolve));
  return { code, stdout, stderr };
}

test('integration set writes the setting and restarts nothing when Worklog is not running', async t => {
  const { envFile, env } = await rig(t);
  const set = await runBin(['integration', 'set', 'editor', 'none'], env);
  assert.equal(set.code, 0, set.stderr);
  assert.equal(set.stdout, 'editor: none\n');
  assert.match(await readFile(envFile, 'utf8'), /^WORKLOG_EDITOR=none$/m);
});

test('integration set jira on wants every step first', async t => {
  const { envFile, env } = await rig(t);
  const on = await runBin(['integration', 'set', 'jira', 'on'], env);
  assert.equal(on.code, 1);
  assert.match(on.stderr, /Сначала: сертификат, пароль сертификата, токен/);
  await assert.rejects(readFile(envFile, 'utf8'), /ENOENT/);
});

test('integration list --json answers every integration', async t => {
  const { env } = await rig(t);
  const list = await runBin(['integration', 'list', '--json'], { ...env, WORKLOG_JIRA: 'off' });
  assert.equal(list.code, 0, list.stderr);
  const view: unknown = JSON.parse(list.stdout);
  assert.ok(view !== null && typeof view === 'object');
  assert.deepEqual(Object.keys(view).sort(), ['branch', 'chat', 'editor', 'jenkins', 'jira', 'models', 'platform', 'profile', 'secondAgent', 'talk', 'terminal', 'transcribe']);
  assert.ok('secondAgent' in view && 'editor' in view);
  assert.equal(view.secondAgent, null);
  assert.deepEqual(view.editor, { value: null, installed: [] });
  const text = await runBin(['integration', 'list'], { ...env, WORKLOG_JIRA: 'off', WORKLOG_TERMINAL: 'terminal' });
  assert.match(text.stdout, /^Терминал: Терминал \(/m);
  assert.match(text.stdout, /^Rocket\.Chat: не подключена — нет адреса, нет user id, нет токена$/m);
  assert.equal((await runBin(['integration', 'nope'], env)).code, 2);
});

/** answers /api/health as Worklog does and records the rest */
async function fakeWorklog(t: TestContext, status: number, answer: unknown): Promise<{ port: string; seen: Array<{ method: string; url: string; body: string }> }> {
  const seen: Array<{ method: string; url: string; body: string }> = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => (body += chunk));
    req.on('end', () => {
      if (req.url === '/api/health') {
        res.end(JSON.stringify({ ok: true, clients: 1 }));
        return;
      }
      seen.push({ method: req.method ?? '', url: req.url ?? '', body });
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  return { port: String((address satisfies AddressInfo).port), seen };
}

test('integration set asks a running Worklog, which writes and restarts in its own environment', async t => {
  const { envFile, env } = await rig(t);
  const worklog = await fakeWorklog(t, 202, { restarting: true });
  const set = await runBin(['integration', 'set', 'editor', 'none'], { ...env, WORKLOG_PORT: worklog.port });
  assert.equal(set.code, 0, set.stderr);
  assert.match(set.stdout, /Worklog перезапускается/);
  assert.deepEqual(worklog.seen, [{ method: 'PUT', url: '/api/integrations/editor', body: '{"value":"none"}' }]);
  await assert.rejects(readFile(envFile, 'utf8'), /ENOENT/);
});

test('integration set passes on the refusal of a busy Worklog', async t => {
  const { env } = await rig(t);
  const worklog = await fakeWorklog(t, 409, { error: 'Идёт обновление Worklog' });
  const set = await runBin(['integration', 'set', 'editor', 'none'], { ...env, WORKLOG_PORT: worklog.port });
  assert.equal(set.code, 1);
  assert.match(set.stderr, /Идёт обновление Worklog/);
});

test('integration restart asks a running Worklog and does nothing without one', async t => {
  const { env } = await rig(t);
  const idle = await runBin(['integration', 'restart'], env);
  assert.equal(idle.code, 0, idle.stderr);
  assert.match(idle.stdout, /Worklog не запущен/);
  const worklog = await fakeWorklog(t, 202, { restarting: true });
  const restart = await runBin(['integration', 'restart'], { ...env, WORKLOG_PORT: worklog.port });
  assert.equal(restart.code, 0, restart.stderr);
  assert.deepEqual(worklog.seen.map(item => `${item.method} ${item.url}`), ['POST /api/integrations/restart']);
});

test('integration list показывает модель и effort, с которыми запускается агент', async t => {
  const { env } = await rig(t);
  const text = await runBin(['integration', 'list'], { ...env, WORKLOG_JIRA: 'off', WORKLOG_CLAUDE_MODEL: 'opus', WORKLOG_CLAUDE_EFFORT: 'high' });
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /^Модель Claude: opus · effort high \(в Worklog; у Claude Code: .+\)$/m);
});

test('integration list показывает свой шаблон ветки', async t => {
  const { env } = await rig(t);
  const branchEnv = { ...env, WORKLOG_JIRA: 'off', WORKLOG_BRANCH_TEMPLATE: '{keys}', WORKLOG_BRANCH_SEPARATOR: '-' };
  const json = await runBin(['integration', 'list', '--json'], branchEnv);
  const view: unknown = JSON.parse(json.stdout);
  assert.ok(view !== null && typeof view === 'object' && 'branch' in view);
  assert.deepEqual(view.branch, { template: '{keys}', separator: '-', profile: { prefix: 'feature/', separator: '_' } });
  const text = await runBin(['integration', 'list'], branchEnv);
  assert.match(text.stdout, /^Шаблон ветки: \{keys\}, «-» \(из профиля: feature\/\{keys\}, «_»\)$/m);
});
