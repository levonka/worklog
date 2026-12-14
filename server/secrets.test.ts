import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NO_SECRETS_BIN, secretStore, secretWriteError, SecretsUnavailable, securityAddCommand } from './secrets.ts';
import { NOT_REAL_WINDOWS, REAL_WINDOWS, WIN_SKIP } from './win-skip.ts';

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

test('win: запись и чтение секрета с кавычками, обратной чертой и кириллицей — байт в байт', { skip: WIN_SKIP && 'подделка программы — sh-скрипт с chmod, на Windows её не запустить' }, async t => {
  const dir = await tempDir(t);
  const store = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: await fakeSecrets(dir) });
  await store.write('worklog-jira-token', SECRET);
  assert.equal(await store.read('worklog-jira-token'), SECRET);
  const kept: unknown = JSON.parse(await readFile(path.join(dir, 'store.json'), 'utf8'));
  assert.deepEqual(kept, { 'worklog-jira-token': SECRET });
});

test('win: секрет не попадает в аргументы программы секретов', { skip: WIN_SKIP && 'подделка программы — sh-скрипт с chmod, на Windows её не запустить' }, async t => {
  const dir = await tempDir(t);
  const store = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: await fakeSecrets(dir) });
  await store.write('worklog-chat-token', SECRET);
  await store.read('worklog-chat-token');
  const argv = await readFile(path.join(dir, 'argv.log'), 'utf8');
  assert.equal(argv, '["set","worklog-chat-token"]\n["get","worklog-chat-token"]\n');
  assert.equal(argv.includes('ключ'), false);
});

test('win: нет записи → null; сбой программы → ошибка с её stderr', { skip: WIN_SKIP && 'подделка программы — sh-скрипт с chmod, на Windows её не запустить' }, async t => {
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

});

test('win: секрет с пробелами по краям, повторённый программой в stderr, маскируется целиком', { skip: WIN_SKIP && 'подделка программы — sh-скрипт с chmod, на Windows её не запустить' }, async t => {
  const dir = await tempDir(t);
  const echoing = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: await script(path.join(dir, 'echoing'), 'cat >&2; exit 5') });
  await assert.rejects(echoing.write('worklog-talk-token', '  пароль с пробелами  '), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message.includes('пароль'), false);
    assert.equal(error.message, 'Программа секретов Worklog не справилась (worklog-talk-token): …');
    return true;
  });
});

test('win: программы по пути WORKLOG_SECRETS_BIN нет — SecretsUnavailable', async t => {
  const dir = await tempDir(t);
  const missing = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: path.join(dir, 'no-such-program') });
  await assert.rejects(missing.read('worklog-talk-token'), (error: unknown) => error instanceof SecretsUnavailable && error.message === NO_SECRETS_BIN);
  await assert.rejects(missing.write('worklog-talk-token', SECRET), (error: unknown) => error instanceof SecretsUnavailable);
});

test('win: программа секретов зависла — понятная ошибка по таймауту', { skip: WIN_SKIP && 'подделка программы — sh-скрипт с chmod, на Windows её не запустить' }, async t => {
  const dir = await tempDir(t);
  const hung = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: await script(path.join(dir, 'hung'), 'exec sleep 5'), timeoutMs: 200 });
  await assert.rejects(hung.read('worklog-talk-token'), { message: 'Программа секретов Worklog не ответила за 0.2 с (worklog-talk-token)' });
});

