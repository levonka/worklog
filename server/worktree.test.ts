import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readlink, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { prepareWorktree } from './worktree.ts';

async function tempDir(t: TestContext): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'worklog-worktree-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe', encoding: 'utf8' }).trim();
}

/** a bare origin with dev and feature/APP-2, and its clone `app` on dev */
async function project(t: TestContext): Promise<{ dir: string; code: string; origin: string }> {
  const dir = await tempDir(t);
  const origin = path.join(dir, 'origin.git');
  const seed = path.join(dir, 'seed');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'dev', origin]);
  execFileSync('git', ['init', '-q', '-b', 'dev', seed]);
  git(seed, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(seed, 'remote', 'add', 'origin', origin);
  git(seed, 'push', '-q', 'origin', 'dev', 'dev:feature/APP-2');
  const code = path.join(dir, 'app');
  execFileSync('git', ['clone', '-q', '-b', 'dev', origin, code]);
  git(seed, 'commit', '-q', '--allow-empty', '-m', 'second');
  git(seed, 'push', '-q', 'origin', 'dev');
  return { dir, code, origin };
}

const branchOf = (dir: string): string => git(dir, 'rev-parse', '--abbrev-ref', 'HEAD');

test('the base branch gets a detached worktree at the fetched origin head, beside the code root', async t => {
  const { dir, code, origin } = await project(t);
  const folder = await prepareWorktree(code, 'dev', 'dev', 'run1', 'mac');
  assert.equal(folder, path.join(dir, 'app-dev-run1'));
  assert.equal(branchOf(folder), 'HEAD');
  assert.equal(git(folder, 'rev-parse', 'HEAD'), git(origin, 'rev-parse', 'dev'));
  assert.equal(branchOf(code), 'dev');
});

test('a new task branch starts from origin/base without an upstream; a branch of origin tracks it; a local one is checked out', async t => {
  const { dir, code, origin } = await project(t);
  git(code, 'branch', 'feature/APP-1');

  const fresh = await prepareWorktree(code, 'feature/APP-3', 'dev', 'r', 'mac');
  assert.equal(fresh, path.join(dir, 'app-APP-3'));
  assert.equal(branchOf(fresh), 'feature/APP-3');
  assert.equal(git(fresh, 'rev-parse', 'HEAD'), git(origin, 'rev-parse', 'dev'));
  assert.throws(() => git(fresh, 'rev-parse', '--abbrev-ref', '@{u}'));

  const remote = await prepareWorktree(code, 'feature/APP-2', 'dev', 'r', 'mac');
  assert.equal(git(remote, 'rev-parse', '--abbrev-ref', '@{u}'), 'origin/feature/APP-2');

  assert.equal(branchOf(await prepareWorktree(code, 'feature/APP-1', 'dev', 'r', 'mac')), 'feature/APP-1');
});

test('a branch already checked out somewhere is reused there; a taken folder gets a number', async t => {
  const { dir, code } = await project(t);
  const first = await prepareWorktree(code, 'feature/APP-3', 'dev', 'r', 'mac');
  assert.equal(await prepareWorktree(code, 'feature/APP-3', 'dev', 'r2', 'mac'), first);

  await mkdir(path.join(dir, 'app-APP-4'));
  assert.equal(await prepareWorktree(code, 'feature/APP-4', 'dev', 'r', 'mac'), path.join(dir, 'app-APP-4-2'));
});

test('the dependencies of the code root are linked into a new worktree', async t => {
  const { code } = await project(t);
  await mkdir(path.join(code, 'node_modules'));
  const folder = await prepareWorktree(code, 'feature/APP-3', 'dev', 'r', 'mac');
  assert.equal(await readlink(path.join(folder, 'node_modules')), path.join(code, 'node_modules'));
});

test('win: node_modules связывается junction — ссылке на каталог нужны права администратора', async t => {
  const { code } = await project(t);
  await mkdir(path.join(code, 'node_modules'));
  const links: unknown[][] = [];
  const link: typeof symlink = async (...args) => void links.push(args);
  const folder = await prepareWorktree(code, 'feature/APP-3', 'dev', 'r', 'win', link);
  assert.deepEqual(links, [[path.join(code, 'node_modules'), path.join(folder, 'node_modules'), 'junction']]);
});

test('without origin the worktree starts from the local base', async t => {
  const dir = await tempDir(t);
  const code = path.join(dir, 'app');
  execFileSync('git', ['init', '-q', '-b', 'main', code]);
  git(code, 'commit', '-q', '--allow-empty', '-m', 'x');
  const folder = await prepareWorktree(code, 'main', 'main', 'r', 'mac');
  assert.equal(git(folder, 'rev-parse', 'HEAD'), git(code, 'rev-parse', 'main'));
});

test('a folder that is not a repository fails with git’s own words', async t => {
  const dir = await tempDir(t);
  await assert.rejects(prepareWorktree(dir, 'dev', 'dev', 'r', 'mac'), /not a git repository/i);
});
