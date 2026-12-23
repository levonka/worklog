import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { localDate, RUN_RESET_FAILURE } from '../shared/model.ts';
import type { AgentRun, BranchesState, Call, Direction, FocusData, Link, Note, Profile, QuickLink, QuickLinkGroup, Ticket, Todo, UpdateFacts, UpdateStatus, WorkEvent, WorklogState } from '../shared/model.ts';
import type { AgentConfig } from './agent-launch.ts';
import type { CodeConfig } from './code-files.ts';
import { createApp } from './app.ts';
import type { AppOptions } from './app.ts';
import { initDataRepo } from './data-git.ts';
import { png, writeFaviconsDb } from './favicons.fixture.ts';
import { Store } from './store.ts';
import { TEST_PROFILE } from '../shared/test-profile.ts';

const IDLE_MS = 60_000;

async function tempDir(t: TestContext, prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function startApp(t: TestContext, opts: { staticDir?: string; code?: CodeConfig; agent?: AgentConfig; dataDir?: string; profile?: Profile | null; recordings?: AppOptions['recordings'] } = {}): Promise<string> {
  const dataDir = opts.dataDir ?? (await tempDir(t, 'worklog-api-data-'));
  const staticDir = opts.staticDir ?? path.join(await tempDir(t, 'worklog-api-static-'), 'missing');
  const app = await createApp({ dataDir, port: 0, staticDir, idleMs: IDLE_MS, code: opts.code, agent: opts.agent, recordings: opts.recordings, profile: opts.profile === undefined ? TEST_PROFILE : opts.profile });
  t.after(() => app.close());
  return app.url;
}

async function call(base: string, method: string, route: string, body?: unknown): Promise<Response> {
  return fetch(base + route, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json<T>(response: Response): Promise<T> {
  return JSON.parse(await response.text());
}

async function createDirection(base: string, body: unknown): Promise<Direction> {
  const response = await call(base, 'POST', '/api/directions', body);
  assert.equal(response.status, 201);
  return json<Direction>(response);
}

test('health reports ok with no clients', async t => {
  const base = await startApp(t);
  const response = await call(base, 'GET', '/api/health');
  assert.equal(response.status, 200);
  assert.deepEqual(await json(response), { ok: true, clients: 0, windows: 0, version: null, pid: process.pid });
});

test('health names the version of the code the server runs', async t => {
  const dataDir = await tempDir(t, 'worklog-api-data-');
  const app = await createApp({ dataDir, port: 0, staticDir: path.join(dataDir, 'missing'), idleMs: IDLE_MS, contentVersion: '2026.12.20' });
  t.after(() => app.close());
  assert.deepEqual(await json(await call(app.url, 'GET', '/api/health')), { ok: true, clients: 0, windows: 0, version: '2026.12.20', pid: process.pid });
});

test('/api/health отдаёт pid', async t => {
  const base = await startApp(t);
  const body: unknown = await json(await call(base, 'GET', '/api/health'));
  assert.ok(typeof body === 'object' && body !== null && 'pid' in body);
  assert.equal(body.pid, process.pid);
});

test('created direction appears in state', async t => {
  const base = await startApp(t);
  const created = await createDirection(base, { title: 'Сео', tickets: ['app-7301'] });
  assert.equal(created.title, 'Сео');
  assert.equal(created.status, 'in_progress');
  assert.deepEqual(created.tickets.map(ticket => ticket.key), ['APP-7301']);

  const state = await json<WorklogState>(await call(base, 'GET', '/api/state'));
  assert.deepEqual(state.directions.map(d => d.id), [created.id]);
});

test('status change keeps waitingFor and records a system event', async t => {
  const base = await startApp(t);
  const created = await createDirection(base, { title: 'Сео' });
  const response = await call(base, 'POST', `/api/directions/${created.id}/status`, { status: 'waiting', waitingFor: 'девопсы' });
  assert.equal(response.status, 200);
  const updated = await json<Direction>(response);
  assert.equal(updated.status, 'waiting');
  assert.equal(updated.waitingFor, 'девопсы');
  assert.equal(updated.events.at(-1)?.text, 'Статус: Жду · девопсы');
});

test('unmark puts a waiting direction back to its stage', async t => {
  const base = await startApp(t);
  const created = await createDirection(base, { title: 'Сео', status: 'waiting', waitingFor: 'девопсы' });
  const response = await call(base, 'POST', `/api/directions/${created.id}/unmark`);
  assert.equal(response.status, 200);
  const updated = await json<Direction>(response);
  assert.equal(updated.status, 'in_progress');
  assert.equal(updated.waitingFor, undefined);
  assert.equal(updated.events.at(-1)?.text, 'Больше не жду: девопсы');
});

test('status refuses a stage of a Jira-led direction with 400', async t => {
  const dataDir = await tempDir(t, 'worklog-api-data-');
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  const created = await store.createDirection({ title: 'Сео', ticketKeys: ['APP-1'] });
  await store.applyJira([{ key: 'APP-1', status: 'In Review', segments: [] }], '2026-11-06T09:00:00.000Z');
  const base = await startApp(t, { dataDir });

  const response = await call(base, 'POST', `/api/directions/${created.id}/status`, { status: 'testing' });
  assert.equal(response.status, 400);
  assert.match((await json<{ error: string }>(response)).error, /берётся из Jira \(сейчас: В мерж реквесте\)/);
});

test('empty title is rejected with 400', async t => {
  const base = await startApp(t);
  const response = await call(base, 'POST', '/api/directions', { title: '' });
  assert.equal(response.status, 400);
  assert.equal(typeof (await json<{ error: string }>(response)).error, 'string');
});

test('wrong field types and unknown status are rejected with 400', async t => {
  const base = await startApp(t);
  assert.equal((await call(base, 'POST', '/api/directions', { title: 5 })).status, 400);
  assert.equal((await call(base, 'POST', '/api/directions', { title: 'x', status: 'nope' })).status, 400);
  assert.equal((await call(base, 'POST', '/api/directions', { title: 'x', tickets: 'APP-1' })).status, 400);
  const created = await createDirection(base, { title: 'x' });
  assert.equal((await call(base, 'POST', `/api/directions/${created.id}/status`, { status: 'nope' })).status, 400);
});

test('invalid json body is rejected with 400', async t => {
  const base = await startApp(t);
  const response = await fetch(`${base}/api/directions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{oops',
  });
  assert.equal(response.status, 400);
});

test('body without application/json content type is rejected with 415 and changes nothing', async t => {
  const base = await startApp(t);
  const plain = await fetch(`${base}/api/directions`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: JSON.stringify({ title: 'evil' }),
  });
  assert.equal(plain.status, 415);
  const noType = await fetch(`${base}/api/directions`, { method: 'POST', body: JSON.stringify({ title: 'evil' }) });
  assert.equal(noType.status, 415);
  const state = await json<WorklogState>(await call(base, 'GET', '/api/state'));
  assert.equal(state.directions.length, 0);
  const charset = await fetch(`${base}/api/directions`, {
    method: 'POST',
    headers: { 'content-type': 'Application/JSON; charset=utf-8' },
    body: JSON.stringify({ title: 'ok' }),
  });
  assert.equal(charset.status, 201);
});

function requestWithHost(base: string, host: string | undefined, route: string): Promise<number> {
  const { port } = new URL(base);
  return new Promise((resolve, reject) => {
    const headers = host === undefined ? {} : { host };
    const req = httpRequest({ host: '127.0.0.1', port, path: route, headers }, res => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

test('requests with a foreign Host header are rejected with 403', async t => {
  const base = await startApp(t);
  const { port } = new URL(base);
  assert.equal(await requestWithHost(base, `evil.example:${port}`, '/api/state'), 403);
  assert.equal(await requestWithHost(base, 'localhost', '/api/state'), 403);
  assert.equal(await requestWithHost(base, `localhost:${port}`, '/api/state'), 200);
  assert.equal(await requestWithHost(base, `127.0.0.1:${port}`, '/api/state'), 200);
});

function postWithOrigin(base: string, origin: string | undefined, route: string): Promise<number> {
  const { port } = new URL(base);
  return new Promise((resolve, reject) => {
    const headers = origin === undefined ? {} : { origin };
    const req = httpRequest({ host: '127.0.0.1', port, path: route, method: 'POST', headers }, res => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

test('a write without a body from a foreign page is rejected with 403', async t => {
  const base = await startApp(t);
  const { port } = new URL(base);
  assert.equal(await postWithOrigin(base, 'https://evil.example', '/api/undo'), 403);
  assert.equal(await postWithOrigin(base, 'null', '/api/undo'), 403);
  assert.equal(await postWithOrigin(base, `http://127.0.0.1:${port}`, '/api/undo'), 200);
  assert.equal(await postWithOrigin(base, `http://localhost:${port}`, '/api/undo'), 200);
  // the CLI and curl send no Origin
  assert.equal(await postWithOrigin(base, undefined, '/api/undo'), 200);
});

test('unknown direction id gives 404', async t => {
  const base = await startApp(t);
  const response = await call(base, 'POST', '/api/directions/nope/events', { text: 'привет' });
  assert.equal(response.status, 404);
  assert.equal(typeof (await json<{ error: string }>(response)).error, 'string');
  assert.equal((await call(base, 'DELETE', '/api/directions/nope')).status, 404);
});

test('unknown api route gives 404 json', async t => {
  const base = await startApp(t);
  const response = await call(base, 'GET', '/api/nothing');
  assert.equal(response.status, 404);
  assert.equal(typeof (await json<{ error: string }>(response)).error, 'string');
});

test('direction patch renames and clears waitingFor', async t => {
  const base = await startApp(t);
  const created = await createDirection(base, { title: 'Сео', status: 'waiting', waitingFor: 'девопсы' });
  const renamed = await json<Direction>(await call(base, 'PATCH', `/api/directions/${created.id}`, { title: 'SEO' }));
  assert.equal(renamed.title, 'SEO');
  assert.equal(renamed.waitingFor, 'девопсы');
  const cleared = await json<Direction>(await call(base, 'PATCH', `/api/directions/${created.id}`, { waitingFor: null }));
  assert.equal(cleared.waitingFor, undefined);
});

test('direction patch задаёт и сбрасывает ветку, некорректное имя — 400', async t => {
  const base = await startApp(t);
  const created = await createDirection(base, { title: 'Сео', tickets: ['APP-1'] });
  const named = await json<Direction>(await call(base, 'PATCH', `/api/directions/${created.id}`, { branch: 'WEB-1_APP-2' }));
  assert.equal(named.branch, 'WEB-1_APP-2');
  const reset = await json<Direction>(await call(base, 'PATCH', `/api/directions/${created.id}`, { branch: null }));
  assert.equal(reset.branch, undefined);
  assert.equal((await call(base, 'PATCH', `/api/directions/${created.id}`, { branch: 'a b' })).status, 400);
});

test('direction patch с некорректной веткой не меняет и название', async t => {
  const base = await startApp(t);
  const created = await createDirection(base, { title: 'Сео', tickets: ['APP-1'] });
  assert.equal((await call(base, 'PATCH', `/api/directions/${created.id}`, { title: 'SEO', branch: 'a b' })).status, 400);
  const state = await json<{ directions: Direction[] }>(await call(base, 'GET', '/api/state'));
  assert.equal(state.directions[0].title, 'Сео');
});

test('empty direction patch returns the direction unchanged, 404 for an unknown one', async t => {
  const base = await startApp(t);
  const created = await createDirection(base, { title: 'Сео' });
  const response = await call(base, 'PATCH', `/api/directions/${created.id}`, {});
  assert.equal(response.status, 200);
  assert.deepEqual(await json<Direction>(response), created);
  assert.equal((await call(base, 'PATCH', '/api/directions/nope', {})).status, 404);
});

test('todo patch with only done marks it done; directionId null unlinks it', async t => {
  const base = await startApp(t);
  const direction = await createDirection(base, { title: 'Сео' });
  const todo = await json<Todo>(await call(base, 'POST', '/api/todos', { text: 'Дело', directionId: direction.id }));
  const done = await json<Todo>(await call(base, 'PATCH', `/api/todos/${todo.id}`, { done: true }));
  assert.equal(done.done, true);
  assert.equal(done.text, 'Дело');
  const unlinked = await json<Todo>(await call(base, 'PATCH', `/api/todos/${todo.id}`, { directionId: null }));
  assert.equal('directionId' in unlinked, false);
  const state = await json<WorklogState>(await call(base, 'GET', '/api/state'));
  assert.deepEqual(state.directions[0].events, []);
});

test('todo link and time are set on create and cleared with null', async t => {
  const base = await startApp(t);
  const todo = await json<Todo>(await call(base, 'POST', '/api/todos', { text: 'Звонок', url: 'meet.example.com/f416', time: '12:00' }));
  assert.deepEqual([todo.url, todo.time], ['https://meet.example.com/f416', '12:00']);
  const cleared = await json<Todo>(await call(base, 'PATCH', `/api/todos/${todo.id}`, { url: null, time: null }));
  assert.equal('url' in cleared || 'time' in cleared, false);
  assert.equal((await call(base, 'PATCH', `/api/todos/${todo.id}`, { time: '7' })).status, 400);
});

test('a todo note is set and cleared through PATCH', async t => {
  const base = await startApp(t);
  const todo = await json<Todo>(await call(base, 'POST', '/api/todos', { text: 'Завести задачу на бэк' }));
  const noted = await json<Todo>(await call(base, 'PATCH', `/api/todos/${todo.id}`, { note: 'Аня скинула пример' }));
  assert.equal(noted.note, 'Аня скинула пример');
  const cleared = await json<Todo>(await call(base, 'PATCH', `/api/todos/${todo.id}`, { note: null }));
  assert.equal('note' in cleared, false);
});

test('a todo gets a repeat rule through PUT and loses it through DELETE', async t => {
  const base = await startApp(t);
  const todo = await json<Todo>(await call(base, 'POST', '/api/todos', { text: 'Разобрать почту' }));
  const repeated = await json<Todo>(await call(base, 'PUT', `/api/todos/${todo.id}/repeat`, { days: ['mon'] }));
  assert.equal(typeof repeated.repeatId, 'string');
  assert.equal((await call(base, 'PUT', `/api/todos/${todo.id}/repeat`, { days: [] })).status, 400);
  assert.equal((await call(base, 'PUT', `/api/todos/${todo.id}/repeat`, { days: ['xx'] })).status, 400);
  const plain = await json<Todo>(await call(base, 'DELETE', `/api/todos/${todo.id}/repeat`));
  assert.equal('repeatId' in plain, false);
  assert.equal((await call(base, 'PUT', '/api/todos/nope/repeat', { days: ['mon'] })).status, 404);
});

test('the focus changes through POST /api/focus and stays out of undo', async t => {
  const base = await startApp(t);
  const todo = await json<Todo>(await call(base, 'POST', '/api/todos', { text: 'Завести задачу на бэк' }));
  const focus = await json<FocusData>(await call(base, 'POST', '/api/focus', { action: 'start', todoId: todo.id }));
  assert.equal(focus.current?.phase, 'focus');
  assert.equal((await call(base, 'POST', '/api/focus', { action: 'zz' })).status, 400);
  assert.equal((await call(base, 'POST', '/api/focus', { action: 'resume' })).status, 400);

  // a done todo is current no more without a write to focus.json, so undoing it meets no conflict
  await call(base, 'PATCH', `/api/todos/${todo.id}`, { done: true });
  assert.equal((await call(base, 'POST', '/api/undo')).status, 200);
  const state = await json<WorklogState>(await call(base, 'GET', '/api/state'));
  assert.equal(state.todos[0].done, false);
  assert.equal(state.focus?.current?.todoId, todo.id);
});

async function focusData(t: TestContext, endsInMs: number): Promise<string> {
  const dataDir = await tempDir(t, 'worklog-api-data-');
  await mkdir(dataDir, { recursive: true });
  const todo: Todo = { id: 't1', text: 'Завести задачу на бэк', done: false, createdAt: new Date().toISOString() };
  await writeFile(path.join(dataDir, 'todos.json'), JSON.stringify([todo]));
  const endsAt = new Date(Date.now() + endsInMs).toISOString();
  await writeFile(path.join(dataDir, 'focus.json'), JSON.stringify({ current: { todoId: 't1', phase: 'focus', round: 1, endsAt }, counts: {}, day: localDate(new Date()), today: 0 }));
  return dataDir;
}

test('the server writes the end of a pomodoro by itself, with no window open', async t => {
  const dataDir = await focusData(t, 150);
  await startApp(t, { dataDir });
  await sleep(700);
  const focus: FocusData = JSON.parse(await readFile(path.join(dataDir, 'focus.json'), 'utf8'));
  assert.equal(focus.current?.phase, 'break');
  assert.deepEqual(focus.counts, { t1: 1 });
});

test('a phase end the server cannot write is tried again later, not in a loop', async t => {
  const dataDir = await focusData(t, -60_000);
  await mkdir(path.join(dataDir, 'directions'), { recursive: true });
  await writeFile(path.join(dataDir, 'directions', 'bad.json'), '{ broken');
  const errors = t.mock.method(console, 'error', () => undefined);
  await startApp(t, { dataDir });
  await sleep(500);
  assert.ok(errors.mock.callCount() <= 2, `${errors.mock.callCount()} errors`);
});

test('a path with a broken percent-encoding gives 400', async t => {
  const base = await startApp(t);
  assert.equal((await call(base, 'DELETE', '/api/directions/%E0%A4%A')).status, 400);
});

test('a broken data file gives 500 with the file named', async t => {
  const dataDir = await tempDir(t, 'worklog-api-data-');
  await mkdir(path.join(dataDir, 'directions'));
  await writeFile(path.join(dataDir, 'directions', 'abc.json'), '{');
  const app = await createApp({ dataDir, port: 0, staticDir: path.join(dataDir, 'missing'), idleMs: IDLE_MS });
  t.after(() => app.close());
  const response = await call(app.url, 'GET', '/api/state');
  assert.equal(response.status, 500);
  assert.match((await json<{ error: string }>(response)).error, /^Повреждён файл данных: .*abc\.json$/);
});

test('the server seeds the example into empty data on start when asked', async t => {
  const dataDir = await tempDir(t, 'worklog-api-data-');
  const app = await createApp({ dataDir, port: 0, staticDir: path.join(dataDir, 'missing'), idleMs: IDLE_MS, profile: TEST_PROFILE, seedExample: true });
  t.after(() => app.close());
  const state = await json<WorklogState>(await call(app.url, 'GET', '/api/state'));
  assert.deepEqual(state.directions.map(direction => direction.example), [true]);
});

test('the server snapshots the data once the day has no commit of its own', async t => {
  const dataDir = await tempDir(t, 'worklog-api-data-');
  await writeFile(path.join(dataDir, 'todos.json'), '[]');
  await initDataRepo(dataDir);
  const git = (env: NodeJS.ProcessEnv, ...args: string[]): string => execFileSync('git', ['-C', dataDir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  git({ GIT_COMMITTER_DATE: '2000-01-01T12:00:00' }, 'commit', '--quiet', '--amend', '--no-edit');
  await writeFile(path.join(dataDir, 'todos.json'), '[1]');

  const app = await createApp({ dataDir, port: 0, staticDir: path.join(dataDir, 'missing'), idleMs: IDLE_MS });
  t.after(() => app.close());

  const expected = `Снимок ${localDate(new Date())}`;
  for (let i = 0; i < 50 && git({}, 'log', '-1', '--format=%s').trim() !== expected; i++) await sleep(50);
  assert.equal(git({}, 'log', '-1', '--format=%s').trim(), expected);
});

test('GET /api/profile answers the profile the app was created with', async t => {
  const dataDir = await tempDir(t, 'worklog-api-data-');
  const app = await createApp({ dataDir, port: 0, staticDir: path.join(dataDir, 'missing'), idleMs: IDLE_MS, profile: TEST_PROFILE });
  t.after(() => app.close());
  assert.deepEqual(await json(await call(app.url, 'GET', '/api/profile')), { profile: TEST_PROFILE });
});

test('GET /api/profile answers null without a profile', async t => {
  const base = await startApp(t, { profile: null });
  assert.deepEqual(await json(await call(base, 'GET', '/api/profile')), { profile: null });
});

test('close finishes with a live client connected and refuses requests afterwards', async t => {
  const dataDir = await tempDir(t, 'worklog-api-data-');
  const app = await createApp({ dataDir, port: 0, staticDir: path.join(dataDir, 'missing'), idleMs: IDLE_MS });
  const live = await fetch(`${app.url}/api/live`);
  assert.equal(live.status, 200);
  await app.close();
  await live.body?.cancel().catch(() => undefined);
  await assert.rejects(fetch(`${app.url}/api/health`));
});

test('direction delete returns 204 and removes it', async t => {
  const base = await startApp(t);
  const created = await createDirection(base, { title: 'Сео' });
  const response = await call(base, 'DELETE', `/api/directions/${created.id}`);
  assert.equal(response.status, 204);
  const state = await json<WorklogState>(await call(base, 'GET', '/api/state'));
  assert.deepEqual(state.directions, []);
});

test('merge вливает направление в другое и отвечает им', async t => {
  const base = await startApp(t);
  const into = await createDirection(base, { title: 'Карта пунктов' });
  const from = await createDirection(base, { title: 'Ошибки карты' });
  const response = await call(base, 'POST', `/api/directions/${from.id}/merge`, { into: into.id });
  assert.equal(response.status, 200);
  const merged = await json<Direction>(response);
  assert.equal(merged.id, into.id);
  assert.equal(merged.events.at(-1)?.text, 'Объединено с «Ошибки карты»');
  const state = await json<WorklogState>(await call(base, 'GET', '/api/state'));
  assert.deepEqual(state.directions.map(d => d.id), [into.id]);
  assert.equal((await call(base, 'POST', `/api/directions/${into.id}/merge`, { into: into.id })).status, 400);
  assert.equal((await call(base, 'POST', `/api/directions/${into.id}/merge`, {})).status, 400);
});

test('manual event, tickets and links lifecycle', async t => {
  const base = await startApp(t);
  const created = await createDirection(base, { title: 'Сео' });
  const id = created.id;

  const eventResponse = await call(base, 'POST', `/api/directions/${id}/events`, { text: 'Созвонились' });
  assert.equal(eventResponse.status, 201);
  assert.equal((await json<WorkEvent>(eventResponse)).source, 'manual');

  const ticketResponse = await call(base, 'POST', `/api/directions/${id}/tickets`, { key: 'web-4410' });
  assert.equal(ticketResponse.status, 201);
  assert.equal((await json<Ticket>(ticketResponse)).key, 'WEB-4410');
  assert.equal((await call(base, 'DELETE', `/api/directions/${id}/tickets/WEB-4410`)).status, 204);

  const url = 'https://git.example.com/x/-/merge_requests/1?a=b&c=d';
  const linkResponse = await call(base, 'POST', `/api/directions/${id}/links`, { url, title: 'MR' });
  assert.equal(linkResponse.status, 201);
  assert.equal((await json<Link>(linkResponse)).kind, 'mr');
  assert.equal((await call(base, 'DELETE', `/api/directions/${id}/links?url=${encodeURIComponent(url)}`)).status, 204);

  const state = await json<WorklogState>(await call(base, 'GET', '/api/state'));
  const stored = state.directions[0];
  assert.equal(stored.events.length, 1);
  assert.deepEqual(stored.tickets, []);
  assert.deepEqual(stored.links, []);
});

test('todo create, patch, done, move and delete', async t => {
  const base = await startApp(t);
  const first = await json<Todo>(await call(base, 'POST', '/api/todos', { text: 'Первое' }));
  const second = await json<Todo>(await call(base, 'POST', '/api/todos', { text: 'Второе', requestedBy: 'Аня', due: '2026-11-10' }));
  assert.equal(second.requestedBy, 'Аня');

  const patched = await json<Todo>(await call(base, 'PATCH', `/api/todos/${first.id}`, { text: 'Первое!', done: true }));
  assert.equal(patched.text, 'Первое!');
  assert.equal(patched.done, true);

  let state = await json<WorklogState>(await call(base, 'GET', '/api/state'));
  assert.deepEqual(state.todos.map(todo => todo.id), [second.id, first.id]);

  const moved = await call(base, 'POST', `/api/todos/${first.id}/move`, { index: 0 });
  assert.equal(moved.status, 204);
  state = await json<WorklogState>(await call(base, 'GET', '/api/state'));
  assert.deepEqual(state.todos.map(todo => todo.id), [first.id, second.id]);

  assert.equal((await call(base, 'DELETE', `/api/todos/${first.id}`)).status, 204);
  assert.equal((await call(base, 'PATCH', `/api/todos/${first.id}`, { text: 'x' })).status, 404);
});

test('todo move with a non-integer index is rejected with 400', async t => {
  const base = await startApp(t);
  const todo = await json<Todo>(await call(base, 'POST', '/api/todos', { text: 'Дело' }));
  assert.equal((await call(base, 'POST', `/api/todos/${todo.id}/move`, { index: 'first' })).status, 400);
  assert.equal((await call(base, 'POST', `/api/todos/${todo.id}/move`, {})).status, 400);
});

test('link groups create and remove a link', async t => {
  const base = await startApp(t);
  const response = await call(base, 'POST', '/api/link-groups', { groupTitle: 'Рабочее', title: 'Jira', url: 'https://jira.example.com' });
  assert.equal(response.status, 201);
  const group = await json<QuickLinkGroup>(response);
  assert.equal(group.links.length, 1);

  const removal = await call(base, 'DELETE', `/api/link-groups/${group.id}/links?url=${encodeURIComponent('https://jira.example.com')}`);
  assert.equal(removal.status, 204);
  const state = await json<WorklogState>(await call(base, 'GET', '/api/state'));
  assert.deepEqual(state.linkGroups, [{ ...group, links: [] }]);
});

test('oversized body is rejected with 413', async t => {
  const base = await startApp(t);
  const response = await call(base, 'POST', '/api/directions', { title: 'x'.repeat(2 * 1024 * 1024) });
  assert.equal(response.status, 413);
});

async function staticFixture(t: TestContext): Promise<string> {
  const dir = await tempDir(t, 'worklog-api-static-');
  await mkdir(path.join(dir, 'assets'));
  await writeFile(path.join(dir, 'index.html'), '<!doctype html><title>Worklog</title>');
  await writeFile(path.join(dir, 'main.js'), 'console.log(1)');
  await writeFile(path.join(dir, 'assets', 'logo.svg'), '<svg/>');
  return dir;
}

test('spa fallback serves index.html for unknown paths', async t => {
  const base = await startApp(t, { staticDir: await staticFixture(t) });
  for (const route of ['/', '/board']) {
    const response = await call(base, 'GET', route);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/html/);
    assert.match(await response.text(), /<title>Worklog<\/title>/);
  }
});

test('static files are served with their content type', async t => {
  const base = await startApp(t, { staticDir: await staticFixture(t) });
  const script = await call(base, 'GET', '/main.js');
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type') ?? '', /^text\/javascript/);
  assert.equal(await script.text(), 'console.log(1)');
  const svg = await call(base, 'GET', '/assets/logo.svg');
  assert.match(svg.headers.get('content-type') ?? '', /^image\/svg\+xml/);
});

test('static serving does not escape staticDir', async t => {
  const parent = await tempDir(t, 'worklog-api-parent-');
  const staticDir = path.join(parent, 'public');
  await mkdir(staticDir);
  await writeFile(path.join(staticDir, 'index.html'), 'INDEX');
  await writeFile(path.join(parent, 'secret.txt'), 'SECRET');
  const base = await startApp(t, { staticDir });
  const response = await call(base, 'GET', '/..%2fsecret.txt');
  assert.equal(await response.text(), 'INDEX');
});

test('missing staticDir gives 503 with a build hint', async t => {
  const base = await startApp(t);
  const response = await call(base, 'GET', '/board');
  assert.equal(response.status, 503);
  assert.equal(await response.text(), 'Фронт не собран: npm run build');
});

test('undo and redo revert and repeat the last change made through the api', async t => {
  const base = await startApp(t);
  const created = await createDirection(base, { title: 'Сео' });
  await call(base, 'PATCH', `/api/directions/${created.id}`, { title: 'SEO' });

  const undone = await call(base, 'POST', '/api/undo');
  assert.equal(undone.status, 200);
  assert.deepEqual(await json(undone), { applied: true });
  let state = await json<WorklogState>(await call(base, 'GET', '/api/state'));
  assert.equal(state.directions[0].title, 'Сео');

  assert.deepEqual(await json(await call(base, 'POST', '/api/redo')), { applied: true });
  state = await json<WorklogState>(await call(base, 'GET', '/api/state'));
  assert.equal(state.directions[0].title, 'SEO');
});

test('PATCH /api/onboarding is not undone by POST /api/undo', async t => {
  const base = await startApp(t);
  const patched = await call(base, 'PATCH', '/api/onboarding', { tourClosed: true });
  assert.equal(patched.status, 200);
  assert.match((await json<{ tourClosedAt?: string }>(patched)).tourClosedAt ?? '', /^\d{4}-/);

  assert.deepEqual(await json(await call(base, 'POST', '/api/undo')), { applied: false });
  assert.ok((await json<WorklogState>(await call(base, 'GET', '/api/state'))).onboarding?.tourClosedAt);
  assert.equal((await call(base, 'PATCH', '/api/onboarding', { tourClosed: 'да' })).status, 400);

  const done = await call(base, 'PATCH', '/api/onboarding', { stepsDone: true });
  assert.equal(done.status, 200);
  assert.match((await json<{ stepsDoneAt?: string }>(done)).stepsDoneAt ?? '', /^\d{4}-/);
  assert.equal((await call(base, 'PATCH', '/api/onboarding', { stepsDone: 'yes' })).status, 400);

  const read = await call(base, 'PATCH', '/api/onboarding', { tabsRead: true });
  assert.equal(read.status, 200);
  assert.match((await json<{ tabsReadAt?: string }>(read)).tabsReadAt ?? '', /^\d{4}-/);
  assert.equal((await call(base, 'PATCH', '/api/onboarding', { tabsRead: 'yes' })).status, 400);

  const seen = await call(base, 'PATCH', '/api/onboarding', { whatsNewSeen: '2026-11-30' });
  assert.equal(seen.status, 200);
  assert.equal((await json<{ whatsNewSeen?: string }>(seen)).whatsNewSeen, '2026-11-30');
  assert.deepEqual(await json(await call(base, 'POST', '/api/undo')), { applied: false });
  assert.equal((await json<WorklogState>(await call(base, 'GET', '/api/state'))).onboarding?.whatsNewSeen, '2026-11-30');
  assert.equal((await call(base, 'PATCH', '/api/onboarding', { whatsNewSeen: ' ' })).status, 400);
  assert.equal((await call(base, 'PATCH', '/api/onboarding', { whatsNewSeen: 7 })).status, 400);
});

test('undo and redo with nothing to apply answer applied false', async t => {
  const base = await startApp(t);
  assert.deepEqual(await json(await call(base, 'POST', '/api/undo')), { applied: false });
  assert.deepEqual(await json(await call(base, 'POST', '/api/redo')), { applied: false });
});

test('undo of a change edited elsewhere since gives 409 and changes nothing', async t => {
  const dataDir = await tempDir(t, 'worklog-api-data-');
  const app = await createApp({ dataDir, port: 0, staticDir: path.join(dataDir, 'missing'), idleMs: IDLE_MS });
  t.after(() => app.close());
  const created = await createDirection(app.url, { title: 'Сео' });
  await new Store(dataDir).renameDirection(created.id, 'Из CLI');

  const response = await call(app.url, 'POST', '/api/undo');
  assert.equal(response.status, 409);
  assert.match((await json<{ error: string }>(response)).error, /Нельзя отменить/);
  const state = await json<WorklogState>(await call(app.url, 'GET', '/api/state'));
  assert.equal(state.directions[0].title, 'Из CLI');
});

async function startAppWithFavicons(t: TestContext): Promise<string> {
  const dir = await tempDir(t, 'worklog-api-chrome-');
  writeFaviconsDb(path.join(dir, 'Favicons'), [{ pages: ['https://jira.example.com/browse/APP-1'], bitmaps: [{ width: 32, data: png(7) }] }]);
  const app = await createApp({ dataDir: path.join(dir, 'data'), port: 0, staticDir: path.join(dir, 'missing'), idleMs: IDLE_MS, chromeProfileDir: dir });
  t.after(() => app.close());
  return app.url;
}

function faviconRoute(url: string): string {
  return `/api/favicon?url=${encodeURIComponent(url)}`;
}

test('favicon comes from Chrome’s icon cache as a same-origin-only png', async t => {
  const base = await startAppWithFavicons(t);
  const response = await fetch(base + faviconRoute('https://jira.example.com/browse/APP-1'), { headers: { 'sec-fetch-site': 'same-origin' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.match(response.headers.get('cache-control') ?? '', /max-age=\d+/);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), png(7));
});

test('favicon unknown to Chrome gives 404, as does every favicon without a Chrome profile', async t => {
  const base = await startAppWithFavicons(t);
  assert.equal((await fetch(base + faviconRoute('https://unknown.test/'))).status, 404);
  const bare = await startApp(t);
  assert.equal((await fetch(bare + faviconRoute('https://jira.example.com/browse/APP-1'))).status, 404);
});

test('favicon requests from other sites are refused', async t => {
  const base = await startAppWithFavicons(t);
  const response = await fetch(base + faviconRoute('https://jira.example.com/browse/APP-1'), { headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(response.status, 403);
});

test('favicon without a url gives 400', async t => {
  const base = await startAppWithFavicons(t);
  assert.equal((await fetch(base + '/api/favicon')).status, 400);
});

import { chmod } from 'node:fs/promises';

test('notes: create, patch, delete, with undo; bad links are refused', async t => {
  const base = await startApp(t);
  const dir = await createDirection(base, { title: 'US пуши' });
  const created = await call(base, 'POST', '/api/notes', { title: 'Общий origin', body: 'app.*', directionIds: [dir.id], files: [{ path: 'a.ts', line: 3 }], urls: [{ url: 'https://x.test/' }] });
  assert.equal(created.status, 201);
  const note = await json<Note>(created);
  assert.deepEqual(note.files, [{ path: 'a.ts', line: 3 }]);

  const patched = await json<Note>(await call(base, 'PATCH', `/api/notes/${note.id}`, { title: 'Origin', files: [] }));
  assert.equal(patched.title, 'Origin');
  assert.deepEqual(patched.files, []);
  assert.equal(patched.verifiedAt, undefined);
  const verified = await json<Note>(await call(base, 'PATCH', `/api/notes/${note.id}`, { verified: true }));
  assert.match(verified.verifiedAt ?? '', /^\d{4}-/);
  assert.equal((await call(base, 'POST', '/api/undo')).status, 200);
  assert.equal((await call(base, 'POST', '/api/undo')).status, 200);
  assert.equal((await json<WorklogState>(await call(base, 'GET', '/api/state'))).notes[0].title, 'Общий origin');

  assert.equal((await call(base, 'POST', '/api/notes', { title: 'x', files: [{ path: '/etc/passwd' }] })).status, 400);
  assert.equal((await call(base, 'POST', '/api/notes', { title: 'x', files: 'a.ts' })).status, 400);
  assert.equal((await json<Note>(await call(base, 'POST', '/api/notes', { title: 'Перед ревью', beforeStage: 'in_review' }))).beforeStage, 'in_review');
  assert.equal((await call(base, 'POST', '/api/notes', { title: 'x', beforeStage: 'in_progress' })).status, 400);
  assert.equal((await call(base, 'DELETE', `/api/notes/${note.id}`)).status, 204);
  assert.equal((await call(base, 'DELETE', `/api/notes/${note.id}`)).status, 404);
});

test('link descriptions are set and cleared through PATCH', async t => {
  const base = await startApp(t);
  const dir = await createDirection(base, { title: 'КЭДО' });
  await call(base, 'POST', `/api/directions/${dir.id}/links`, { url: 'https://docs.example.com/', description: 'Кадровые документы' });
  const link = await json<Link>(await call(base, 'PATCH', `/api/directions/${dir.id}/links`, { url: 'https://docs.example.com/', description: 'Отпуска' }));
  assert.equal(link.description, 'Отпуска');
  assert.equal((await call(base, 'PATCH', `/api/directions/${dir.id}/links`, { url: 'https://docs.example.com/' })).status, 400);

  const group = await json<QuickLinkGroup>(await call(base, 'POST', '/api/link-groups', { groupTitle: 'Корпоративное', title: 'КЭДО', url: 'https://docs.example.com/', description: 'Подписать' }));
  assert.equal(group.links[0].description, 'Подписать');
  const cleared = await json<QuickLink>(await call(base, 'PATCH', `/api/link-groups/${group.id}/links`, { url: 'https://docs.example.com/', description: null }));
  assert.equal('description' in cleared, false);
});

test('open-file runs the editor on the line and missing lists absent files', async t => {
  const root = await tempDir(t, 'worklog-api-code-');
  await mkdir(path.join(root, 'libs'));
  await writeFile(path.join(root, 'libs', 'a.ts'), '');
  const log = path.join(await tempDir(t, 'worklog-api-log-'), 'args');
  const bin = path.join(path.dirname(log), 'webstorm');
  await writeFile(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\n`);
  await chmod(bin, 0o755);
  const base = await startApp(t, { code: { root, editor: { name: 'jetbrains', bin }, platform: 'mac' } });

  assert.equal((await call(base, 'POST', '/api/open-file', { path: 'libs/a.ts', line: 7 })).status, 204);
  const expected = `--line\n7\n${path.join(root, 'libs', 'a.ts')}\n`;
  let args = '';
  // the editor's printf may be caught half-written: wait for the whole file
  for (let i = 0; i < 150 && args !== expected; i++) {
    await sleep(20);
    args = await readFile(log, 'utf8').catch(() => '');
  }
  assert.equal(args, expected);
  assert.equal((await call(base, 'POST', '/api/open-file', { path: 'libs/nope.ts' })).status, 404);
  assert.equal((await call(base, 'POST', '/api/open-file', { path: '../a.ts' })).status, 400);

  await call(base, 'POST', '/api/notes', { title: 'x', files: [{ path: 'libs/a.ts' }, { path: 'libs/gone.ts', line: 2 }, { path: 'libs' }] });
  assert.deepEqual(await json<{ missing: string[] }>(await call(base, 'GET', '/api/note-files/missing')), { missing: ['libs', 'libs/gone.ts'], openable: true });
});

test('open-file: на Windows путь с символом, опасным для cmd, — 400 с понятным текстом, редактор не запускается', async t => {
  const root = await tempDir(t, 'worklog-api-code-');
  for (const name of ['a&b.ts', '100%.ts', 'hi!.ts']) await writeFile(path.join(root, name), '');
  const base = await startApp(t, { code: { root, editor: { name: 'vscode', bin: 'C:\\Users\\Тест Тестов\\code.cmd' }, platform: 'win' } });
  for (const name of ['a&b.ts', '100%.ts', 'hi!.ts']) {
    const refused = await call(base, 'POST', '/api/open-file', { path: name });
    assert.equal(refused.status, 400, name);
    assert.match((await json<{ error: string }>(refused)).error, /Редактор не откроет этот файл: Недопустимый символ в аргументе для cmd/);
  }
});

test('open-file without a code config answers 503 and nothing is missing', async t => {
  const base = await startApp(t);
  assert.equal((await call(base, 'POST', '/api/open-file', { path: 'a.ts' })).status, 503);
  assert.deepEqual(await json<{ missing: string[] }>(await call(base, 'GET', '/api/note-files/missing')), { missing: [], openable: false });
});

test('open-file without an editor answers 503 while missing files are still found', async t => {
  const root = await tempDir(t, 'worklog-api-code-');
  const base = await startApp(t, { code: { root, editor: null, platform: 'mac' } });

  const refused = await call(base, 'POST', '/api/open-file', { path: 'a.ts' });
  assert.equal(refused.status, 503);
  assert.match((await json<{ error: string }>(refused)).error, /Редактор не выбран/);
  await call(base, 'POST', '/api/notes', { title: 'x', files: [{ path: 'gone.ts' }] });
  assert.deepEqual(await json<{ missing: string[] }>(await call(base, 'GET', '/api/note-files/missing')), { missing: ['gone.ts'], openable: false });
});

test('agent runs: launch opens Warp outside undo, finish is undoable, bad requests are 400', async t => {
  const tools = await tempDir(t, 'worklog-api-agent-');
  const calls = path.join(tools, 'calls');
  const openBin = path.join(tools, 'open');
  await writeFile(openBin, `#!/bin/sh\nprintf '%s\\n' "$@" >> '${calls}'\n`);
  await chmod(openBin, 0o755);
  const agent: AgentConfig = {
    runsDir: path.join(tools, 'runs'),
    codeRoot: tools,
    bins: { claude: 'claude' },
    defaultAgent: 'claude',
    platform: 'mac',
    terminal: 'warp',
    warpTabDir: path.join(tools, 'tabs'),
    openBin,
    osascriptBin: '/usr/bin/false',
    cliCommand: 'true',
    prepareWorktree: async () => tools,
  };
  const base = await startApp(t, { agent });
  const direction = await createDirection(base, { title: 'Сео', tickets: ['APP-7301'] });

  const launched = await call(base, 'POST', '/api/agent/runs', { template: 'execute', directionId: direction.id, include: ['tickets'], branch: 'feature/APP-7301' });
  assert.equal(launched.status, 201);
  const run = await json<AgentRun>(launched);
  assert.match(await readFile(calls, 'utf8'), new RegExp(`warp://tab_config/worklog-run-${run.id}`));
  assert.equal((await call(base, 'POST', '/api/undo')).status, 200);
  assert.equal((await json<WorklogState>(await call(base, 'GET', '/api/state'))).runs.length, 1);

  assert.equal((await call(base, 'POST', `/api/agent/runs/${run.id}/finish`)).status, 200);
  assert.ok((await json<WorklogState>(await call(base, 'GET', '/api/state'))).runs[0].finishedAt);
  await call(base, 'POST', '/api/undo');
  assert.equal((await json<WorklogState>(await call(base, 'GET', '/api/state'))).runs[0].finishedAt, undefined);

  assert.equal((await call(base, 'POST', '/api/agent/runs', { template: 'nope', directionId: direction.id, branch: 'dev' })).status, 400);
  assert.equal((await call(base, 'POST', '/api/agent/runs', { template: 'integration', integration: 'nope', branch: 'dev' })).status, 400);
  assert.equal((await call(base, 'POST', '/api/agent/runs', { template: 'execute', directionId: direction.id, include: ['secrets'], branch: 'dev' })).status, 400);
  assert.equal((await call(base, 'POST', '/api/agent/runs', { template: 'question', directionId: direction.id, branch: 'dev' })).status, 400);
  assert.equal((await call(base, 'POST', '/api/agent/runs', { template: 'execute', branch: 'dev' })).status, 400);
  assert.equal((await call(base, 'POST', '/api/agent/runs', { template: 'tabs', directionId: direction.id, branch: 'dev' })).status, 400);
  const tabs = await call(base, 'POST', '/api/agent/runs', { template: 'tabs', branch: 'dev' });
  assert.equal(tabs.status, 201);
  assert.match(await readFile(calls, 'utf8'), new RegExp(`worklog-run-${(await json<AgentRun>(tabs)).id}`));
  assert.equal((await call(base, 'POST', '/api/agent/runs/nope/finish')).status, 404);

  assert.equal((await call(base, 'POST', '/api/agent/runs', { template: 'integration', integration: 'jenkins-connect', branch: 'dev' })).status, 201);
  const stuck = await json<AgentRun>(await call(base, 'POST', '/api/agent/runs', { template: 'integration', integration: 'jira-repack', branch: 'dev' }));
  assert.equal((await call(base, 'POST', `/api/agent/runs/${stuck.id}/finish`, { reset: 'x' })).status, 400);
  assert.equal((await call(base, 'POST', `/api/agent/runs/${stuck.id}/finish`, { reset: true })).status, 200);
  assert.equal((await json<WorklogState>(await call(base, 'GET', '/api/state'))).runs.find(item => item.id === stuck.id)?.failure, RUN_RESET_FAILURE);
  assert.deepEqual(await json(await call(base, 'GET', '/api/agent/branch?name=feature/APP-7301')), { place: 'none' });
  assert.equal((await call(base, 'GET', '/api/agent/branch?name=a%20b')).status, 400);
});

test('GET /api/agent/launcher names the terminal and the folder', async t => {
  const tools = await tempDir(t, 'worklog-api-agent-');
  const agent: AgentConfig = { runsDir: path.join(tools, 'runs'), codeRoot: tools, bins: { claude: 'claude' }, defaultAgent: 'claude', platform: 'mac', terminal: 'iterm', warpTabDir: tools, openBin: '/usr/bin/false', osascriptBin: '/usr/bin/false', cliCommand: 'true', models: { claude: { model: 'opus' } }, home: tools };
  const base = await startApp(t, { agent });
  assert.deepEqual(await json(await call(base, 'GET', '/api/agent/launcher')), {
    terminal: 'iterm',
    codeRoot: tools,
    agents: ['claude'],
    defaultAgent: 'claude',
    models: [{ agent: 'claude', chosen: { model: 'opus' }, own: {} }],
  });
});

test('launcher lists installed agents and the default, shortening the home folder to ~', async t => {
  const agent: AgentConfig = { runsDir: '/tmp/runs', codeRoot: path.join(homedir(), 'Projects', 'app'), bins: { claude: 'claude', codex: 'codex' }, defaultAgent: 'codex', platform: 'mac', terminal: 'warp', warpTabDir: '/tmp', openBin: '/usr/bin/false', osascriptBin: '/usr/bin/false', cliCommand: 'true', home: '/nonexistent' };
  const base = await startApp(t, { agent });
  assert.deepEqual(await json(await call(base, 'GET', '/api/agent/launcher')), {
    terminal: 'warp',
    codeRoot: '~/Projects/app',
    agents: ['claude', 'codex'],
    defaultAgent: 'codex',
    models: [
      { agent: 'claude', chosen: {}, own: {} },
      { agent: 'codex', chosen: {}, own: {} },
    ],
  });
});

test('launching an agent that is not installed answers 400', async t => {
  const agent: AgentConfig = { runsDir: '/tmp/runs', codeRoot: '/tmp', bins: { claude: 'claude' }, defaultAgent: 'claude', platform: 'mac', terminal: 'warp', warpTabDir: '/tmp', openBin: '/usr/bin/false', osascriptBin: '/usr/bin/false', cliCommand: 'true' };
  const base = await startApp(t, { agent });
  const direction = await createDirection(base, { title: 'Сео' });
  const missing = await call(base, 'POST', '/api/agent/runs', { agent: 'codex', template: 'execute', directionId: direction.id, branch: 'dev' });
  assert.equal(missing.status, 400);
  assert.match(JSON.stringify(await json(missing)), /Агент не установлен: codex/);
  assert.equal((await call(base, 'POST', '/api/agent/runs', { agent: 'gpt', template: 'execute', directionId: direction.id, branch: 'dev' })).status, 400);
});

test('agent runs without an agent config answer 503', async t => {
  const base = await startApp(t);
  const direction = await createDirection(base, { title: 'Сео' });
  assert.equal((await call(base, 'POST', '/api/agent/runs', { template: 'execute', directionId: direction.id, branch: 'dev' })).status, 503);
  assert.equal((await call(base, 'GET', '/api/agent/branch?name=dev')).status, 503);
  assert.equal((await call(base, 'GET', '/api/agent/launcher')).status, 503);
});

// --- chat ---

test('GET /api/chat/directs: без чата — пусто; с чатом — личные переписки после опроса', async t => {
  const base = await startApp(t);
  assert.deepEqual(await json(await call(base, 'GET', '/api/chat/directs')), { origin: null, directs: [], checkedAt: null, error: null });
  const chatFetch = async (url: string) => ({
    status: 200,
    text: async () => JSON.stringify(url.includes('/me') ? { _id: 'u1', username: 'me' } : { ims: [{ _id: 'r1', usernames: ['me', 'olegs'], msgs: 3, lm: '2026-12-09T08:00:00.000Z' }], total: 1 }),
  });
  const app = await createApp({
    dataDir: await tempDir(t, 'worklog-api-data-'),
    port: 0,
    staticDir: path.join(await tempDir(t, 'worklog-api-static-'), 'missing'),
    idleMs: IDLE_MS,
    chat: { connect: async () => ({ space: { origin: 'https://chat.example.com', userId: 'u1', token: 't' }, fetch: chatFetch }), pollMs: 3_600_000 },
  });
  t.after(() => app.close());
  let body: { directs: unknown[] } = { directs: [] };
  for (let i = 0; i < 100 && body.directs.length === 0; i++) {
    body = await json(await call(app.url, 'GET', '/api/chat/directs'));
    if (body.directs.length === 0) await sleep(10);
  }
  assert.deepEqual(body.directs, [{ roomId: 'r1', login: 'olegs', messages: 3, lastAt: '2026-12-09T08:00:00.000Z' }]);
});

// --- Jira ---

test('GET /api/jira without jira options answers off', async t => {
  const base = await startApp(t);
  const response = await call(base, 'GET', '/api/jira');
  assert.equal(response.status, 200);
  assert.deepEqual(await json(response), { state: 'off', message: 'Jira не настроена', checkedAt: null, polling: false });
});

test('POST /api/jira/refresh polls and answers health, outside undo', async t => {
  const dataDir = await tempDir(t, 'worklog-api-data-');
  await new Store(dataDir).createDirection({ title: 'SEO', ticketKeys: ['APP-1'] });
  const app = await createApp({
    dataDir,
    port: 0,
    staticDir: path.join(await tempDir(t, 'worklog-api-static-'), 'missing'),
    idleMs: IDLE_MS,
    jira: { connect: async () => ({ search: async () => [{ key: 'APP-1', status: 'In QA', segments: ['EU'] }], mergeRequests: async () => [] }), pollMs: 3_600_000 },
  });
  t.after(() => app.close());

  const response = await call(app.url, 'POST', '/api/jira/refresh');
  assert.equal(response.status, 200);
  assert.equal((await json<{ state: string }>(response)).state, 'ok');
  const state = await json<WorklogState>(await call(app.url, 'GET', '/api/state'));
  assert.equal(state.directions[0].tickets[0].jira?.status, 'In QA');
  assert.deepEqual(await json(await call(app.url, 'POST', '/api/undo')), { applied: false });
});

test('POST /api/jira/refresh also scans the branches and links their merge requests', async t => {
  const dataDir = await tempDir(t, 'worklog-api-data-');
  const direction = await new Store(dataDir, { profile: TEST_PROFILE }).createDirection({ title: 'SEO', ticketKeys: ['APP-7301'] });
  let calls = 0;
  const app = await createApp({
    profile: TEST_PROFILE,
    dataDir,
    port: 0,
    staticDir: path.join(await tempDir(t, 'worklog-api-static-'), 'missing'),
    idleMs: IDLE_MS,
    branches: {
      codeRoot: await tempDir(t, 'worklog-api-code-'),
      pollMs: 3_600_000,
      lsRemote: async () => {
        calls++;
        return calls === 1 ? '' : 'abc\trefs/heads/feature/APP-7301\nabd\trefs/heads/feature/APP-7301_x\nabc\trefs/merge-requests/3015/head\n';
      },
    },
  });
  t.after(() => app.close());
  // the check at start finds nothing; let it finish before asking again
  while (calls === 0) await sleep(10);
  await sleep(50);

  assert.equal((await call(app.url, 'POST', '/api/jira/refresh')).status, 200);
  assert.equal(calls, 2);
  const state = await json<WorklogState>(await call(app.url, 'GET', '/api/state'));
  assert.equal(state.directions[0].links[0]?.title, 'MR !3015');
  const branches = await json<BranchesState>(await call(app.url, 'GET', '/api/branches'));
  assert.equal(branches.enabled, true);
  assert.deepEqual(branches.directions[direction.id], [{ name: 'feature/APP-7301', mr: 3015 }, { name: 'feature/APP-7301_x', mr: null }]);
});

test('without a code root the branches are off: empty state, checkout 503', async t => {
  const base = await startApp(t);

  assert.deepEqual(await json(await call(base, 'GET', '/api/branches')), { enabled: false, current: null, directions: {}, candidates: {} });
  assert.equal((await call(base, 'POST', '/api/branches/checkout', { branch: 'feature/APP-1' })).status, 503);
});

test('POST /api/branches/checkout refuses a branch no direction has with 400', async t => {
  const app = await createApp({
    profile: TEST_PROFILE,
    dataDir: await tempDir(t, 'worklog-api-data-'),
    port: 0,
    staticDir: path.join(await tempDir(t, 'worklog-api-static-'), 'missing'),
    idleMs: IDLE_MS,
    branches: { codeRoot: await tempDir(t, 'worklog-api-code-'), pollMs: 3_600_000, lsRemote: async () => '' },
  });
  t.after(() => app.close());

  const response = await call(app.url, 'POST', '/api/branches/checkout', { branch: 'feature/APP-1' });
  assert.equal(response.status, 400);
  assert.deepEqual(await json(response), { error: 'Ветка не из направлений: feature/APP-1' });
});

interface UpdateApp {
  base: string;
  runFile: string;
  launches: () => number;
  setFacts: (facts: () => Promise<UpdateFacts | null>) => void;
}

const BEHIND: UpdateFacts = { ahead: 0, behind: 1, dirty: false };

/** a server with the update by the button: facts and the launch are stand-ins, nothing reaches GitHub */
async function startUpdateApp(
  t: TestContext,
  facts: () => Promise<UpdateFacts | null>,
  extra: Partial<NonNullable<AppOptions['update']>> = {},
): Promise<UpdateApp> {
  const dir = await tempDir(t, 'worklog-api-update-');
  const runFile = path.join(dir, 'logs', 'update.json');
  let current = facts;
  let launches = 0;
  const update: AppOptions['update'] = {
    facts: () => current(),
    intervalMs: 60_000,
    version: 'abc1234',
    runFile,
    launch: () => {
      launches++;
      return 4242;
    },
    alive: () => true,
    ...extra,
  };
  const base = await startAppWith(t, dir, update);
  return { base, runFile, launches: () => launches, setFacts: next => (current = next) };
}

async function startAppWith(t: TestContext, dir: string, update: AppOptions['update']): Promise<string> {
  const app = await createApp({ dataDir: path.join(dir, 'data'), port: 0, staticDir: path.join(dir, 'missing'), idleMs: IDLE_MS, update });
  t.after(() => app.close());
  return app.url;
}

async function updateStatus(base: string): Promise<UpdateStatus> {
  return json<UpdateStatus>(await call(base, 'GET', '/api/update'));
}

async function waitForCheck(base: string, check: UpdateStatus['check']): Promise<void> {
  for (let i = 0; i < 100 && (await updateStatus(base)).check !== check; i++) await sleep(10);
  assert.equal((await updateStatus(base)).check, check);
}

async function errorOf(response: Response): Promise<[number, string]> {
  return [response.status, (await json<{ error: string }>(response)).error];
}

test('GET /api/update shows the check, the version and the last run', async t => {
  const app = await startUpdateApp(t, async () => BEHIND);
  await waitForCheck(app.base, 'available');
  assert.deepEqual(await updateStatus(app.base), { check: 'available', version: 'abc1234', run: null, page: null });

  const run = { phase: 'failed', startedAt: new Date().toISOString(), error: 'не удалось собрать окно' };
  await mkdir(path.dirname(app.runFile), { recursive: true });
  await writeFile(app.runFile, JSON.stringify(run));
  assert.deepEqual((await updateStatus(app.base)).run, run);
});

test('программа: статус new-shell несёт страницу выпуска, кнопка обновления работает', async t => {
  const manifest = {
    version: '2026.12.20',
    shellMin: '2026.12.10',
    content: { url: 'https://example.com/r/content.tgz', sha256: 'a'.repeat(64) },
    shells: {},
    page: 'https://example.com/r/latest',
  };
  const dir = await tempDir(t, 'worklog-api-release-');
  const runFile = path.join(dir, 'logs', 'update.json');
  let launches = 0;
  const base = await startAppWith(t, dir, {
    release: { latest: async () => manifest, content: '2026.12.01', shell: '2026.12.05' },
    intervalMs: 60_000,
    version: '2026.12.01',
    runFile,
    launch: () => void launches++,
  });
  await waitForCheck(base, 'new-shell');
  assert.deepEqual(await updateStatus(base), { check: 'new-shell', version: '2026.12.01', run: null, page: 'https://example.com/r/latest' });
  assert.equal((await call(base, 'POST', '/api/update')).status, 202);
  assert.equal(launches, 1);
});

test('программа: старая оболочка — кнопка запускает обновление, замена ждёт согласия окна', async t => {
  const dir = await tempDir(t, 'worklog-api-shell-');
  const runFile = path.join(dir, 'logs', 'update.json');
  const launches: (string | undefined)[] = [];
  const base = await startAppWith(t, dir, {
    release: {
      latest: async () => ({ version: '2026.12.20', shellMin: '2026.12.01', shell: '2026.12.20', content: { url: 'https://example.com/r/c.tgz', sha256: 'b'.repeat(64) }, shells: {}, page: 'https://example.com/r/latest' }),
      content: '2026.12.20',
      shell: '2026.12.05',
    },
    intervalMs: 60_000,
    version: '2026.12.20',
    runFile,
    launch: (_startedAt, step) => void launches.push(step),
  });
  await waitForCheck(base, 'shell');
  assert.equal((await updateStatus(base)).page, 'https://example.com/r/latest');
  assert.equal((await call(base, 'POST', '/api/update/shell')).status, 409);
  assert.equal((await call(base, 'POST', '/api/update')).status, 202);
  await writeFile(runFile, JSON.stringify({ phase: 'ready', startedAt: '2026-12-23T12:00:00.000Z', shell: true }));
  assert.equal((await call(base, 'POST', '/api/update/shell')).status, 202);
  // a second window agrees too: the program is already being replaced
  assert.equal((await call(base, 'POST', '/api/update/shell')).status, 409);
  assert.deepEqual(launches, [undefined, 'shell']);
});

test('программа: найдена новая версия — кнопка запускает обновление', async t => {
  const dir = await tempDir(t, 'worklog-api-release-');
  const runFile = path.join(dir, 'logs', 'update.json');
  let launches = 0;
  const base = await startAppWith(t, dir, {
    release: {
      latest: async () => ({ version: '2026.12.20', shellMin: '2026.12.01', content: { url: 'https://example.com/r/c.tgz', sha256: 'b'.repeat(64) }, shells: {}, page: 'https://example.com/r/latest' }),
      content: '2026.12.01',
      shell: '2026.12.05',
    },
    intervalMs: 60_000,
    version: '2026.12.01',
    runFile,
    launch: () => void launches++,
  });
  await waitForCheck(base, 'available');
  assert.equal((await call(base, 'POST', '/api/update')).status, 202);
  assert.equal(launches, 1);
  assert.equal(JSON.parse(await readFile(runFile, 'utf8')).phase, 'running');
});

test('программа: найденная новая версия — available без страницы', async t => {
  const dir = await tempDir(t, 'worklog-api-release-');
  const base = await startAppWith(t, dir, {
    release: {
      latest: async () => ({ version: '2026.12.20', shellMin: '2026.12.01', content: { url: 'https://example.com/r/c.tgz', sha256: 'b'.repeat(64) }, shells: {}, page: 'https://example.com/r/latest' }),
      content: '2026.12.01',
      shell: '2026.12.05',
    },
    intervalMs: 60_000,
    version: '2026.12.01',
    runFile: path.join(dir, 'logs', 'update.json'),
    launch: () => {},
  });
  await waitForCheck(base, 'available');
  assert.equal((await updateStatus(base)).page, null);
});

test('POST /api/update starts once and refuses a second click', async t => {
  const app = await startUpdateApp(t, async () => BEHIND);
  await waitForCheck(app.base, 'available');

  const answers = await Promise.all([call(app.base, 'POST', '/api/update'), call(app.base, 'POST', '/api/update')]);

  assert.deepEqual(answers.map(answer => answer.status).sort(), [202, 409]);
  assert.equal(app.launches(), 1);
  assert.equal((await updateStatus(app.base)).run?.phase, 'running');
  assert.deepEqual(await errorOf(await call(app.base, 'POST', '/api/update')), [409, 'Обновление уже идёт']);
});

test('POST /api/update stamps the start when the click arrives, not after asking GitHub', async t => {
  let clock = new Date('2026-11-13T09:00:00.000Z');
  const app = await startUpdateApp(t, async () => BEHIND, { now: () => clock });
  await waitForCheck(app.base, 'available');
  app.setFacts(async () => {
    clock = new Date('2026-11-13T09:00:05.000Z');
    return BEHIND;
  });

  const answer = await call(app.base, 'POST', '/api/update');

  assert.equal(answer.status, 202);
  assert.equal((await json<{ run: { startedAt: string } }>(answer)).run.startedAt, '2026-11-13T09:00:00.000Z');
});

test('POST /api/update refuses without a new version and with local changes', async t => {
  const none = await startUpdateApp(t, async () => null);
  await waitForCheck(none.base, 'none');
  assert.deepEqual(await errorOf(await call(none.base, 'POST', '/api/update')), [409, 'Новой версии нет']);

  const own = await startUpdateApp(t, async () => ({ ahead: 1, behind: 1, dirty: false }));
  await waitForCheck(own.base, 'local-changes');
  assert.deepEqual(await errorOf(await call(own.base, 'POST', '/api/update')), [409, 'В папке Worklog есть свои правки — обновите её через git']);
});

test('a running update older than 15 minutes reads as interrupted and can be started again', async t => {
  const app = await startUpdateApp(t, async () => BEHIND);
  await waitForCheck(app.base, 'available');
  const startedAt = new Date(Date.now() - 16 * 60_000).toISOString();
  await mkdir(path.dirname(app.runFile), { recursive: true });
  await writeFile(app.runFile, JSON.stringify({ phase: 'running', startedAt }));

  assert.deepEqual((await updateStatus(app.base)).run, { phase: 'failed', startedAt, error: 'обновление прервалось' });
  assert.equal((await call(app.base, 'POST', '/api/update')).status, 202);
});

test('DELETE /api/update/run clears a failed run', async t => {
  const app = await startUpdateApp(t, async () => BEHIND);
  await waitForCheck(app.base, 'available');
  assert.equal((await call(app.base, 'POST', '/api/update')).status, 202);

  assert.equal((await call(app.base, 'DELETE', '/api/update/run')).status, 204);
  assert.equal((await updateStatus(app.base)).run?.phase, 'running');

  await writeFile(app.runFile, JSON.stringify({ phase: 'failed', startedAt: new Date().toISOString(), error: 'не удалось скачать пакеты npm' }));
  assert.equal((await call(app.base, 'DELETE', '/api/update/run')).status, 204);
  assert.equal((await updateStatus(app.base)).run, null);
});

/** what a window's live stream has received so far */
async function liveStream(t: TestContext, base: string): Promise<() => string> {
  const stop = new AbortController();
  const response = await fetch(`${base}/api/live`, { signal: stop.signal });
  const reader = response.body?.getReader();
  assert.ok(reader);
  const decoder = new TextDecoder();
  let text = '';
  const reading = (async () => {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) text += decoder.decode(chunk.value);
  })().catch(() => undefined);
  t.after(async () => {
    stop.abort();
    await reading;
  });
  return () => text;
}

async function changeAfter(received: () => string, from: number): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    if (received().slice(from).includes('event: change')) return true;
    await sleep(20);
  }
  return false;
}

test('the windows hear when an update starts and when its run is cleared', async t => {
  const app = await startUpdateApp(t, async () => BEHIND);
  await waitForCheck(app.base, 'available');
  const received = await liveStream(t, app.base);
  await sleep(300);

  let from = received().length;
  assert.equal((await call(app.base, 'POST', '/api/update')).status, 202);
  assert.ok(await changeAfter(received, from), 'no change after the start');

  await writeFile(app.runFile, JSON.stringify({ phase: 'failed', startedAt: new Date().toISOString(), error: 'не удалось скачать пакеты npm' }));
  await sleep(300);
  from = received().length;
  assert.equal((await call(app.base, 'DELETE', '/api/update/run')).status, 204);
  assert.ok(await changeAfter(received, from), 'no change after the run is cleared');
});

test('a server started while an update still runs leaves the clone alone', async t => {
  const dir = await tempDir(t, 'worklog-api-update-busy-');
  const runFile = path.join(dir, 'logs', 'update.json');
  await mkdir(path.dirname(runFile), { recursive: true });
  await writeFile(runFile, JSON.stringify({ phase: 'running', startedAt: new Date().toISOString(), pid: process.pid }));
  let asked = 0;
  const base = await startAppWith(t, dir, {
    facts: async () => {
      asked++;
      return BEHIND;
    },
    intervalMs: 60_000,
    version: 'abc1234',
    runFile,
    launch: () => undefined,
  });

  await sleep(200);

  assert.equal(asked, 0);
  assert.equal((await updateStatus(base)).run?.phase, 'running');
});

test('POST /api/update/check checks now and reports the result', async t => {
  const app = await startUpdateApp(t, async () => null);
  await waitForCheck(app.base, 'none');

  app.setFacts(async () => BEHIND);
  const found = await json<{ result: string; status: UpdateStatus }>(await call(app.base, 'POST', '/api/update/check'));
  assert.equal(found.result, 'available');
  assert.equal(found.status.check, 'available');

  app.setFacts(async () => {
    throw new Error('нет сети');
  });
  const failed = await json<{ result: string; status: UpdateStatus }>(await call(app.base, 'POST', '/api/update/check'));
  assert.equal(failed.result, 'unreachable');
  assert.equal(failed.status.check, 'none');
});

test('POST /api/undo does not take back an update request', async t => {
  const app = await startUpdateApp(t, async () => BEHIND);
  await waitForCheck(app.base, 'available');
  assert.equal((await call(app.base, 'POST', '/api/update')).status, 202);

  assert.deepEqual(await json(await call(app.base, 'POST', '/api/undo')), { applied: false });
  assert.equal((await updateStatus(app.base)).run?.phase, 'running');
});

test('without update options the server answers none and 503', async t => {
  const base = await startApp(t);
  assert.deepEqual(await updateStatus(base), { check: 'none', version: null, run: null, page: null });
  assert.deepEqual(await errorOf(await call(base, 'POST', '/api/update')), [503, 'Обновление по кнопке выключено']);
  assert.equal((await call(base, 'POST', '/api/update/check')).status, 503);
  assert.equal((await call(base, 'DELETE', '/api/update/run')).status, 204);
});

test('POST /api/update asks GitHub again before starting', async t => {
  const app = await startUpdateApp(t, async () => BEHIND);
  await waitForCheck(app.base, 'available');

  app.setFacts(async () => ({ ahead: 0, behind: 1, dirty: true }));
  assert.deepEqual(await errorOf(await call(app.base, 'POST', '/api/update')), [409, 'В папке Worklog есть свои правки — обновите её через git']);
  app.setFacts(async () => {
    throw new Error('нет сети');
  });
  assert.deepEqual(await errorOf(await call(app.base, 'POST', '/api/update')), [409, 'Нет связи с GitHub — попробуйте позже']);
  assert.equal(app.launches(), 0);
});

test('a corrupt run file reads as no run and can be cleared', async t => {
  const app = await startUpdateApp(t, async () => BEHIND);
  await mkdir(path.dirname(app.runFile), { recursive: true });
  await writeFile(app.runFile, '{');

  assert.equal((await updateStatus(app.base)).run, null);
  assert.equal((await call(app.base, 'DELETE', '/api/update/run')).status, 204);
});

test('a running update is judged by its process: gone reads as interrupted, alive stays running however long', async t => {
  let alive = false;
  const app = await startUpdateApp(t, async () => BEHIND, { alive: () => alive });
  await mkdir(path.dirname(app.runFile), { recursive: true });
  const startedAt = new Date(Date.now() - 20 * 60_000).toISOString();
  await writeFile(app.runFile, JSON.stringify({ phase: 'running', startedAt, pid: 99 }));

  assert.equal((await updateStatus(app.base)).run?.phase, 'failed');
  alive = true;
  assert.deepEqual((await updateStatus(app.base)).run, { phase: 'running', startedAt, pid: 99 });
});

test('a launch that fails answers 500 and records nothing', async t => {
  const app = await startUpdateApp(t, async () => BEHIND, {
    launch: () => {
      throw new Error('нет node');
    },
  });
  await waitForCheck(app.base, 'available');

  assert.deepEqual(await errorOf(await call(app.base, 'POST', '/api/update')), [500, 'Не удалось запустить обновление']);
  assert.equal((await updateStatus(app.base)).run, null);
});

test('коллеги: создание, архив и отмена, ошибки', async t => {
  const base = await startApp(t);
  const created = await call(base, 'POST', '/api/colleagues', { name: 'Олег Смирнов', areas: ['бэк'], birthday: '03-14' });
  assert.equal(created.status, 201);
  const oleg = await json<{ id: string }>(created);
  const state = await json<{ colleagues: { id: string; name: string }[] }>(await call(base, 'GET', '/api/state'));
  assert.deepEqual(state.colleagues.map(c => c.name), ['Олег Смирнов']);
  const archived = await json<{ archivedAt?: string }>(await call(base, 'PATCH', `/api/colleagues/${oleg.id}`, { archived: true, team: null }));
  assert.ok(archived.archivedAt !== undefined);
  assert.equal((await call(base, 'POST', '/api/undo')).status, 200);
  const after = await json<{ colleagues: { archivedAt?: string }[] }>(await call(base, 'GET', '/api/state'));
  assert.equal(after.colleagues[0].archivedAt, undefined);
  assert.equal((await call(base, 'POST', '/api/colleagues', { name: 'Марина', birthday: '14.03' })).status, 400);
  assert.equal((await call(base, 'POST', '/api/agreements', { text: 'x', participantIds: [oleg.id] })).status, 201);
  assert.equal((await call(base, 'DELETE', '/api/calls/nope')).status, 404);
  assert.equal((await call(base, 'PATCH', '/api/calls/nope', { summary: 'x' })).status, 404);
});

test('состояние отдаёт созвоны без расшифровки, расшифровка — отдельно', async t => {
  const dataDir = await tempDir(t, 'worklog-api-calls-');
  const store = new Store(dataDir);
  const oleg = await store.createColleague({ name: 'Олег Смирнов' });
  const saved = await store.addCall({ startedAt: '2026-12-01T12:00:00Z', participantIds: [oleg.id], transcript: 'Олег: привет' });
  const base = await startApp(t, { dataDir });
  const state = await json<{ calls: { transcript: string; transcriptChars?: number }[] }>(await call(base, 'GET', '/api/state'));
  assert.equal(state.calls[0].transcript, '');
  assert.equal(state.calls[0].transcriptChars, 'Олег: привет'.length);
  const full = await json<{ transcript: string }>(await call(base, 'GET', `/api/calls/${saved.id}`));
  assert.equal(full.transcript, 'Олег: привет');
  assert.equal((await call(base, 'GET', '/api/calls/nope')).status, 404);
});

async function withCall(t: TestContext, recordings?: AppOptions['recordings']): Promise<{ base: string; store: Store; dataDir: string; id: string; oleg: string }> {
  const dataDir = await tempDir(t, 'worklog-api-calls-');
  const store = new Store(dataDir);
  const oleg = (await store.createColleague({ name: 'Олег Смирнов' })).id;
  const { id } = await store.addCall({ startedAt: '2026-12-01T12:00:00Z', participantIds: [oleg], attended: false, promises: [{ colleagueId: oleg, text: 'схема' }] });
  const base = await startApp(t, { dataDir, recordings });
  return { base, store, dataDir, id, oleg };
}

test('созвон: PATCH блоков, название снимается, неверная тема — 400', async t => {
  const { base, id, oleg } = await withCall(t);
  const patched = await json<Call>(await call(base, 'PATCH', `/api/calls/${id}`, {
    title: 'Планёрка', forMe: ['кэш'], topics: [{ title: 'Склад', at: 406, text: 'остатки' }], promises: [{ colleagueId: oleg, text: 'схема' }, { guest: 'Пётр', text: 'макет' }], open: ['кто'], next: ['бюджет'], attended: false,
  }));
  assert.equal(patched.title, 'Планёрка');
  assert.deepEqual(patched.topics, [{ title: 'Склад', at: 406, text: 'остатки' }]);
  assert.deepEqual(patched.promises.map(p => p.text), ['схема', 'макет']);
  assert.deepEqual((await json<Call>(await call(base, 'GET', `/api/calls/${id}`))).forMe, ['кэш']);
  assert.equal((await json<Call>(await call(base, 'PATCH', `/api/calls/${id}`, { title: null }))).title, undefined);
  assert.equal((await call(base, 'PATCH', `/api/calls/${id}`, { topics: [{ text: 'x' }] })).status, 400);
  assert.equal((await call(base, 'PATCH', `/api/calls/${id}`, { promises: [{ text: 'x' }] })).status, 400);
});

test('созвон: ответы правки, прочитано и обещания — без расшифровки', async t => {
  const { base, store, id } = await withCall(t);
  await store.updateCall(id, { transcript: '[00:00:01] привет' });
  const patched = await json<Call>(await call(base, 'PATCH', `/api/calls/${id}`, { title: 'Планёрка' }));
  const read = await json<Call>(await call(base, 'POST', `/api/calls/${id}/read`, { read: true }));
  const done = await json<Call>(await call(base, 'POST', `/api/calls/${id}/promises/${read.promises[0].id}`, { done: true }));
  for (const answer of [patched, read, done]) {
    assert.equal(answer.transcript, '');
    assert.equal(answer.transcriptChars, '[00:00:01] привет'.length);
  }
});

test('созвон: прочитано с отменой, обещание выполнено', async t => {
  const { base, store, id } = await withCall(t);
  const read = await json<Call>(await call(base, 'POST', `/api/calls/${id}/read`, { read: true }));
  assert.ok(read.readAt !== undefined);
  assert.equal((await call(base, 'POST', '/api/undo')).status, 200);
  assert.equal((await store.read()).calls[0].readAt, undefined);
  const promiseId = read.promises[0].id;
  assert.ok((await json<Call>(await call(base, 'POST', `/api/calls/${id}/promises/${promiseId}`, { done: true }))).promises[0].doneAt !== undefined);
  assert.equal((await call(base, 'POST', `/api/calls/${id}/promises/nope`, { done: true })).status, 404);
  const attended = await store.addCall({ startedAt: '2026-12-01T12:00:00Z', participantIds: [], guests: ['Пётр'] });
  assert.equal((await call(base, 'POST', `/api/calls/${attended.id}/read`, { read: true })).status, 400);
});

test('созвон: запись открывается, переехавшая — 404 с путём, без настройки — 503', async t => {
  const opened: string[] = [];
  const { base, store, dataDir, id } = await withCall(t, { open: async file => void opened.push(file) });
  assert.equal((await call(base, 'POST', `/api/calls/${id}/recording`)).status, 404);
  const video = path.join(dataDir, 'call.mov');
  await writeFile(video, '');
  await store.updateCall(id, { recording: video });
  assert.equal((await call(base, 'POST', `/api/calls/${id}/recording`)).status, 204);
  assert.deepEqual(opened, [video]);
  await store.updateCall(id, { recording: `${video}.moved` });
  const moved = await call(base, 'POST', `/api/calls/${id}/recording`);
  assert.equal(moved.status, 404);
  assert.match((await json<{ error: string }>(moved)).error, /Файл записи не найден: .*call\.mov\.moved/);
  await store.updateCall(id, { recording: 'https://talk.example.com/recordings/AbC123xyz' });
  assert.equal((await call(base, 'POST', `/api/calls/${id}/recording`)).status, 204);
  assert.equal(opened.at(-1), 'https://talk.example.com/recordings/AbC123xyz');
  const off = await withCall(t);
  await off.store.updateCall(off.id, { recording: video });
  assert.equal((await call(off.base, 'POST', `/api/calls/${off.id}/recording`)).status, 503);
});

test('кадр созвона: отдаётся картинкой, чужие имена и пропавший файл — 404', async t => {
  const { base, store, id } = await withCall(t);
  const dir = store.callFramesDir(id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'abc.jpg'), 'jpeg-bytes');
  await writeFile(path.join(dir, 'other.jpg'), 'x');
  await store.updateCall(id, { frames: [{ file: 'abc.jpg', caption: 'схема' }] });
  const ok = await call(base, 'GET', `/api/call-frame?call=${id}&file=abc.jpg`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'image/jpeg');
  assert.equal(await ok.text(), 'jpeg-bytes');
  for (const file of ['..', 'x.png', 'other.jpg', '..%2Fx.jpg']) {
    assert.equal((await call(base, 'GET', `/api/call-frame?call=${id}&file=${file}`)).status, 404, file);
  }
  assert.equal((await call(base, 'GET', `/api/call-frame?call=..&file=abc.jpg`)).status, 404);
  await rm(path.join(dir, 'abc.jpg'));
  assert.equal((await call(base, 'GET', `/api/call-frame?call=${id}&file=abc.jpg`)).status, 404);
});

test('поиск по расшифровкам: id и фрагмент вокруг слова', async t => {
  const { base, store, id } = await withCall(t);
  await store.updateCall(id, { transcript: `[00:00:01] ${'вступление '.repeat(10)}говорили про новогодние Ёлки и гирлянды` });
  const hits = await json<{ id: string; snippet: string }[]>(await call(base, 'GET', '/api/call-search?q=ёлки'));
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, id);
  assert.match(hits[0].snippet, /^….*Ёлки и гирлянды$/);
  assert.ok(hits[0].snippet.length <= 90);
  assert.deepEqual(await json(await call(base, 'GET', '/api/call-search?q=')), []);
});

test('поиск палитры: слова порознь, часть в названии, часть в расшифровке', async t => {
  const { base, store, id } = await withCall(t);
  await store.updateCall(id, { title: 'Планёрка', transcript: '[00:00:01] говорили про ёлки' });
  const search = async (query: string): Promise<{ id: string; snippet: string }[]> => json(await call(base, 'GET', `/api/call-search?${query}`));
  assert.deepEqual(await search('q=елки планерка&words=1'), [{ id, snippet: 'говорили про ёлки' }]);
  assert.deepEqual(await search('q=елки планерка'), []);
});


test('a todo «в день» is set on create and switched through PATCH', async t => {
  const base = await startApp(t);
  const todo = await json<Todo>(await call(base, 'POST', '/api/todos', { text: 'Продлить пропуск', due: '2030-01-07', onDay: true }));
  assert.equal(todo.onDay, true);
  const deadline = await json<Todo>(await call(base, 'PATCH', `/api/todos/${todo.id}`, { onDay: false }));
  assert.equal('onDay' in deadline, false);
  assert.equal((await json<Todo>(await call(base, 'PATCH', `/api/todos/${todo.id}`, { onDay: true }))).onDay, true);
});

test('бот: без опции — 503', async t => {
  const base = await startApp(t);
  assert.equal((await call(base, 'GET', '/api/bot')).status, 503);
  assert.equal((await call(base, 'POST', '/api/bot', { on: true })).status, 503);
});
