import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BuildCell, BuildJob } from '../shared/model.ts';
import { TEST_PROFILE } from '../shared/test-profile.ts';
import { createApp } from './app.ts';
import type { BuildRoutesOptions } from './build-routes.ts';
import type { Jenkins } from './jenkins.ts';

function recorder(): { jenkins: Jenkins; asked: BuildJob[][]; started: BuildJob[][] } {
  const asked: BuildJob[][] = [];
  const started: BuildJob[][] = [];
  const cell = (job: BuildJob, state: BuildCell['state']): BuildCell => ({ platform: job.platform, segment: job.segment, state });
  const jenkins: Jenkins = {
    states: async jobs => (asked.push([...jobs]), jobs.map(job => cell(job, 'success'))),
    start: async jobs => (started.push([...jobs]), jobs.map(job => cell(job, 'queued'))),
    whoAmI: async () => 'dev',
  };
  return { jenkins, asked, started };
}

async function start(t: TestContext, builds: BuildRoutesOptions | undefined): Promise<string> {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'worklog-builds-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const app = await createApp({ dataDir, port: 0, staticDir: path.join(dataDir, 'missing'), idleMs: 60_000, builds });
  t.after(() => app.close());
  return app.url;
}

function post(base: string, body: unknown): Promise<Response> {
  return fetch(`${base}/api/builds`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

test('GET /api/builds: сборки платформ ветки по шаблонам профиля', async t => {
  const { jenkins, asked } = recorder();
  const base = await start(t, { jenkins, profile: TEST_PROFILE });
  const answer = await fetch(`${base}/api/builds?branch=feature/APP-1&platform=App&platform=Web`);
  assert.equal(answer.status, 200);
  assert.deepEqual(await answer.json(), {
    cells: [
      { platform: 'App', segment: 'EU', state: 'success' },
      { platform: 'App', segment: 'US', state: 'success' },
    ],
  });
  assert.deepEqual(
    asked[0].map(job => job.url),
    ['https://ci.example.com/job/App/job/feature%252FAPP-1', 'https://ci.example.com/job/App-US/job/feature%252FAPP-1'],
  );
});

test('GET /api/builds: без Jenkins — пусто, странная ветка — 400', async t => {
  const off = await start(t, undefined);
  assert.deepEqual(await (await fetch(`${off}/api/builds?branch=feature/APP-1&platform=App`)).json(), { cells: [] });
  const base = await start(t, { jenkins: recorder().jenkins, profile: TEST_PROFILE });
  assert.equal((await fetch(`${base}/api/builds?branch=${encodeURIComponent('../x')}&platform=App`)).status, 400);
  assert.equal((await fetch(`${base}/api/builds?branch=${encodeURIComponent('a?b')}&platform=App`)).status, 400);
});

test('POST /api/builds: запускает только названные ячейки из профиля', async t => {
  const { jenkins, started } = recorder();
  const base = await start(t, { jenkins, profile: TEST_PROFILE });
  const answer = await post(base, { branch: 'feature/APP-1', cells: [{ platform: 'App', segment: 'US' }, { platform: 'App', segment: 'ZZ' }, { url: 'https://evil.example.com' }] });
  assert.equal(answer.status, 200);
  assert.deepEqual(await answer.json(), { cells: [{ platform: 'App', segment: 'US', state: 'queued' }] });
  assert.deepEqual(started, [[{ platform: 'App', segment: 'US', url: 'https://ci.example.com/job/App-US/job/feature%252FAPP-1' }]]);
  assert.equal((await post(base, { branch: 'feature/APP-1', cells: [{ platform: 'Web', segment: 'EU' }] })).status, 400);
  assert.equal(started.length, 1);
});

test('POST /api/builds: без Jenkins — 503', async t => {
  const base = await start(t, undefined);
  assert.equal((await post(base, { branch: 'feature/APP-1', cells: [{ platform: 'App', segment: 'EU' }] })).status, 503);
});
