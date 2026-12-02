import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { keychainWriter, P12_MAX_BYTES, saveP12, secretProblem, securityAddCommand } from './integration-secrets.ts';

async function tempDir(t: { after(fn: () => Promise<void>): void }): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-secrets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function script(dir: string, body: string): Promise<string> {
  const file = path.join(dir, 'security');
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
  return file;
}

test('securityAddCommand quotes every value and escapes backslash and double quote', () => {
  assert.equal(securityAddCommand('worklog-jira-p12', 'user', 'p a"s\\s$x\'1'), 'add-generic-password -U -s "worklog-jira-p12" -a "user" -w "p a\\"s\\\\s$x\'1"\n');
});

test('secretProblem refuses empty, multiline and huge values without quoting them', () => {
  for (const value of ['', 'secret-a\nsecret-b', 'x'.repeat(4097)]) {
    const problem = secretProblem(value);
    assert.notEqual(problem, null);
    assert.ok(problem !== null && (value === '' || !problem.includes(value.slice(0, 8))));
  }
  assert.equal(secretProblem('abc'), null);
});

test('keychainWriter hands the secret through stdin, not the arguments', async t => {
  const dir = await tempDir(t);
  const bin = await script(dir, `printf '%s\\n' "$@" > "${dir}/argv"; cat > "${dir}/stdin"`);
  await keychainWriter(bin)('worklog-jira-token', 's3cr3t-value');
  const argv = await readFile(path.join(dir, 'argv'), 'utf8');
  assert.equal(argv, '-i\n');
  const stdin = await readFile(path.join(dir, 'stdin'), 'utf8');
  assert.match(stdin, /^add-generic-password -U -s "worklog-jira-token" -a "[^"]+" -w "s3cr3t-value"\n$/);
});

test('keychainWriter fails without the secret in its message', async t => {
  const dir = await tempDir(t);
  const bin = await script(dir, 'cat >&2; exit 1');
  await assert.rejects(keychainWriter(bin)('worklog-jira-token', 's3cr3t-value'), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'Связка ключей не приняла значение (worklog-jira-token)');
    return true;
  });
});

test('saveP12 writes with rights 600 in a folder 700 and replaces the old file', async t => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'config', 'jira.p12');
  await saveP12(file, Buffer.from('first'));
  await saveP12(file, Buffer.from('second'));
  assert.equal(await readFile(file, 'utf8'), 'second');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(path.dirname(file))).mode & 0o777, 0o700);
  await assert.rejects(saveP12(file, Buffer.alloc(0)), /Пустой файл/);
  await assert.rejects(saveP12(file, Buffer.alloc(P12_MAX_BYTES + 1)), /больше 64 КБ/);
  assert.equal(await readFile(file, 'utf8'), 'second');
});

test('keychainWriter sends only the add command: security -i fails on any other line, quit included', async t => {
  const dir = await tempDir(t);
  const bin = await script(dir, 'while IFS= read -r line; do case "$line" in add-generic-password*) ;; *) echo "security: unknown command \"$line\"" >&2; exit 1;; esac; done');
  await keychainWriter(bin)('worklog-jira-token', 's3cr3t-value');
});
