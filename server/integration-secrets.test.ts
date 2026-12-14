import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { P12_MAX_BYTES, saveP12, secretProblem } from './integration-secrets.ts';

async function tempDir(t: { after(fn: () => Promise<void>): void }): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-secrets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('secretProblem refuses empty, multiline and huge values without quoting them', () => {
  for (const value of ['', 'secret-a\nsecret-b', 'x'.repeat(4097)]) {
    const problem = secretProblem(value);
    assert.notEqual(problem, null);
    assert.ok(problem !== null && (value === '' || !problem.includes(value.slice(0, 8))));
  }
  assert.equal(secretProblem('abc'), null);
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