test('secretWriteError: нет программы — как есть, иначе отказ хранилища, слова программы — только в лог и без секрета', { skip: WIN_SKIP && 'подделка программы — sh-скрипт с chmod, на Windows её не запустить' }, async t => {
  const dir = await tempDir(t);
  const echoing = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: await script(path.join(dir, 'echoing'), 'cat >&2; echo " хранилище заблокировано" >&2; exit 5') });
  const failure = await echoing.write('worklog-chat-token', SECRET).then(() => null, (error: unknown) => error);
  const logged: string[] = [];
  const shown = secretWriteError('win', 'worklog-chat-token', failure, line => void logged.push(line));
  assert.equal(shown.message, 'Диспетчер учётных данных Windows не принял значение (worklog-chat-token)');
  assert.equal(logged.length, 1);
  assert.match(logged[0], /хранилище заблокировано/);
  assert.equal(logged[0].includes('ключ'), false);

  const unavailable = new SecretsUnavailable();
  assert.equal(secretWriteError('win', 'worklog-chat-token', unavailable, line => void logged.push(line)), unavailable);
  assert.equal(secretWriteError('mac', 'worklog-chat-token', new Error('Связка ключей не приняла значение (worklog-chat-token)'), line => void logged.push(line)).message, 'Связка ключей не приняла значение (worklog-chat-token)');
  assert.equal(logged.length, 1);
});

test('win: нет WORKLOG_SECRETS_BIN — чтение и запись дают SecretsUnavailable с понятным текстом', async t => {
  const dir = await tempDir(t);
  const store = secretStore('win', { securityBin: path.join(dir, 'no-security'), secretsBin: '' });
  await assert.rejects(store.read('worklog-jira-token'), (error: unknown) => error instanceof SecretsUnavailable && error.message === 'Не найдена программа секретов Worklog (WORKLOG_SECRETS_BIN)');
  await assert.rejects(store.write('worklog-jira-token', SECRET), (error: unknown) => error instanceof SecretsUnavailable && error.message === 'Не найдена программа секретов Worklog (WORKLOG_SECRETS_BIN)');
});

test('mac: чтение через security find-generic-password -w, без перевода строки в конце; нет записи — null', { skip: WIN_SKIP && 'security — sh-скрипт, на Windows её не запустить' }, async t => {
  const dir = await tempDir(t);
  const bin = await script(path.join(dir, 'security'), `printf '%s\\n' "$@" >> "${dir}/argv"; [ "$3" = "worklog-jira-token" ] || exit 44; printf 's3cr3t-value\\n'`);
  const store = secretStore('mac', { securityBin: bin, secretsBin: '' });
  assert.equal(await store.read('worklog-jira-token'), 's3cr3t-value');
  assert.equal(await store.read('worklog-missing'), null);
  assert.equal(await readFile(path.join(dir, 'argv'), 'utf8'), 'find-generic-password\n-s\nworklog-jira-token\n-w\nfind-generic-password\n-s\nworklog-missing\n-w\n');
});

test('securityAddCommand: каждое значение в кавычках, обратная черта и кавычка экранированы', () => {
  assert.equal(securityAddCommand('worklog-jira-p12', 'user', 'p a"s\\s$x\'1'), 'add-generic-password -U -s "worklog-jira-p12" -a "user" -w "p a\\"s\\\\s$x\'1"\n');
});

test('mac: запись передаёт секрет через stdin, а не аргументами', { skip: WIN_SKIP && 'security — sh-скрипт, на Windows её не запустить' }, async t => {
  const dir = await tempDir(t);
  const bin = await script(path.join(dir, 'security'), `printf '%s\\n' "$@" > "${dir}/argv"; cat > "${dir}/stdin"`);
  await secretStore('mac', { securityBin: bin, secretsBin: '' }).write('worklog-jira-token', 's3cr3t-value');
  const argv = await readFile(path.join(dir, 'argv'), 'utf8');
  assert.equal(argv, '-i\n');
  const stdin = await readFile(path.join(dir, 'stdin'), 'utf8');
  assert.match(stdin, /^add-generic-password -U -s "worklog-jira-token" -a "[^"]+" -w "s3cr3t-value"\n$/);
});

test('mac: отказ записи — без секрета в тексте', { skip: WIN_SKIP && 'security — sh-скрипт, на Windows её не запустить' }, async t => {
  const dir = await tempDir(t);
  const bin = await script(path.join(dir, 'security'), 'cat >&2; exit 1');
  await assert.rejects(secretStore('mac', { securityBin: bin, secretsBin: '' }).write('worklog-jira-token', 's3cr3t-value'), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'Связка ключей не приняла значение (worklog-jira-token)');
    return true;
  });
});

