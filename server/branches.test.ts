import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createBranches } from './branches.ts';
import type { Branches } from './branches.ts';
import { HttpError } from './http.ts';
import { Store } from './store.ts';
import { TEST_PROFILE } from '../shared/test-profile.ts';

const BASE = 'feature/APP-1_WEB-2';

async function tempDir(t: TestContext): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'worklog-branches-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe', encoding: 'utf8' }).trim();
}

/** origin with dev, the base, `_aliases` (adds f.txt, MR 5) and `_imports`; the clone `app` on dev; `_late` is pushed after the clone */
async function project(t: TestContext): Promise<{ dir: string; code: string; origin: string; seed: string }> {
  const dir = await tempDir(t);
  const origin = path.join(dir, 'origin.git');
  const seed = path.join(dir, 'seed');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'dev', origin]);
  execFileSync('git', ['init', '-q', '-b', 'dev', seed]);
  git(seed, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(seed, 'remote', 'add', 'origin', origin);
  git(seed, 'push', '-q', 'origin', 'dev', `dev:${BASE}`, `dev:${BASE}_imports`, 'dev:feature/APP-12');
  git(seed, 'checkout', '-q', '-b', 'aliases');
  await writeFile(path.join(seed, 'f.txt'), 'aliases\n');
  git(seed, 'add', 'f.txt');
  git(seed, 'commit', '-q', '-m', 'aliases');
  git(seed, 'push', '-q', 'origin', `aliases:${BASE}_aliases`);
  git(origin, 'update-ref', 'refs/merge-requests/5/head', git(seed, 'rev-parse', 'HEAD'));
  const code = path.join(dir, 'app');
  execFileSync('git', ['clone', '-q', '-b', 'dev', origin, code]);
  git(seed, 'checkout', '-q', '-b', 'late', 'dev');
  git(seed, 'commit', '-q', '--allow-empty', '-m', 'late');
  git(seed, 'push', '-q', 'origin', `late:${BASE}_late`);
  return { dir, code, origin, seed };
}

async function setup(t: TestContext, onChange: () => void = () => {}): Promise<{ store: Store; branches: Branches; code: string; dir: string; id: string }> {
  const { dir, code } = await project(t);
  const store = new Store(path.join(dir, 'data'), { profile: TEST_PROFILE });
  const direction = await store.createDirection({ title: 'Сторы', ticketKeys: ['APP-1', 'WEB-2'] });
  return { store, branches: createBranches({ store, codeRoot: code, onChange }), code, dir, id: direction.id };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof Error);
    return error.message;
  }
  assert.fail('ожидался отказ');
}

test('scan finds the children in origin, their MR, and tells the windows once', async t => {
  let changes = 0;
  const { store, branches, id } = await setup(t, () => changes++);

  await branches.scan();
  await branches.scan();

  assert.deepEqual(await branches.state(), {
    enabled: true,
    current: 'dev',
    directions: { [id]: [{ name: BASE, mr: null }, { name: `${BASE}_aliases`, mr: 5 }, { name: `${BASE}_imports`, mr: null }, { name: `${BASE}_late`, mr: null }] },
    candidates: {},
  });
  assert.equal(changes, 1);
  assert.deepEqual((await store.read()).directions[0].links.map(link => link.title), ['MR !5 _aliases']);
});

test('scan without the MR address finds branches but adds no links', async t => {
  const { dir, code } = await project(t);
  const { gitlab: _gitlab, ...withoutGitlab } = TEST_PROFILE;
  const store = new Store(path.join(dir, 'data'), { profile: withoutGitlab });
  const direction = await store.createDirection({ title: 'Сторы', ticketKeys: ['APP-1', 'WEB-2'] });
  const branches = createBranches({ store, codeRoot: code, onChange: () => {} });

  await branches.scan();

  assert.equal((await branches.state()).directions[direction.id]?.length, 4);
  assert.deepEqual((await store.read()).directions[0].links, []);
});

test('a failed scan keeps what was found', async t => {
  const { dir, code } = await project(t);
  const store = new Store(path.join(dir, 'data'), { profile: TEST_PROFILE });
  const direction = await store.createDirection({ title: 'Сторы', ticketKeys: ['APP-1', 'WEB-2'] });
  let fail = false;
  const branches = createBranches({
    store,
    codeRoot: code,
    onChange: () => {},
    lsRemote: async (root, patterns) => {
      if (fail) throw new Error('ssh: connect to host git.example.com: Operation timed out');
      return execFileSync('git', ['-C', root, 'ls-remote', 'origin', ...patterns], { encoding: 'utf8' });
    },
  });

  await branches.scan();
  fail = true;
  await branches.scan();

  assert.equal((await branches.state()).directions[direction.id]?.length, 4);
});

