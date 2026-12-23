import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer, get } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const START_SCRIPT = path.join(ROOT_DIR, 'scripts', 'start.sh');
const SERVE_SCRIPT = path.join(ROOT_DIR, 'scripts', 'serve.sh');
const USER_PORT = 4317;
const PROCESS_TIMEOUT_MS = 15_000;
const SERVER_START_MS = 5_000;

// stand-ins for the macOS commands: they only log their arguments, so no Chrome window or Automation prompt appears
const STUBS = {
  open: `#!/bin/sh
printf 'open %s\\n' "$*" >> "$STUB_LOG"
`,
  osascript: `#!/bin/sh
printf 'osascript %s\\n' "$*" >> "$STUB_LOG"
printf '%s\\n' "$OSASCRIPT_RESULT"
exit "\${OSASCRIPT_EXIT:-0}"
`,
};

interface Sandbox {
  port: number;
  env: NodeJS.ProcessEnv;
  calls(command: string): Promise<string[]>;
  // run before the temp dirs are removed, last added first
  cleanups: (() => Promise<void>)[];
}

async function freePort(): Promise<number> {
  for (;;) {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    server.close();
    await once(server, 'close');
    if (typeof address === 'object' && address !== null && address.port !== USER_PORT) return address.port;
  }
}

async function sandbox(t: TestContext): Promise<Sandbox> {
  const stubDir = await mkdtemp(path.join(tmpdir(), 'worklog-stubs-'));
  const dataDir = await mkdtemp(path.join(tmpdir(), 'worklog-start-'));
  const cleanups: (() => Promise<void>)[] = [];
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await rm(stubDir, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  });
  const log = path.join(stubDir, 'calls.log');
  await writeFile(log, '');
  for (const [name, body] of Object.entries(STUBS)) {
    await writeFile(path.join(stubDir, name), body);
    await chmod(path.join(stubDir, name), 0o755);
  }
  const port = await freePort();
  return {
    port,
    env: {
      ...process.env,
      PATH: `${stubDir}:${process.env.PATH ?? ''}`,
      // no user zsh startup files: they could put the real commands before the stubs
      ZDOTDIR: stubDir,
      STUB_LOG: log,
      WORKLOG_DATA_DIR: dataDir,
      WORKLOG_PORT: String(port),
      WORKLOG_IDLE_MS: '3000',
      WORKLOG_NODE: process.execPath,
      // never the real Jira or GitLab: no certificate and no repository there
      WORKLOG_JIRA_P12: path.join(dataDir, 'missing.p12'),
      WORKLOG_UPDATE_CHECK: 'off',
      WORKLOG_PROFILE: path.join(dataDir, 'missing-profile.json'),
      WORKLOG_ENV_FILE: path.join(dataDir, 'missing-env'),
      WORKLOG_CODE_ROOT: path.join(dataDir, 'missing-code'),
    },
    calls: async command => (await readFile(log, 'utf8')).split('\n').filter(line => line.startsWith(`${command} `)),
    cleanups,
  };
}

/** the health answer without the server's pid, which the test cannot know */
async function healthOf(port: number): Promise<unknown> {
  const body: unknown = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
  if (typeof body !== 'object' || body === null) return body;
  return Object.fromEntries(Object.entries(body).filter(([key, value]) => key !== 'pid' || typeof value !== 'number'));
}

async function startServer(box: Sandbox): Promise<void> {
  const child = spawn(process.execPath, ['server/main.ts'], { cwd: ROOT_DIR, env: box.env, stdio: 'ignore' });
  const exited = once(child, 'exit');
  box.cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  });
  const deadline = Date.now() + SERVER_START_MS;
  for (;;) {
    try {
      await healthOf(box.port);
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await sleep(50);
    }
  }
}

// what an open Worklog window holds: one live stream, requested as the page at localhost does
async function connectWindow(box: Sandbox): Promise<void> {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const request = get({ host: '127.0.0.1', port: box.port, path: '/api/live', headers: { host: `localhost:${box.port}` } }, resolve);
    // destroying the request at cleanup resets the stream; the promise has settled by then
    request.on('error', reject);
    box.cleanups.push(async () => {
      request.destroy();
    });
  });
  response.on('error', () => {});
  response.resume();
  assert.equal(response.statusCode, 200);
  assert.deepEqual(await healthOf(box.port), { ok: true, clients: 1, windows: 0, version: null });
}