test('mac: запись шлёт только команду add: security -i падает на любой другой строке, quit тоже', { skip: WIN_SKIP && 'security — sh-скрипт, на Windows её не запустить' }, async t => {
  const dir = await tempDir(t);
  const bin = await script(path.join(dir, 'security'), 'while IFS= read -r line; do case "$line" in add-generic-password*) ;; *) echo "security: unknown command \\"$line\\"" >&2; exit 1;; esac; done');
  await secretStore('mac', { securityBin: bin, secretsBin: '' }).write('worklog-jira-token', 's3cr3t-value');
});

/** the real worklog-secrets.exe from WORKLOG_SECRETS_BIN against the real Credential Manager, under a throwaway entry name */
function realSecrets(): { bin: string; name: string; remove: () => number | null } {
  const bin = process.env.WORKLOG_SECRETS_BIN ?? '';
  assert.notEqual(bin, '', 'нужен WORKLOG_SECRETS_BIN — путь к собранному worklog-secrets.exe');
  const name = `worklog-ci-${randomUUID()}`;
  return { bin, name, remove: () => spawnSync(bin, ['delete', name], { windowsHide: true }).status };
}

test('настоящий Диспетчер учётных данных: секрет с кавычкой, обратной чертой, пробелами по краям, кириллицей и переводами строк — байт в байт', { skip: !REAL_WINDOWS && NOT_REAL_WINDOWS }, async () => {
  const real = realSecrets();
  const store = secretStore('win', { securityBin: '', secretsBin: real.bin });
  const secret = '  p a"s\\s ключ ✓\nвторая строка\r\nтретья\\ ';
  try {
    assert.equal(await store.read(real.name), null);
    await store.write(real.name, secret);
    assert.equal(await store.read(real.name), secret);
    await store.write(real.name, 'второе значение');
    assert.equal(await store.read(real.name), 'второе значение');
  } finally {
    real.remove();
  }
  assert.equal(await store.read(real.name), null);
});

test('настоящий Диспетчер учётных данных: delete — 0, повторно и без записи — 1; get без записи — 1 и пустой вывод', { skip: !REAL_WINDOWS && NOT_REAL_WINDOWS }, () => {
  const real = realSecrets();
  try {
    assert.equal(spawnSync(real.bin, ['set', real.name], { input: 'x', windowsHide: true }).status, 0);
    assert.equal(real.remove(), 0);
    assert.equal(real.remove(), 1);
    const get = spawnSync(real.bin, ['get', real.name], { windowsHide: true });
    assert.equal(get.status, 1);
    assert.equal(get.stdout.length, 0);
  } finally {
    real.remove();
  }
});

test('настоящий Диспетчер учётных данных: 2560 байт — да, 2561 — код 2 без значения в stderr; чужая команда — ошибка', { skip: !REAL_WINDOWS && NOT_REAL_WINDOWS }, async () => {
  const real = realSecrets();
  const store = secretStore('win', { securityBin: '', secretsBin: real.bin });
  const fits = 'ж'.repeat(1280);
  const tooLong = `${fits}!`;
  try {
    await store.write(real.name, fits);
    assert.equal(await store.read(real.name), fits);
    const refused = spawnSync(real.bin, ['set', real.name], { input: Buffer.from(tooLong, 'utf8'), windowsHide: true });
    assert.equal(refused.status, 2);
    assert.match(refused.stderr.toString('utf8'), /Секрет длиннее 2560 байт/);
    assert.equal(refused.stderr.toString('utf8').includes(fits), false);
    assert.equal(await store.read(real.name), fits);
    const unknown = spawnSync(real.bin, ['list', real.name], { windowsHide: true });
    assert.notEqual(unknown.status, 0);
    assert.notEqual(unknown.status, 1);
  } finally {
    real.remove();
  }
});