test('без готового git опрос веток и текущая ветка не запускают git', async t => {
  const { dir, code } = await project(t);
  const store = new Store(path.join(dir, 'data'), { profile: TEST_PROFILE });
  await store.createDirection({ title: 'Сторы', ticketKeys: ['APP-1', 'WEB-2'] });
  let ready = false;
  let lookups = 0;
  const branches = createBranches({
    store,
    codeRoot: code,
    onChange: () => {},
    gitReady: async () => ready,
    lsRemote: async (root, patterns) => {
      lookups++;
      return execFileSync('git', ['-C', root, 'ls-remote', 'origin', ...patterns], { encoding: 'utf8' });
    },
  });

  await branches.scan();
  assert.equal(lookups, 0);
  assert.deepEqual(await branches.state(), { enabled: true, current: null, directions: {}, candidates: {} });

  ready = true;
  await branches.scan();
  assert.ok(lookups > 0);
  assert.equal((await branches.state()).current, 'dev');
});

test('checkout of a branch only in origin fetches it and tracks origin', async t => {
  const { branches, code } = await setup(t);
  await branches.scan();

  const state = await branches.checkout(`${BASE}_late`);

  assert.equal(state.current, `${BASE}_late`);
  assert.equal(git(code, 'rev-parse', '--abbrev-ref', '@{u}'), `origin/${BASE}_late`);
});

test('checkout tells the windows', async t => {
  let changes = 0;
  const { branches } = await setup(t, () => changes++);
  await branches.scan();
  const before = changes;

  await branches.checkout(`${BASE}_imports`);

  assert.equal(changes, before + 1);
});

test('checkout over a changed file in the way names the file', async t => {
  const { branches, code } = await setup(t);
  await branches.scan();
  await branches.checkout(`${BASE}_aliases`);
  await writeFile(path.join(code, 'f.txt'), 'моя правка\n');

  const message = await refusal(branches.checkout(`${BASE}_imports`));

  assert.equal(message, 'Есть правки в: f.txt');
  assert.equal(git(code, 'rev-parse', '--abbrev-ref', 'HEAD'), `${BASE}_aliases`);
});

test('checkout over an untracked file in the way names the file', async t => {
  const { branches, code } = await setup(t);
  await branches.scan();
  await writeFile(path.join(code, 'f.txt'), 'неотслеживаемый\n');

  assert.equal(await refusal(branches.checkout(`${BASE}_aliases`)), 'Есть правки в: f.txt');
});

test('checkout of a branch open in another worktree names its folder', async t => {
  const { branches, code, dir } = await setup(t);
  await branches.scan();
  const other = path.join(dir, 'app-imports');
  git(code, 'worktree', 'add', '-q', other, `${BASE}_imports`);

  assert.equal(await refusal(branches.checkout(`${BASE}_imports`)), `Ветка открыта в ${other}`);
});

