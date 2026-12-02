import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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
      WORKLOG_DATA_DIR: path.join(dir, 'data'),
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
  assert.deepEqual(Object.keys(view).sort(), ['editor', 'jira', 'secondAgent', 'terminal', 'transcribe']);
  assert.equal((await runBin(['integration', 'nope'], env)).code, 2);
});
