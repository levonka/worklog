import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AppBundleState } from '../shared/model.ts';
import { createApp } from './app.ts';
import type { AppBundleOptions, AppBundleProbes } from './app-bundle.ts';
import { APP_BUNDLE_ID, appBundleState, programAppBundle } from './app-bundle.ts';

const APP = '/Users/someone/Applications/Worklog.app';
const ROOT = '/Users/someone/worklog';

async function start(t: TestContext, appBundle: AppBundleOptions | undefined): Promise<string> {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'worklog-app-bundle-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const app = await createApp({ dataDir, port: 0, staticDir: path.join(dataDir, 'missing'), idleMs: 60_000, appBundle });
  t.after(() => app.close());
  return app.url;
}

function recorder(state: AppBundleState, buildError?: string): { options: AppBundleOptions; calls: string[] } {
  const calls: string[] = [];
  const options: AppBundleOptions = {
    state: async () => state,
    build: async () => {
      calls.push('build');
      if (buildError !== undefined) throw new Error(buildError);
    },
    open: async () => void calls.push('open'),
  };
  return { options, calls };
}

function open(base: string): Promise<Response> {
  return fetch(`${base}/api/app/open`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
}

async function errorText(response: Response): Promise<unknown> {
  const body: unknown = await response.json();
  return typeof body === 'object' && body !== null && 'error' in body ? body.error : body;
}

test('GET /api/app отдаёт состояние приложения', async t => {
  for (const state of ['ours', 'missing', 'other', 'no-swiftc'] as const) {
    const base = await start(t, recorder(state).options);
    assert.deepEqual(await (await fetch(`${base}/api/app`)).json(), { state });
  }
});

test('POST /api/app/open открывает собранное приложение', async t => {
  const { options, calls } = recorder('ours');
  const response = await open(await start(t, options));
  assert.equal(response.status, 204);
  assert.deepEqual(calls, ['open']);
});

test('POST /api/app/open сначала собирает приложение, которого нет', async t => {
  const { options, calls } = recorder('missing');
  const response = await open(await start(t, options));
  assert.equal(response.status, 204);
  assert.deepEqual(calls, ['build', 'open']);
});

test('POST /api/app/open: сбой сборки — текст скрипта, приложение не открывается', async t => {
  const { options, calls } = recorder('missing', 'error: сборка упала');
  const response = await open(await start(t, options));
  assert.equal(response.status, 500);
  assert.equal(await errorText(response), 'error: сборка упала');
  assert.deepEqual(calls, ['build']);
});

test('POST /api/app/open не трогает приложение другой папки и без swiftc отказывает', async t => {
  const other = recorder('other');
  const otherResponse = await open(await start(t, other.options));
  assert.equal(otherResponse.status, 409);
  assert.equal(await errorText(otherResponse), 'Worklog.app собрано из другой папки');
  assert.deepEqual(other.calls, []);

  const noSwiftc = recorder('no-swiftc');
  const noSwiftcResponse = await open(await start(t, noSwiftc.options));
  assert.equal(noSwiftcResponse.status, 409);
  assert.equal(await errorText(noSwiftcResponse), 'Нет swiftc: xcode-select --install');
  assert.deepEqual(noSwiftc.calls, []);
});

test('в программе GET /api/app прячет полосу, POST /api/app/open отвечает 409 и ничего не собирает', async t => {
  const base = await start(t, programAppBundle());
  assert.deepEqual(await (await fetch(`${base}/api/app`)).json(), { state: 'other' });
  const response = await open(base);
  assert.equal(response.status, 409);
  assert.equal(await errorText(response), 'Это и есть программа Worklog');
});

test('программа не запускает сборку и не открывает приложение, что бы ни просили', async () => {
  const bundle = programAppBundle();
  assert.equal(await bundle.state(), 'other');
  await assert.rejects(bundle.build());
  await assert.rejects(bundle.open());
});

test('без настройки приложения маршруты отвечают 503', async t => {
  const base = await start(t, undefined);
  assert.equal((await open(base)).status, 503);
});

function probes(plist: Record<string, string> | null, swiftc = true, exists = plist !== null): AppBundleProbes {
  return {
    readPlist: async (_app, key) => plist?.[key] ?? null,
    exists: async () => exists,
    hasSwiftc: async () => swiftc,
  };
}

test('appBundleState различает своё, чужое, приложение другой папки и отсутствие', async () => {
  assert.equal(await appBundleState(APP, ROOT, probes({ CFBundleIdentifier: APP_BUNDLE_ID, WorklogRoot: ROOT })), 'ours');
  assert.equal(await appBundleState(APP, ROOT, probes({ CFBundleIdentifier: APP_BUNDLE_ID, WorklogRoot: '/Users/someone/another' })), 'other');
  assert.equal(await appBundleState(APP, ROOT, probes({ CFBundleIdentifier: 'com.example.other' })), 'other');
  assert.equal(await appBundleState(APP, ROOT, probes({ CFBundleIdentifier: 'local.worklog.program', WorklogMode: 'program' })), 'other');
  assert.equal(await appBundleState(APP, ROOT, probes(null, true, true)), 'other');
  assert.equal(await appBundleState(APP, ROOT, probes(null)), 'missing');
  assert.equal(await appBundleState(APP, ROOT, probes(null, false)), 'no-swiftc');
});