function runStart(env: NodeJS.ProcessEnv, script = START_SCRIPT): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('zsh', [script], { cwd: ROOT_DIR, env, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => (stderr += chunk));
    const timer = setTimeout(() => child.kill(), PROCESS_TIMEOUT_MS);
    child.on('error', reject);
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, stderr });
    });
  });
}

test('start.sh opens a new window when no window is connected', async t => {
  const box = await sandbox(t);
  await startServer(box);

  const result = await runStart({ ...box.env, OSASCRIPT_RESULT: 'found' });

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(await box.calls('osascript'), []);
  assert.deepEqual(await box.calls('open'), [`open -na Google Chrome --args --app=http://localhost:${box.port}`]);
});

test('start.sh raises the open window instead of opening another one', async t => {
  const box = await sandbox(t);
  await startServer(box);
  await connectWindow(box);

  const result = await runStart({ ...box.env, OSASCRIPT_RESULT: 'found' });

  assert.equal(result.code, 0, result.stderr);
  const osascript = await box.calls('osascript');
  assert.equal(osascript.length, 1);
  assert.match(osascript[0], new RegExp(`http://localhost:${box.port}$`));
  assert.deepEqual(await box.calls('open'), []);
});

test('start.sh opens a new window when Chrome does not find the connected one', async t => {
  const box = await sandbox(t);
  await startServer(box);
  await connectWindow(box);

  const result = await runStart({ ...box.env, OSASCRIPT_RESULT: 'none' });

  assert.equal(result.code, 0, result.stderr);
  assert.equal((await box.calls('osascript')).length, 1);
  assert.deepEqual(await box.calls('open'), [`open -na Google Chrome --args --app=http://localhost:${box.port}`]);
});

test('start.sh opens a new window when AppleScript fails', async t => {
  const box = await sandbox(t);
  await startServer(box);
  await connectWindow(box);

  const result = await runStart({ ...box.env, OSASCRIPT_RESULT: '', OSASCRIPT_EXIT: '1' });

  assert.equal(result.code, 0, result.stderr);
  assert.equal((await box.calls('osascript')).length, 1);
  assert.deepEqual(await box.calls('open'), [`open -na Google Chrome --args --app=http://localhost:${box.port}`]);
});

test('start.sh starts the server with the node folder first in PATH', async t => {
  const box = await sandbox(t);
  const nodeDir = await mkdtemp(path.join(tmpdir(), 'worklog-node-'));
  t.after(() => rm(nodeDir, { recursive: true, force: true }));
  const seen = path.join(nodeDir, 'path.txt');
  const fakeNode = path.join(nodeDir, 'node');
  await writeFile(fakeNode, `#!/bin/sh\nprintf '%s' "$PATH" > '${seen}'\nexit 0\n`);
  await chmod(fakeNode, 0o755);

  await runStart({ ...box.env, WORKLOG_NODE: fakeNode });

  assert.equal((await readFile(seen, 'utf8')).split(':')[0], nodeDir);
});

test('start.sh shows an alert when node is not found', async t => {
  const box = await sandbox(t);
  const env = Object.fromEntries(Object.entries(box.env).flatMap(([name, value]) => (value === undefined || name === 'WORKLOG_NODE' ? [] : [[name, value]])));
  const stubDir = (box.env.PATH ?? '').split(':')[0];

  const result = await runStart({ ...env, PATH: `${stubDir}:/usr/bin:/bin` });

  assert.equal(result.code, 1);
  assert.deepEqual(await box.calls('open'), []);
  const osascript = await box.calls('osascript');
  assert.equal(osascript.length, 1);
  assert.match(osascript[0], /Не найден node/);
});

