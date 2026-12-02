import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { listenerPid } from './server-process.ts';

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
