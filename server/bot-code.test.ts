import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BotCodeOptions } from './bot-code.ts';
import { cleanBotCopies, findQuestionBranch, prepareBotCopy } from './bot-code.ts';

const DAY_MS = 86_400_000;

async function tempDir(t: TestContext): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'worklog-bot-code-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function git(cwd: string, args: string[], date?: string): string {
  const env = date === undefined ? process.env : { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date };
  return execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe', encoding: 'utf8', env }).trim();
}

async function commitFile(seed: string, file: string, text: string, date: string): Promise<void> {
  await writeFile(path.join(seed, file), text);
  git(seed, ['add', file]);
  git(seed, ['commit', '-q', '-m', file], date);
}

/** origin: dev, feature/APP-1_one, feature/APP-1_two (newer), feature/WEB-2_x; the clone `app` on dev */
async function project(t: TestContext): Promise<{ dir: string; code: string; seed: string; opts: BotCodeOptions }> {
  const dir = await tempDir(t);
  const origin = path.join(dir, 'origin.git');
  const seed = path.join(dir, 'seed');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'dev', origin]);
  execFileSync('git', ['init', '-q', '-b', 'dev', seed]);
  git(seed, ['remote', 'add', 'origin', origin]);
  await commitFile(seed, 'app.ts', 'base\n', '2026-12-01T10:00:00Z');
  git(seed, ['push', '-q', 'origin', 'dev']);
  for (const [branch, date] of [
    ['feature/APP-1_one', '2026-12-02T10:00:00Z'],
    ['feature/APP-1_two', '2026-12-05T10:00:00Z'],
    ['feature/WEB-2_x', '2026-12-03T10:00:00Z'],
  ] as const) {
    git(seed, ['checkout', '-q', '-b', branch, 'dev']);
    await commitFile(seed, `${branch.slice(branch.lastIndexOf('/') + 1)}.ts`, `${branch}\n`, date);
    git(seed, ['push', '-q', 'origin', branch]);
  }
  git(seed, ['checkout', '-q', 'dev']);
  const code = path.join(dir, 'app');
  execFileSync('git', ['clone', '-q', '-b', 'dev', origin, code]);
  return { dir, code, seed, opts: { platform: 'mac', codeRoot: code, base: 'dev', branchPrefix: 'feature/' } };
}

test('findQuestionBranch: ветка по ключу; из нескольких — со свежим коммитом; нет ветки — missingKey', async t => {
  const { opts } = await project(t);
  assert.deepEqual(await findQuestionBranch(opts, ['что в WEB-2?'], ['WEB-2']), { branch: 'feature/WEB-2_x', missingKey: null });
  assert.deepEqual(await findQuestionBranch(opts, ['APP-1'], ['APP-1']), { branch: 'feature/APP-1_two', missingKey: null });
  assert.deepEqual(await findQuestionBranch(opts, ['APP-9'], ['APP-9']), { branch: null, missingKey: 'APP-9' });
});

test('findQuestionBranch: имя ветки в тексте без ключа; ни ключа, ни ветки — база', async t => {
  const { opts } = await project(t);
  assert.deepEqual(await findQuestionBranch(opts, ['что в feature/WEB-2_x поменяли?'], []), { branch: 'feature/WEB-2_x', missingKey: null });
  assert.deepEqual(await findQuestionBranch(opts, ['где экран входа?'], []), { branch: null, missingKey: null });
});

test('findQuestionBranch: локальная незапушенная ветка не находится', async t => {
  const { code, opts } = await project(t);
  git(code, ['branch', 'feature/APP-3_local']);
  assert.deepEqual(await findQuestionBranch(opts, ['APP-3'], ['APP-3']), { branch: null, missingKey: 'APP-3' });
});