test('start.sh shows an alert and opens no window when the server does not come up', async t => {
  const box = await sandbox(t);
  // prints nothing: the alert has no reason, and the line left in the log from before is not taken
  const clone = await cloneWithDeadNode(t, '');

  const result = await runStart({ ...box.env, WORKLOG_NODE: clone.node }, clone.script);

  assert.equal(result.code, 1);
  assert.deepEqual(await box.calls('open'), []);
  const osascript = await box.calls('osascript');
  assert.equal(osascript.length, 1);
  assert.equal(osascript[0], 'osascript - Worklog не запустился Подробности: logs/server.log');
});

test('start.sh tells at once about a port held by a server that does not answer', async t => {
  const box = await sandbox(t);
  // accepts the connection and never answers, as a hung Worklog does
  const sockets = new Set<Socket>();
  const hung = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => undefined);
  });
  hung.listen(box.port, '127.0.0.1');
  await once(hung, 'listening');
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    hung.close();
  });
  const clone = await cloneWithDeadNode(t, '');
  const started = Date.now();

  const result = await runStart({ ...box.env, WORKLOG_NODE: clone.node }, clone.script);

  assert.equal(result.code, 1);
  assert.ok(Date.now() - started < 10_000);
  assert.deepEqual(await box.calls('open'), []);
  assert.deepEqual(await box.calls('osascript'), [`osascript - Worklog не запустился Порт ${box.port} занят, а Worklog на нём не отвечает. Подробности: worklog doctor`]);
});

/** start.sh in a clone of its own, so the server log it reads and writes is not this clone's */
async function cloneWithDeadNode(t: TestContext, output: string): Promise<{ script: string; serve: string; node: string }> {
  const root = await mkdtemp(path.join(tmpdir(), 'worklog-root-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'scripts'));
  await mkdir(path.join(root, 'logs'));
  await mkdir(path.join(root, 'web', 'dist', 'web', 'browser'), { recursive: true });
  await writeFile(path.join(root, 'web', 'dist', 'web', 'browser', 'index.html'), '');
  for (const name of ['start.sh', 'serve.sh', 'settings.sh']) await copyFile(path.join(ROOT_DIR, 'scripts', name), path.join(root, 'scripts', name));
  await writeFile(path.join(root, 'logs', 'server.log'), 'Error: вчерашний сбой\n');
  await writeFile(path.join(root, 'output.txt'), output);
  const node = path.join(root, 'node');
  await writeFile(node, `#!/bin/sh\ncat '${path.join(root, 'output.txt')}' >&2\nexit 1\n`);
  await chmod(node, 0o755);
  return { script: path.join(root, 'scripts', 'start.sh'), serve: path.join(root, 'scripts', 'serve.sh'), node };
}

test('start.sh names in the alert the error the server printed on this start', async t => {
  const box = await sandbox(t);
  const error = 'Error: Некорректное значение WORKLOG_TERMINAL: "termnal" (warp, iterm, terminal)';
  const clone = await cloneWithDeadNode(t, `file:///x/server/config.ts:21\n  throw new Error(x);\n  ^\n\n${error}\n    at setting (file:///x/server/config.ts:21:31)\n\nNode.js v24.15.0\n`);

  const result = await runStart({ ...box.env, WORKLOG_NODE: clone.node }, clone.script);

  assert.equal(result.code, 1);
  const log = await readFile(box.env.STUB_LOG ?? '', 'utf8');
  assert.ok(log.includes(`osascript - Worklog не запустился ${error}\n\nПодробности: logs/server.log\n`), log);
});

test('start.sh cuts a long reason to 200 characters', async t => {
  const box = await sandbox(t);
  const clone = await cloneWithDeadNode(t, `${'я'.repeat(250)}\n`);

  await runStart({ ...box.env, WORKLOG_NODE: clone.node }, clone.script);

  const log = await readFile(box.env.STUB_LOG ?? '', 'utf8');
  assert.ok(log.includes(`osascript - Worklog не запустился ${'я'.repeat(200)}\n\nПодробности`), log);
});

function runServe(env: NodeJS.ProcessEnv, script = SERVE_SCRIPT): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('zsh', [script], { cwd: ROOT_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => (stdout += chunk));
    child.stderr.on('data', chunk => (stderr += chunk));
    const timer = setTimeout(() => child.kill(), PROCESS_TIMEOUT_MS);
    child.on('error', reject);
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

test('serve.sh prints the window address when the server is already up', async t => {
  const box = await sandbox(t);
  await startServer(box);

  const result = await runServe(box.env);

  assert.equal(result.code, 0);
  assert.equal(result.stdout, `http://localhost:${box.port}\n`);
  assert.deepEqual(await box.calls('osascript'), []);
  assert.deepEqual(await box.calls('open'), []);
});

test('serve.sh starts the server and prints the address', async t => {
  const box = await sandbox(t);

  const result = await runServe(box.env);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, `http://localhost:${box.port}\n`);
  assert.deepEqual(await healthOf(box.port), { ok: true, clients: 0, windows: 0, version: null });
});

test('serve.sh fails with the node message when node is not found', async t => {
  const box = await sandbox(t);
  const env = Object.fromEntries(Object.entries(box.env).flatMap(([name, value]) => (value === undefined || name === 'WORKLOG_NODE' ? [] : [[name, value]])));
  const stubDir = (box.env.PATH ?? '').split(':')[0];

  const result = await runServe({ ...env, PATH: `${stubDir}:/usr/bin:/bin` });

  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'Не найден node — укажи WORKLOG_NODE в ~/.config/worklog/env\n');
  assert.deepEqual(await box.calls('osascript'), []);
});

test('serve.sh fails at once on a port held by a server that does not answer', async t => {
  const box = await sandbox(t);
  const sockets = new Set<Socket>();
  const hung = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => undefined);
  });
  hung.listen(box.port, '127.0.0.1');
  await once(hung, 'listening');
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    hung.close();
  });
  const clone = await cloneWithDeadNode(t, '');

  const result = await runServe({ ...box.env, WORKLOG_NODE: clone.node }, clone.serve);

  assert.equal(result.code, 1);
  assert.equal(result.stderr, `Порт ${box.port} занят, а Worklog на нём не отвечает. Подробности: worklog doctor\n`);
});

