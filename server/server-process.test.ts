import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { healthy, listenerPid } from './server-process.ts';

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
async function fakeServer(t: TestContext, version?: string): Promise<number> {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/health') res.end(JSON.stringify({ ok: true, clients: 0, ...(version === undefined ? {} : { version }) }));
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