test('checkout refuses a branch no direction has, before and after the scan', async t => {
  const { branches, code } = await setup(t);

  const before = await refusal(branches.checkout(BASE));
  await branches.scan();
  const foreign = await refusal(branches.checkout('feature/APP-12'));

  assert.equal(before, `Ветка не из направлений: ${BASE}`);
  assert.equal(foreign, 'Ветка не из направлений: feature/APP-12');
  assert.equal(git(code, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev');
});

test('a second checkout while one runs is refused with 409', async t => {
  const { branches } = await setup(t);
  await branches.scan();

  const results = await Promise.allSettled([branches.checkout(`${BASE}_imports`), branches.checkout(`${BASE}_aliases`)]);

  const refused = results.find(result => result.status === 'rejected');
  assert.ok(refused?.status === 'rejected' && refused.reason instanceof HttpError);
  assert.equal(refused.reason.message, 'Переход уже идёт');
  assert.equal(refused.reason.status, 409);
});

test('checkout takes a branch rebased in origin after an earlier fetch', async t => {
  const { dir, code } = await project(t);
  const store = new Store(path.join(dir, 'data'), { profile: TEST_PROFILE });
  await store.createDirection({ title: 'Сторы', ticketKeys: ['APP-1', 'WEB-2'] });
  const branches = createBranches({ store, codeRoot: code, onChange: () => {} });
  await branches.scan();
  await branches.checkout(`${BASE}_late`);
  git(code, 'switch', '-q', 'dev');
  git(code, 'branch', '-q', '-D', `${BASE}_late`);
  const seed = path.join(dir, 'seed');
  git(seed, 'checkout', '-q', 'late');
  git(seed, 'commit', '-q', '--amend', '--allow-empty', '-m', 'late, rebased');
  git(seed, 'push', '-q', '--force', 'origin', `late:${BASE}_late`);

  const state = await branches.checkout(`${BASE}_late`);

  assert.equal(state.current, `${BASE}_late`);
  assert.equal(git(code, 'rev-parse', 'HEAD'), git(seed, 'rev-parse', 'HEAD'));
});

test('checkout of a branch only in origin works when another remote has the same name', async t => {
  const { dir, code, origin } = await project(t);
  const store = new Store(path.join(dir, 'data'), { profile: TEST_PROFILE });
  await store.createDirection({ title: 'Сторы', ticketKeys: ['APP-1', 'WEB-2'] });
  const branches = createBranches({ store, codeRoot: code, onChange: () => {} });
  git(code, 'remote', 'add', 'fork', origin);
  git(code, 'fetch', '-q', 'fork');
  await branches.scan();

  const state = await branches.checkout(`${BASE}_imports`);

  assert.equal(state.current, `${BASE}_imports`);
  assert.equal(git(code, 'rev-parse', '--abbrev-ref', '@{u}'), `origin/${BASE}_imports`);
});

import { filesInTheWay, inTheWayMessage } from './branches.ts';

test('filesInTheWay reads every git way of naming files in the way', () => {
  const overwritten = 'error: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\n\tb.txt\nPlease commit your changes or stash them before you switch branches.\nAborting\n';
  const removed = 'error: The following untracked working tree files would be removed by checkout:\n\td/g\nPlease move or remove them before you switch branches.\nAborting\n';
  const lost = 'error: Updating the following directories would lose untracked files in them:\n\td\n\nAborting\n';

  assert.deepEqual(filesInTheWay(overwritten), ['a.txt', 'b.txt']);
  assert.deepEqual(filesInTheWay(removed), ['d/g']);
  assert.deepEqual(filesInTheWay(lost), ['d']);
  assert.deepEqual(filesInTheWay('fatal: invalid reference: x\n'), []);
});

test('inTheWayMessage names up to five files and counts the rest', () => {
  assert.equal(inTheWayMessage(['a', 'b']), 'Есть правки в: a, b');
  assert.equal(inTheWayMessage(['a', 'b', 'c', 'd', 'e', 'f', 'g']), 'Есть правки в: a, b, c, d, e и ещё 2');
});

/** origin with dev and the given branches, all at one commit; the clone on dev */
async function originWith(t: TestContext, names: readonly string[]): Promise<{ store: Store; code: string }> {
  const dir = await tempDir(t);
  const origin = path.join(dir, 'origin.git');
  const seed = path.join(dir, 'seed');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'dev', origin]);
  execFileSync('git', ['init', '-q', '-b', 'dev', seed]);
  git(seed, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(seed, 'remote', 'add', 'origin', origin);
  git(seed, 'push', '-q', 'origin', 'dev', ...names.map(name => `dev:${name}`));
  const code = path.join(dir, 'app');
  execFileSync('git', ['clone', '-q', '-b', 'dev', origin, code]);
  return { store: new Store(path.join(dir, 'data'), { profile: TEST_PROFILE }), code };
}

test('опрос записывает единственную найденную ветку и смотрит её детей', async t => {
  const { store, code } = await originWith(t, ['WEB-2_APP-1', 'WEB-2_APP-1_aliases']);
  const direction = await store.createDirection({ title: 'Сторы', ticketKeys: ['APP-1', 'WEB-2'] });
  let changes = 0;
  const branches = createBranches({ store, codeRoot: code, onChange: () => changes++ });

  await branches.scan();

  assert.equal((await store.read()).directions[0].branch, 'WEB-2_APP-1');
  const state = await branches.state();
  assert.deepEqual(state.candidates, {});
  assert.deepEqual(state.directions[direction.id].map(item => item.name), ['WEB-2_APP-1', 'WEB-2_APP-1_aliases']);
  assert.ok(changes > 0);
});

test('опрос отдаёт несколько кандидатов окну и не пишет данные', async t => {
  const { store, code } = await originWith(t, ['APP-1', 'release/APP-1']);
  const direction = await store.createDirection({ title: 'Сторы', ticketKeys: ['APP-1'] });
  const branches = createBranches({ store, codeRoot: code, onChange: () => {} });

  await branches.scan();

  assert.equal((await store.read()).directions[0].branch, undefined);
  assert.deepEqual((await branches.state()).candidates, { [direction.id]: ['APP-1', 'release/APP-1'] });
});

test('опрос ничего не пишет, когда ветка по шаблону есть в origin', async t => {
  const { store, code } = await originWith(t, ['feature/APP-1', 'APP-1']);
  await store.createDirection({ title: 'Сторы', ticketKeys: ['APP-1'] });
  const branches = createBranches({ store, codeRoot: code, onChange: () => {} });

  await branches.scan();

  assert.equal((await store.read()).directions[0].branch, undefined);
  assert.deepEqual((await branches.state()).candidates, {});
});