// answers as a server of the installed program: with its version
async function programServer(t: TestContext, port: number, clients: number): Promise<HttpServer> {
  const program = createHttpServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Connection', 'close');
    res.end(JSON.stringify({ ok: true, clients, version: '2026.12.20', pid: 1 }));
  });
  program.listen(port, '127.0.0.1');
  await once(program, 'listening');
  t.after(() => program.close());
  return program;
}

test('serve.sh не цепляется к установленной программе с открытым окном: код 1 и понятная строка сразу', async t => {
  const box = await sandbox(t);
  await programServer(t, box.port, 1);

  const result = await runServe(box.env);

  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, `На порту ${box.port} работает установленная программа Worklog, не этот клон — закройте её и откройте Worklog снова\n`);
});

test('serve.sh ждёт, пока программа без окон завершится сама, и запускает сервер клона', async t => {
  const box = await sandbox(t);
  const program = await programServer(t, box.port, 0);
  setTimeout(() => program.close(), 300);

  const result = await runServe({ ...box.env, WORKLOG_CLOSE_MS: '500' });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, `http://localhost:${box.port}\n`);
  assert.deepEqual(await healthOf(box.port), { ok: true, clients: 0, windows: 0, version: null });
});

test('serve.sh: программа без окон не завершилась за 2 паузы закрытия - та же понятная строка', async t => {
  const box = await sandbox(t);
  await programServer(t, box.port, 0);

  const result = await runServe({ ...box.env, WORKLOG_CLOSE_MS: '300' });

  assert.equal(result.code, 1);
  assert.equal(result.stderr, `На порту ${box.port} работает установленная программа Worklog, не этот клон — закройте её и откройте Worklog снова\n`);
});

test('serve.sh puts the error the server printed into stderr', async t => {
  const box = await sandbox(t);
  const error = 'Error: Некорректное значение WORKLOG_TERMINAL: "termnal" (warp, iterm, terminal)';
  const clone = await cloneWithDeadNode(t, `${error}\n\nNode.js v24.15.0\n`);

  const result = await runServe({ ...box.env, WORKLOG_NODE: clone.node }, clone.serve);

  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, `${error}\n\nПодробности: logs/server.log\n`);
  assert.deepEqual(await box.calls('osascript'), []);
});
