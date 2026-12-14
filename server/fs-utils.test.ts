import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { DataError, LIVE_LOCK_MAX_MS, readJsonFile, renameWithRetry, withLock, withLockDir, writeJsonAtomic, writeTextAtomic } from './fs-utils.ts';
import { WIN_SKIP } from './win-skip.ts';

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-fs-'));
  t.after(async () => {
    await chmod(dir, 0o755);
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function isArrayOfNumbers(v: unknown): v is number[] {
  return Array.isArray(v) && v.every(item => typeof item === 'number');
}

test('waiters on one abandoned lock take it over one at a time', async t => {
  let overlaps = 0;
  // the race needs waiters arriving a little apart, so it is repeated over many rounds
  for (let round = 0; round < 30; round++) {
    const dir = await tempDir(t);
    const lockDir = path.join(dir, '.lock');
    await mkdir(lockDir);
    const past = new Date(Date.now() - 60_000);
    await utimes(lockDir, past, past);
    let holders = 0;
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        sleep(i % 3).then(() =>
          withLock(dir, async () => {
            holders++;
            if (holders > 1) overlaps++;
            await sleep(1);
            holders--;
          }),
        ),
      ),
    );
    await assert.rejects(access(lockDir), { code: 'ENOENT' });
  }
  assert.equal(overlaps, 0);
});

test('a waiter outlasts a lock left by a crash until it counts as abandoned', async t => {
  const dir = await tempDir(t);
  await mkdir(path.join(dir, '.lock'));
  const started = Date.now();

  const result = await withLock(dir, async () => 'got it', { staleMs: 300 });

  assert.equal(result, 'got it');
  assert.ok(Date.now() - started >= 250, 'took over a lock that was still fresh');
});

test('the error of fn is kept when releasing the lock fails as well', { skip: WIN_SKIP && 'chmod каталога на Windows ничего не запрещает' }, async t => {
  const dir = await tempDir(t);
  await assert.rejects(
    withLock(dir, async () => {
      // a read-only data dir makes removing .lock fail
      await chmod(dir, 0o555);
      throw new Error('ошибка внутри');
    }),
    { message: 'ошибка внутри' },
  );
});

test('lock timeout and corrupt files raise DataError', async t => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'x.json');
  await writeFile(file, '{');
  await assert.rejects(readJsonFile(file, [], isArrayOfNumbers), DataError);
  await writeFile(file, '{"a":1}');
  await assert.rejects(readJsonFile(file, [], isArrayOfNumbers), DataError);

  await mkdir(path.join(dir, '.lock'));
  await assert.rejects(withLock(dir, async () => {}, { staleMs: 60_000, timeoutMs: 100 }), DataError);
});

test('блокировка с pid живого процесса младше LIVE_LOCK_MAX_MS не устаревает, без pid — устаревает', async t => {
  const dir = await tempDir(t);
  const lockDir = path.join(dir, 'launch.lock');
  const past = new Date(Date.now() - LIVE_LOCK_MAX_MS / 2);
  await mkdir(lockDir);
  await writeFile(path.join(lockDir, 'pid'), String(process.pid));
  await utimes(lockDir, past, past);

  await assert.rejects(withLockDir(lockDir, async () => 'взял', { ownerPid: true, staleMs: 50, timeoutMs: 300 }), DataError);

  await rm(path.join(lockDir, 'pid'));
  await utimes(lockDir, past, past);
  assert.equal(await withLockDir(lockDir, async () => 'взял', { ownerPid: true, staleMs: 50, timeoutMs: 300 }), 'взял');
});

test('блокировка с pid живого процесса старше LIVE_LOCK_MAX_MS устаревает: зависший владелец не держит её вечно', async t => {
  const dir = await tempDir(t);
  const lockDir = path.join(dir, 'launch.lock');
  const past = new Date(Date.now() - LIVE_LOCK_MAX_MS - 60_000);
  await mkdir(lockDir);
  await writeFile(path.join(lockDir, 'pid'), String(process.pid));
  await utimes(lockDir, past, past);

  assert.equal(await withLockDir(lockDir, async () => 'взял', { ownerPid: true, staleMs: 50, timeoutMs: 300 }), 'взял');
});