test('prepareBotCopy: база — отсоединённая копия рядом с проектом, без node_modules и незакоммиченного; обновляется', async t => {
  const { code, seed, opts } = await project(t);
  await mkdir(path.join(code, 'node_modules'));
  await writeFile(path.join(code, 'draft.ts'), 'черновик\n');
  const copy = await prepareBotCopy(opts, null);
  assert.equal(copy.folder, path.join(`${code}.bot`, 'base'));
  assert.equal(copy.ref, 'dev');
  assert.equal(copy.diffFile, null);
  assert.equal(copy.diffDir, null);
  assert.equal(git(copy.folder, ['rev-parse', '--abbrev-ref', 'HEAD']), 'HEAD');
  assert.equal(existsSync(path.join(copy.folder, 'node_modules')), false);
  assert.equal(existsSync(path.join(copy.folder, 'draft.ts')), false);
  await commitFile(seed, 'app.ts', 'base 2\n', '2026-12-06T10:00:00Z');
  git(seed, ['push', '-q', 'origin', 'dev']);
  const again = await prepareBotCopy(opts, null);
  assert.equal(again.folder, copy.folder);
  assert.equal(git(again.folder, ['rev-parse', 'HEAD']), git(seed, ['rev-parse', 'dev']));
});

test('prepareBotCopy: ветка — копия на origin/<ветка> и файл с разницей только этой ветки', async t => {
  const { code, seed, opts } = await project(t);
  const copy = await prepareBotCopy(opts, 'feature/WEB-2_x');
  assert.equal(copy.folder, path.join(`${code}.bot`, 'branches', 'WEB-2_x'));
  assert.equal(copy.ref, 'feature/WEB-2_x');
  assert.equal(git(copy.folder, ['rev-parse', 'HEAD']), git(seed, ['rev-parse', 'feature/WEB-2_x']));
  assert.equal(copy.diffDir, path.join(`${code}.bot`, 'diffs'));
  assert.equal(copy.diffFile, path.join(`${code}.bot`, 'diffs', 'WEB-2_x.diff'));
  const diff = await readFile(copy.diffFile ?? '', 'utf8');
  assert.ok(diff.includes('WEB-2_x.ts'));
  assert.ok(!diff.includes('APP-1'));
});

test('cleanBotCopies: старые и копии удалённых веток уходят; база, свежие и чужие worktree остаются', async t => {
  const { code, dir, opts } = await project(t);
  const now = new Date();
  const base = await prepareBotCopy(opts, null);
  const old = await prepareBotCopy(opts, 'feature/APP-1_one');
  const fresh = await prepareBotCopy(opts, 'feature/APP-1_two');
  const gone = await prepareBotCopy(opts, 'feature/WEB-2_x');
  const foreign = path.join(dir, 'foreign');
  git(code, ['worktree', 'add', '-q', '--detach', foreign, 'origin/dev']);
  const eightDaysAgo = new Date(now.getTime() - 8 * DAY_MS);
  await utimes(old.folder, eightDaysAgo, eightDaysAgo);
  await utimes(base.folder, eightDaysAgo, eightDaysAgo);
  git(path.join(dir, 'seed'), ['push', '-q', 'origin', '--delete', 'feature/WEB-2_x']);
  await cleanBotCopies({ ...opts, now: () => now });
  const listed = git(code, ['worktree', 'list', '--porcelain']);
  assert.ok(listed.includes(`worktree ${base.folder}\n`));
  assert.ok(listed.includes(`worktree ${fresh.folder}\n`));
  assert.ok(listed.includes(`worktree ${foreign}\n`));
  assert.ok(!listed.includes(`worktree ${old.folder}\n`));
  assert.ok(!listed.includes(`worktree ${gone.folder}\n`));
  assert.equal(existsSync(old.folder), false);
  assert.equal(existsSync(gone.diffFile ?? ''), false);
  assert.ok((await stat(fresh.folder)).isDirectory());
});

