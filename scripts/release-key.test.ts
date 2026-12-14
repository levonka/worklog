import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, createPrivateKey, sign, verify } from 'node:crypto';
import { backupValue, createReleaseKey, publicKeyModule } from './release-key.ts';
import type { ReleaseKeyDeps } from './release-key.ts';

function setup(overrides: Partial<ReleaseKeyDeps> = {}) {
  const calls: { setSecret: string[]; saveBackup: string[]; writePublic: string[] } = { setSecret: [], saveBackup: [], writePublic: [] };
  const out: string[] = [];
  const err: string[] = [];
  const deps: ReleaseKeyDeps = {
    setSecret: pem => { calls.setSecret.push(pem); },
    saveBackup: pem => { calls.saveBackup.push(pem); },
    readBackup: () => {
      const saved = calls.saveBackup.at(-1);
      return saved === undefined ? null : backupValue(saved);
    },
    writePublic: pem => { calls.writePublic.push(pem); },
    backupExists: () => false,
    ghAuthorized: () => true,
    out: text => { out.push(text); },
    err: text => { err.push(text); },
    ...overrides,
  };
  return { deps, calls, out, err };
}

test('ключ выпусков: закрытый уходит в секрет и копию, открытый — в файл, в выводе ключей нет', async () => {
  const { deps, calls, out, err } = setup();
  assert.equal(await createReleaseKey([], deps), 0);
  assert.equal(calls.setSecret.length, 1);
  assert.deepEqual(calls.saveBackup, calls.setSecret);
  const [privatePem] = calls.setSecret;
  const [publicPem] = calls.writePublic;
  assert.ok(privatePem?.includes('BEGIN PRIVATE KEY'));
  assert.ok(publicPem?.includes('BEGIN PUBLIC KEY'));
  const signature = sign(null, Buffer.from('x'), createPrivateKey(privatePem));
  assert.equal(verify(null, Buffer.from('x'), createPublicKey(publicPem), signature), true);
  const printed = [...out, ...err].join('\n');
  const body = privatePem.replace(/-----[A-Z ]+-----|\s/g, '');
  assert.ok(body.length > 20);
  assert.ok(!printed.includes(body));
  assert.ok(!printed.includes('PRIVATE'));
  assert.ok(printed.includes('секрет сохранён'));
});

test('ключ выпусков: копия в связке уже есть — отказ без вызовов, с --replace — работает', async () => {
  const refused = setup({ backupExists: () => true });
  assert.equal(await createReleaseKey([], refused.deps), 1);
  assert.deepEqual(refused.calls, { setSecret: [], saveBackup: [], writePublic: [] });
  assert.ok(refused.err.join('\n').includes('--replace'));

  const replaced = setup({ backupExists: () => true });
  assert.equal(await createReleaseKey(['--replace'], replaced.deps), 0);
  assert.equal(replaced.calls.setSecret.length, 1);
});

test('ключ выпусков: gh не авторизован — отказ без вызовов', async () => {
  const { deps, calls, err } = setup({ ghAuthorized: () => false });
  assert.equal(await createReleaseKey([], deps), 1);
  assert.deepEqual(calls, { setSecret: [], saveBackup: [], writePublic: [] });
  assert.ok(err.join('\n').includes('gh auth login'));
});

test('ключ выпусков: сбой секрета — копия и файл не тронуты, ключа в выводе нет', async () => {
  const { deps, calls, out, err } = setup({
    setSecret: pem => { throw new Error(`gh упал при ${pem}`); },
  });
  assert.equal(await createReleaseKey([], deps), 1);
  assert.deepEqual(calls.saveBackup, []);
  assert.deepEqual(calls.writePublic, []);
  assert.ok(![...out, ...err].join('\n').includes('PRIVATE'));
  assert.ok(![...out, ...err].join('\n').includes('gh упал'));
});

test('ключ выпусков: сбой копии — файл не тронут, сказано, что секрет уже заменён', async () => {
  const { deps, calls, err } = setup({ saveBackup: () => { throw new Error('нет доступа'); } });
  assert.equal(await createReleaseKey([], deps), 1);
  assert.deepEqual(calls.writePublic, []);
  assert.ok(err.join('\n').includes('--replace'));
});

test('ключ выпусков: файл с открытым ключом — одна константа', () => {
  const text = publicKeyModule('-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----\n');
  assert.equal(text, "export const RELEASE_PUBLIC_KEY = '-----BEGIN PUBLIC KEY-----\\nabc\\n-----END PUBLIC KEY-----\\n';\n");
});

test('ключ выпусков: в связке осталась старая копия — отказ, файл не тронут, ключа в выводе нет', async () => {
  const { deps, calls, out, err } = setup({ backupExists: () => true, readBackup: () => 'старое-значение' });
  assert.equal(await createReleaseKey(['--replace'], deps), 1);
  assert.deepEqual(calls.writePublic, []);
  const printed = [...out, ...err].join('\n');
  assert.ok(printed.includes('--replace'));
  assert.ok(!printed.includes('секрет сохранён'));
  assert.ok(!printed.includes('PRIVATE'));
});

test('ключ выпусков: файл с открытым ключом не записался — фиксированный текст без стека', async () => {
  const { deps, out, err } = setup({ writePublic: () => { throw new Error('EACCES /secret/path'); } });
  assert.equal(await createReleaseKey([], deps), 1);
  const printed = [...out, ...err].join('\n');
  assert.ok(printed.includes('release-key.ts'));
  assert.ok(!printed.includes('EACCES'));
  assert.ok(!printed.includes('секрет сохранён'));
});
