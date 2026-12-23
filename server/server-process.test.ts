import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { healthy, listenerPid, liveNode, stopOwnServer, windowConnected } from './server-process.ts';
import { runtimeNode } from './program-links.ts';
import type { Platform } from './platform.ts';

test('listenerPid finds whoever listens on the port and nobody on a free one', async () => {
  const server = http.createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  const { port } = address satisfies AddressInfo;
  assert.equal(await listenerPid(port), process.pid);
  await new Promise<void>(resolve => server.close(() => resolve()));
  assert.equal(await listenerPid(port), null);
});

/** a Worklog stand-in: /api/health names `version` (none: an older server that does not say), / answers 200 */
async function fakeServer(t: TestContext, version?: string, counts: object = {}): Promise<number> {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/health') res.end(JSON.stringify({ ok: true, clients: 0, ...counts, ...(version === undefined ? {} : { version }) }));
    else res.end('<!doctype html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  return (address satisfies AddressInfo).port;
}

test('healthy: с версией засчитывается только сервер этой версии', async t => {
  const port = await fakeServer(t, '2026.12.20');
  assert.equal(await healthy(port, 0, '2026.12.20'), true);
  assert.equal(await healthy(port, 0, '2026.12.10'), false);
  assert.equal(await healthy(port, 0), true);
});

test('healthy: прежний сервер, не называющий версию, за новую не сходит; клону версия не нужна', async t => {
  const port = await fakeServer(t);
  assert.equal(await healthy(port, 0, '2026.12.20'), false);
  assert.equal(await healthy(port, 0), true);
});

async function runtimeHome(t: TestContext, shellVersions: string[], platform: Platform = 'mac'): Promise<string> {
  const home = await mkdtemp(path.join(tmpdir(), 'worklog-live-node-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  for (const version of shellVersions) {
    const node = runtimeNode(home, version, platform);
    await mkdir(path.dirname(node), { recursive: true });
    await writeFile(node, '');
  }
  return home;
}

test('liveNode: файл execPath есть — он и остаётся', async t => {
  const home = await runtimeHome(t, ['2026.12.10']);
  const logs: string[] = [];
  assert.equal(liveNode(process.execPath, home, 'mac', message => void logs.push(message)), process.execPath);
  assert.deepEqual(logs, []);
});

test('liveNode: клон (home = null) всегда возвращает execPath', () => {
  assert.equal(liveNode('/нет/такого/node', null, 'mac', () => {}), '/нет/такого/node');
});

test('liveNode: execPath удалён — копия Node из runtime', async t => {
  const home = await runtimeHome(t, ['2026.12.10']);
  assert.equal(liveNode(path.join(home, 'runtime', 'node-0.0.1', 'bin', 'node'), home, 'mac', () => {}), runtimeNode(home, '2026.12.10', 'mac'));
});

test('liveNode: копий несколько — берётся новейшая', async t => {
  const home = await runtimeHome(t, ['2026.12.10', '2026.12.20', '2026.12.15']);
  assert.equal(liveNode(path.join(home, 'gone'), home, 'mac', () => {}), runtimeNode(home, '2026.12.20', 'mac'));
});

test('liveNode: пустая или недозаписанная копия не берётся', async t => {
  const home = await runtimeHome(t, ['2026.12.10']);
  await mkdir(path.join(home, 'runtime', '.node-2026.12.20.tmp-1-ab', 'bin'), { recursive: true });
  await mkdir(path.join(home, 'runtime', 'node-2026.12.30'), { recursive: true });
  assert.equal(liveNode(path.join(home, 'gone'), home, 'mac', () => {}), runtimeNode(home, '2026.12.10', 'mac'));
});

test('liveNode: копии нет нигде — execPath и строка в лог', async t => {
  const home = await runtimeHome(t, []);
  const logs: string[] = [];
  const gone = path.join(home, 'gone');
  assert.equal(liveNode(gone, home, 'mac', message => void logs.push(message)), gone);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /gone/);
});

test('liveNode на Windows: execPath удалён — копия node.exe из runtime, копия по маковской раскладке не берётся', async t => {
  const home = await runtimeHome(t, ['2026.12.10'], 'win');
  const mac = runtimeNode(home, '2026.12.20', 'mac');
  await mkdir(path.dirname(mac), { recursive: true });
  await writeFile(mac, '');
  assert.equal(liveNode(path.join(home, 'gone'), home, 'win', () => {}), runtimeNode(home, '2026.12.10', 'win'));
  assert.equal(liveNode(path.join(home, 'gone'), home, 'mac', () => {}), mac);
});

test('окно программы открыто — только когда подключилось оно, а не вкладка браузера', async t => {
  assert.equal(await windowConnected(await fakeServer(t, '2026.12.25', { clients: 1, windows: 0 }), 0), false);
  assert.equal(await windowConnected(await fakeServer(t, '2026.12.25', { clients: 1, windows: 1 }), 0), true);
});

test('порт заняла другая программа — она не останавливается', async t => {
  // the version is what the program's own server tells; the stand-in lives in this very process, so a signal would end the test
  const port = await fakeServer(t);
  await assert.rejects(stopOwnServer(port, 999_999), /другая программа/);
});