test('рабочие папки задач пользователя бот не трогает: другое имя, а занятая папка копии — ошибка без checkout', async t => {
  const { code, opts } = await project(t);
  const mine = `${code}-bot-APP-1_one`;
  git(code, ['worktree', 'add', '-q', '-b', 'mine', mine, 'origin/dev']);
  await writeFile(path.join(mine, 'draft.txt'), 'мой черновик');
  const copy = await prepareBotCopy(opts, 'feature/APP-1_one');
  assert.notEqual(copy.folder, mine);
  await cleanBotCopies({ ...opts, now: () => new Date(Date.now() + 30 * DAY_MS) });
  assert.equal(await readFile(path.join(mine, 'draft.txt'), 'utf8'), 'мой черновик');
  const taken = path.join(`${code}.bot`, 'branches', 'WEB-2_x');
  git(code, ['worktree', 'add', '-q', '-b', 'taken', taken, 'origin/dev']);
  await writeFile(path.join(taken, 'draft.txt'), 'тоже моё');
  await assert.rejects(prepareBotCopy(opts, 'feature/WEB-2_x'));
  assert.equal(git(taken, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'taken');
  assert.equal(await readFile(path.join(taken, 'draft.txt'), 'utf8'), 'тоже моё');
});

test('findQuestionBranch: имя ветки — целиком, короткое внутри длинного не считается', async t => {
  const { seed, opts } = await project(t);
  git(seed, ['push', '-q', 'origin', 'feature/APP-1_one:refs/heads/feature/APP-1']);
  assert.deepEqual(await findQuestionBranch(opts, ['что в feature/APP-1_one?'], []), { branch: 'feature/APP-1_one', missingKey: null });
  assert.deepEqual(await findQuestionBranch(opts, ['а в «feature/APP-1»?'], []), { branch: 'feature/APP-1', missingKey: null });
});

test('prepareBotCopy: имя ветки с дефисом в начале не становится флагом git', async t => {
  const { code, seed, opts } = await project(t);
  git(seed, ['update-ref', 'refs/heads/-x', 'feature/WEB-2_x']);
  git(seed, ['push', '-q', 'origin', 'refs/heads/-x:refs/heads/-x']);
  const copy = await prepareBotCopy({ ...opts, branchPrefix: '' }, '-x');
  assert.equal(git(copy.folder, ['rev-parse', 'HEAD']), git(code, ['rev-parse', 'origin/feature/WEB-2_x']));
});

/** git for Windows: worktree list prints C:/… with forward slashes; every other call only recorded */
function fakeWinGit(listed: string, calls: string[][]): NonNullable<BotCodeOptions['git']> {
  return async (cwd, args) => {
    calls.push([cwd, ...args]);
    return args[0] === 'worktree' && args[1] === 'list' ? listed : '';
  };
}

test('win: копия в выводе git worktree list в другой форме (регистр, \\, разделитель в конце) — та же папка, второй вопрос к ней не «занята»', async t => {
  const dir = await tempDir(t);
  const code = path.join(dir, 'app');
  const folder = path.join(`${code}.bot`, 'base');
  await mkdir(folder, { recursive: true });
  const calls: string[][] = [];
  const listed = `worktree ${code.toUpperCase()}\nHEAD 1\nbranch refs/heads/dev\n\nworktree ${folder.replaceAll('/', '\\').toUpperCase()}\\\nHEAD 1\ndetached\n`;
  const copy = await prepareBotCopy({ platform: 'win', codeRoot: code, base: 'dev', branchPrefix: 'feature/', git: fakeWinGit(listed, calls) }, null);
  assert.equal(copy.folder, folder);
  assert.deepEqual(calls.at(-1), [folder, 'checkout', '--quiet', '--force', '--detach', 'origin/dev']);
});

test('win: уборка находит копии веток в выводе git C:/… при пути проекта C:\\…', async t => {
  const calls: string[][] = [];
  const root = 'C:/Users/Тест Тестов/app';
  const listed = [
    `worktree ${root}\nHEAD 1\nbranch refs/heads/dev`,
    `worktree ${root}.bot/base\nHEAD 1\ndetached`,
    `worktree ${root}.bot/branches/WEB-2_x\nHEAD 1\ndetached`,
    `worktree ${root}.bot/branches/x/nested\nHEAD 1\ndetached`,
    `worktree C:/Users/Тест Тестов/other/branches/APP-1_one\nHEAD 1\ndetached`,
    '',
  ].join('\n\n');
  const lsRemote: BotCodeOptions['lsRemote'] = async () => '';
  await cleanBotCopies({ platform: 'win', codeRoot: 'C:\\Users\\Тест Тестов\\app', base: 'dev', branchPrefix: 'feature/', lsRemote, git: fakeWinGit(listed, calls) });
  const removed = calls.filter(call => call[1] === 'worktree' && call[2] === 'remove').map(call => call.at(-1));
  assert.deepEqual(removed, [`${root}.bot/branches/WEB-2_x`]);
});
