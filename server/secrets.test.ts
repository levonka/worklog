import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { secretStore, securityAddCommand } from './secrets.ts';

const SECRET = 'p a"s\\s $x\'1 ключ ✓ 🔑';

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-secrets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function script(file: string, body: string): Promise<string> {
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
  return file;
}

/** the Windows secrets program as a node script: entries in store.json, its own argv appended to argv.log */
const FAKE_SECRETS = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const dir = path.dirname(new URL(import.meta.url).pathname);
const storeFile = path.join(dir, 'store.json');
appendFileSync(path.join(dir, 'argv.log'), JSON.stringify(process.argv.slice(2)) + '\\n');
const store = existsSync(storeFile) ? JSON.parse(readFileSync(storeFile, 'utf8')) : {};
const [command, name] = process.argv.slice(2);
if (command === 'get') {
  if (!Object.hasOwn(store, name)) process.exit(1);
  process.stdout.write(Buffer.from(store[name], 'utf8'));
} else if (command === 'set') {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  store[name] = Buffer.concat(chunks).toString('utf8');
  writeFileSync(storeFile, JSON.stringify(store));
} else {
  process.stderr.write('неизвестная команда');
  process.exit(2);
}
`;

async function fakeSecrets(dir: string): Promise<string> {
  await writeFile(path.join(dir, 'fake-secrets.mjs'), FAKE_SECRETS);
  return script(path.join(dir, 'worklog-secrets'), `exec "${process.execPath}" "${path.join(dir, 'fake-secrets.mjs')}" "$@"`);
}

test('win: запись и чтение секрета с кавычками, обратной чертой и кириллицей — байт в байт', async t => {
  const dir = await tempDir(t);
  const store = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: await fakeSecrets(dir) });
  await store.write('worklog-jira-token', SECRET);
  assert.equal(await store.read('worklog-jira-token'), SECRET);
  const kept: unknown = JSON.parse(await readFile(path.join(dir, 'store.json'), 'utf8'));
  assert.deepEqual(kept, { 'worklog-jira-token': SECRET });
});

test('win: секрет не попадает в аргументы программы секретов', async t => {
  const dir = await tempDir(t);
  const store = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: await fakeSecrets(dir) });
  await store.write('worklog-chat-token', SECRET);
  await store.read('worklog-chat-token');
  const argv = await readFile(path.join(dir, 'argv.log'), 'utf8');
  assert.equal(argv, '["set","worklog-chat-token"]\n["get","worklog-chat-token"]\n');
  assert.equal(argv.includes('ключ'), false);
});

test('win: нет записи → null; сбой программы → ошибка с её stderr', async t => {
  const dir = await tempDir(t);
  const store = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: await fakeSecrets(dir) });
  assert.equal(await store.read('worklog-talk-token'), null);

  const broken = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: await script(path.join(dir, 'broken'), 'cat >/dev/null; echo "хранилище заблокировано" >&2; exit 5') });
  await assert.rejects(broken.read('worklog-talk-token'), /хранилище заблокировано/);
  await assert.rejects(broken.write('worklog-talk-token', SECRET), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /хранилище заблокировано/);
    assert.equal(error.message.includes(SECRET), false);
    return true;
  });

  const echoing = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: await script(path.join(dir, 'echoing'), 'cat >&2; exit 5') });
  await assert.rejects(echoing.write('worklog-talk-token', SECRET), (error: unknown) => error instanceof Error && !error.message.includes('ключ'));

  const missing = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: path.join(dir, 'no-such-program') });
  await assert.rejects(missing.read('worklog-talk-token'), Error);
  await assert.rejects(missing.write('worklog-talk-token', SECRET), Error);
});

test('win: нет WORKLOG_SECRETS_BIN — чтение null, запись — понятная ошибка', async t => {
  const dir = await tempDir(t);
  const store = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: '' });
  assert.equal(await store.read('worklog-jira-token'), null);
  await assert.rejects(store.write('worklog-jira-token', SECRET), { message: 'Не найдена программа секретов Worklog (WORKLOG_SECRETS_BIN)' });
});

test('mac: чтение через security find-generic-password -w, без перевода строки в конце; нет записи — null', async t => {
  const dir = await tempDir(t);
  const bin = await script(path.join(dir, 'security'), `printf '%s\\n' "$@" >> "${dir}/argv"; [ "$3" = "worklog-jira-token" ] || exit 44; printf 's3cr3t-value\\n'`);
  const store = secretStore('mac', { securityBin: bin, secretsBin: '' });
  assert.equal(await store.read('worklog-jira-token'), 's3cr3t-value');
  assert.equal(await store.read('worklog-missing'), null);
  assert.equal(await readFile(path.join(dir, 'argv'), 'utf8'), 'find-generic-password\n-s\nworklog-jira-token\n-w\nfind-generic-password\n-s\nworklog-missing\n-w\n');
});

test('securityAddCommand quotes every value and escapes backslash and double quote', () => {
  assert.equal(securityAddCommand('worklog-jira-p12', 'user', 'p a"s\\s$x\'1'), 'add-generic-password -U -s "worklog-jira-p12" -a "user" -w "p a\\"s\\\\s$x\'1"\n');
});

test('mac: запись hands the secret through stdin, not the arguments', async t => {
  const dir = await tempDir(t);
  const bin = await script(path.join(dir, 'security'), `printf '%s\\n' "$@" > "${dir}/argv"; cat > "${dir}/stdin"`);
  await secretStore('mac', { securityBin: bin, secretsBin: '' }).write('worklog-jira-token', 's3cr3t-value');
  const argv = await readFile(path.join(dir, 'argv'), 'utf8');
  assert.equal(argv, '-i\n');
  const stdin = await readFile(path.join(dir, 'stdin'), 'utf8');
  assert.match(stdin, /^add-generic-password -U -s "worklog-jira-token" -a "[^"]+" -w "s3cr3t-value"\n$/);
});

test('mac: запись fails without the secret in its message', async t => {
  const dir = await tempDir(t);
  const bin = await script(path.join(dir, 'security'), 'cat >&2; exit 1');
  await assert.rejects(secretStore('mac', { securityBin: bin, secretsBin: '' }).write('worklog-jira-token', 's3cr3t-value'), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'Связка ключей не приняла значение (worklog-jira-token)');
    return true;
  });
});

test('mac: запись sends only the add command: security -i fails on any other line, quit included', async t => {
  const dir = await tempDir(t);
  const bin = await script(path.join(dir, 'security'), 'while IFS= read -r line; do case "$line" in add-generic-password*) ;; *) echo "security: unknown command \\"$line\\"" >&2; exit 1;; esac; done');
  await secretStore('mac', { securityBin: bin, secretsBin: '' }).write('worklog-jira-token', 's3cr3t-value');
});
