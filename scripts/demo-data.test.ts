import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AgentRun, Call } from '../shared/model.ts';
import { parseProfile } from '../shared/model.ts';
import { seedDemo, seedDemoCode } from './demo-data.ts';
import { readBotLog } from '../server/bot-log.ts';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-demo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('seedDemo fills every column and links only to invented hosts', async t => {
  const dir = await tempDir(t);
  const dataDir = path.join(dir, 'data');
  const profilePath = path.join(dir, 'profile.json');

  await seedDemo(dataDir, profilePath);

  parseProfile(JSON.parse(await readFile(profilePath, 'utf8')));
  const env = { ...process.env, WORKLOG_DATA_DIR: dataDir, WORKLOG_PROFILE: profilePath, WORKLOG_ENV_FILE: '/nonexistent', WORKLOG_JIRA: 'off' };
  const json = execFileSync(path.join(ROOT_DIR, 'bin', 'worklog'), ['state', '--json'], { env, encoding: 'utf8' });
  const state: { directions: { status: string; events: { text: string }[] }[]; todos: unknown[]; notes?: unknown[]; colleagues: unknown[]; calls: Call[]; agreements: unknown[]; runs: AgentRun[] } = JSON.parse(json);
  assert.deepEqual(new Set(state.directions.map(direction => direction.status)), new Set(['backlog', 'in_progress', 'waiting', 'in_review', 'testing', 'awaiting_release', 'parked', 'done']));
  assert.ok(state.todos.length >= 4);
  assert.equal(state.colleagues.length, 4);
  assert.equal(state.calls.length, 3);
  const series = state.calls.filter(call => call.title === 'Планёрка платежей').sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  assert.equal(series.length, 2);
  const [earlier, planning] = series;
  assert.ok(earlier.next.length > 0);
  assert.equal(planning.attended, false);
  assert.equal(planning.readAt, undefined);
  assert.deepEqual(planning.guests, ['Пётр Волков']);
  assert.deepEqual(planning.promises.map(p => p.doneAt !== undefined), [true, false]);
  for (const block of [planning.forMe, planning.topics, planning.outcomes, planning.open, planning.next]) assert.ok(block.length > 0);
  assert.ok(planning.topics.every(topic => topic.at !== undefined));
  const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
  if (ffmpeg) await access(planning.recording ?? '');
  assert.equal(planning.frames.length, ffmpeg ? 1 : 0);
  if (ffmpeg) await access(path.join(dataDir, 'calls', planning.id, planning.frames[0].file));
  assert.equal(state.agreements.length, 1);
  assert.deepEqual(
    state.runs.map(run => [run.integration, run.finishedAt !== undefined, run.failure]),
    [['transcribe-connect', true, 'нет ffmpeg - поставьте: brew install ffmpeg']],
  );
  assert.ok(state.directions.some(direction => direction.events.some(event => event.text.startsWith('@Марина Соколова'))));

  const hosts = new Set(Array.from(json.matchAll(/https:\/\/([^/"\s]+)/g), match => match[1]));
  for (const host of hosts) assert.match(host, /(^|\.)(example\.com|figma\.com)$/, host);
});

test('seedDemoCode makes a project on dev whose origin has the map branches and their MRs', async t => {
  const dir = await tempDir(t);
  const code = path.join(dir, 'code');

  await seedDemoCode(code);

  const git = (...args: string[]): string => execFileSync('git', ['-C', code, ...args], { encoding: 'utf8' }).trim();
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'dev');
  const remote = git('ls-remote', 'origin', 'refs/heads/feature/APP-101_WEB-102*', 'refs/merge-requests/*/head');
  for (const ref of ['refs/heads/feature/APP-101_WEB-102', 'refs/heads/feature/APP-101_WEB-102_widget', 'refs/heads/feature/APP-101_WEB-102_errors', 'refs/merge-requests/12/head', 'refs/merge-requests/14/head']) {
    assert.ok(remote.includes(`\t${ref}\n`) || remote.endsWith(`\t${ref}`), ref);
  }
  const heads = git('ls-remote', '--heads', 'origin');
  for (const name of ['WEB-110-cert', 'WEB-131_APP-130', 'release/WEB-131_APP-130']) assert.ok(heads.includes(`\trefs/heads/${name}`), name);
});

test('seedDemo пишет журнал бота: ответ по ветке, ответ по базе и отказ, ссылки на придуманный чат', async t => {
  const dir = await tempDir(t);
  const dataDir = path.join(dir, 'data');
  await seedDemo(dataDir, path.join(dir, 'profile.json'));
  const log = await readBotLog(dataDir);
  assert.equal(log.length, 3);
  assert.ok(log.some(entry => entry.branch !== null && entry.answer !== undefined));
  assert.ok(log.some(entry => entry.branch === null && entry.answer !== undefined));
  assert.ok(log.some(entry => entry.failure !== undefined));
  for (const entry of log) assert.ok(entry.link.startsWith('https://chat.example.com/'), entry.link);
});