test('блокировка с pid умершего процесса устаревает сразу', async t => {
  const dir = await tempDir(t);
  const lockDir = path.join(dir, 'launch.lock');
  await mkdir(lockDir);
  // pid, которого нет: больше любого pid_max
  await writeFile(path.join(lockDir, 'pid'), '2147483646');

  assert.equal(await withLockDir(lockDir, async () => 'взял', { ownerPid: true, staleMs: 60_000, timeoutMs: 300 }), 'взял');
});

function busy(code: string): Error {
  return Object.assign(new Error(`${code}: занято`), { code });
}

test('renameWithRetry: EBUSY дважды, потом успех; паузы растут от 100 мс', async () => {
  const pauses: number[] = [];
  let calls = 0;
  await renameWithRetry('a', 'b', {
    rename: async () => {
      calls++;
      if (calls <= 2) throw busy('EBUSY');
    },
    sleep: async ms => void pauses.push(ms),
  });
  assert.equal(calls, 3);
  assert.deepEqual(pauses, [100, 200]);
});

test('renameWithRetry: EPERM и EACCES тоже повторяются', async () => {
  for (const code of ['EPERM', 'EACCES']) {
    let calls = 0;
    await renameWithRetry('a', 'b', {
      rename: async () => {
        if (++calls === 1) throw busy(code);
      },
      sleep: async () => {},
    });
    assert.equal(calls, 2, code);
  }
});

test('renameWithRetry: всегда занято — исходная ошибка после 10 попыток, пауза не больше секунды', async () => {
  const pauses: number[] = [];
  let calls = 0;
  const error = busy('EBUSY');
  await assert.rejects(
    renameWithRetry('a', 'b', {
      rename: async () => {
        calls++;
        throw error;
      },
      sleep: async ms => void pauses.push(ms),
    }),
    thrown => thrown === error,
  );
  assert.equal(calls, 10);
  assert.equal(pauses.length, 9);
  assert.equal(pauses[0], 100);
  assert.equal(Math.max(...pauses), 1000);
  assert.deepEqual(pauses, [...pauses].sort((x, y) => x - y));
});

test('renameWithRetry: другая ошибка — сразу, без повторов', async () => {
  let calls = 0;
  await assert.rejects(
    renameWithRetry('a', 'b', {
      rename: async () => {
        calls++;
        throw busy('ENOENT');
      },
      sleep: async () => {},
    }),
    /ENOENT/,
  );
  assert.equal(calls, 1);
});

test('renameWithRetry: настоящее переименование без подделок', async t => {
  const dir = await tempDir(t);
  await writeFile(path.join(dir, 'a'), 'текст');
  await renameWithRetry(path.join(dir, 'a'), path.join(dir, 'b'));
  assert.equal(await readFile(path.join(dir, 'b'), 'utf8'), 'текст');
});

test('writeTextAtomic: на маке занятый файл — ошибка сразу, без повторов и без временного файла', async t => {
  const dir = await tempDir(t);
  let calls = 0;
  await assert.rejects(
    writeTextAtomic(path.join(dir, 'a.txt'), 'текст', {
      retryRename: false,
      rename: async () => {
        calls++;
        throw busy('EPERM');
      },
      sleep: async () => assert.fail('без пауз'),
    }),
    /EPERM/,
  );
  assert.equal(calls, 1);
  assert.deepEqual(await readdir(dir), []);
});

test('writeTextAtomic: на Windows занятый файл переименовывается повтором', async t => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'a.txt');
  let calls = 0;
  await writeTextAtomic(file, 'текст', {
    retryRename: true,
    rename: async (from, to) => {
      if (++calls === 1) throw busy('EBUSY');
      await rename(from, to);
    },
    sleep: async () => {},
  });
  assert.equal(calls, 2);
  assert.equal(await readFile(file, 'utf8'), 'текст');
});

test('writeJsonAtomic writes formatted JSON and leaves no temp file', async t => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'nested', 'a.json');
  await writeJsonAtomic(file, [1, 2]);
  assert.equal(await readFile(file, 'utf8'), '[\n  1,\n  2\n]\n');
  assert.deepEqual(await readJsonFile(file, [], isArrayOfNumbers), [1, 2]);
});
