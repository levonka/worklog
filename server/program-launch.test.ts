import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { access, appendFile, constants, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readCurrent, versionDir, writeCurrent } from './content-dir.ts';
import { programPaths } from './install-mode.ts';
import type { LaunchDeps } from './program-launch.ts';
import { deployBundled, launchProgram } from './program-launch.ts';

const BUNDLED = '2026.12.20';
const PORT = 4398;
const SERVER_PID = 4242;
const FILES = ['server/main.ts', 'cli/worklog.ts', 'web/dist/web/browser/index.html'];
const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const LAUNCH_MAIN = path.join(ROOT_DIR, 'server', 'program-launch-main.ts');
const USER_PORT = 4317;

async function exists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false,
  );
}

/** a version folder with what a version cannot run without */
async function fullVersion(dir: string, version: string): Promise<void> {
  for (const file of FILES) {
    await mkdir(path.join(dir, path.dirname(file)), { recursive: true });
    await writeFile(path.join(dir, file), '');
  }
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ version }));
}

/** the program folder and the content of the shell, under a name with a space and Cyrillic */
async function setup(t: TestContext): Promise<{ home: string; bundled: string; paths: ReturnType<typeof programPaths> }> {
  const root = await mkdtemp(path.join(tmpdir(), 'worklog launch '));
  t.after(async () => {
    execFileSync('chmod', ['-R', 'u+w', root]);
    await rm(root, { recursive: true, force: true });
  });
  const home = path.join(root, 'Папка программы');
  const bundled = path.join(root, 'Встроенное содержимое');
  await fullVersion(bundled, BUNDLED);
  return { home, bundled, paths: programPaths(home) };
}

/** the server on the port as the launcher sees it: the version it runs and the versions that do not come up */
function fakeServer(home: string, opts: { running?: string | null; broken?: string[] } = {}) {
  const state: { running: string | null; starts: string[]; stops: number[]; healthCalls: number; busy: boolean } = { running: opts.running ?? null, starts: [], stops: [], healthCalls: 0, busy: false };
  return {
    state,
    health: async () => {
      state.healthCalls++;
      return state.running === null ? null : { version: state.running, pid: SERVER_PID };
    },
    portBusy: async () => state.busy || state.running !== null,
    start: async (versionRoot: string) => {
      const version = path.basename(versionRoot);
      state.starts.push(version);
      if (opts.broken?.includes(version)) {
        await mkdir(path.join(home, 'logs'), { recursive: true });
        await appendFile(path.join(home, 'logs', 'server.log'), `SyntaxError: сломана версия ${version}\n    at main.ts:1\n\nNode.js v24.2.0\n`);
        return;
      }
      state.running = version;
    },
    stop: async (pid: number) => {
      state.stops.push(pid);
      state.running = null;
    },
  };
}

/** a clock that runs a second per look, so the waits of the launcher end fast */
function fastClock(): () => Date {
  let time = Date.parse('2026-12-20T10:00:00.000Z');
  return () => new Date((time += 1000));
}

function deps(home: string, bundled: string, server: ReturnType<typeof fakeServer>, extra: Partial<LaunchDeps> = {}): LaunchDeps {
  return {
    home,
    bundled,
    shellVersion: BUNDLED,
    port: PORT,
    nodePath: process.execPath,
    env: {},
    health: server.health,
    portBusy: server.portBusy,
    start: server.start,
    stop: server.stop,
    afterDeploy: async () => undefined,
    now: fastClock(),
    log: () => undefined,
    ...extra,
  };
}

test('первый запуск: встроенное содержимое развёрнуто, current записан, сервер запущен', async t => {
  const { home, bundled, paths } = await setup(t);
  const server = fakeServer(home);
  const deployed: string[] = [];

  const result = await launchProgram(deps(home, bundled, server, { afterDeploy: async version => void deployed.push(version) }));

  assert.deepEqual(result, { url: `http://localhost:${PORT}`, links: 'system' });
  assert.equal(await readCurrent(paths), BUNDLED);
  assert.ok(await exists(path.join(versionDir(paths, BUNDLED), 'server', 'main.ts')));
  assert.deepEqual(server.state.starts, [BUNDLED]);
  assert.deepEqual(deployed, [BUNDLED]);
  assert.deepEqual((await readdir(paths.app)).sort(), [BUNDLED, 'current']);
});

test('ссылки — в браузер из настройки WORKLOG_LINKS_BROWSER', async t => {
  const { home, bundled } = await setup(t);

  const result = await launchProgram(deps(home, bundled, fakeServer(home), { env: { WORKLOG_LINKS_BROWSER: 'chrome' } }));

  assert.equal(result.links, 'chrome');
});

test('встроенное старше текущего — не понижаем', async t => {
  const { home, bundled, paths } = await setup(t);
  await fullVersion(versionDir(paths, '2026.12.25'), '2026.12.25');
  await writeCurrent(paths, '2026.12.25');
  const server = fakeServer(home);

  assert.equal(await deployBundled(paths, bundled), BUNDLED);
  await launchProgram(deps(home, bundled, server));

  assert.equal(await readCurrent(paths), '2026.12.25');
  assert.ok(await exists(path.join(versionDir(paths, BUNDLED), 'cli', 'worklog.ts')));
  assert.deepEqual(server.state.starts, ['2026.12.25']);
});

test('новая оболочка со встроенным новее — current переключается на встроенное', async t => {
  const { home, bundled, paths } = await setup(t);
  await fullVersion(versionDir(paths, '2026.12.10'), '2026.12.10');
  await writeCurrent(paths, '2026.12.10');
  const server = fakeServer(home);

  await launchProgram(deps(home, bundled, server));

  assert.equal(await readCurrent(paths), BUNDLED);
  assert.deepEqual(server.state.starts, [BUNDLED]);
});

test('встроенное лежит только для чтения (как из «Загрузок»)', async t => {
  const { home, bundled, paths } = await setup(t);
  execFileSync('chmod', ['-R', 'a-w', bundled]);

  await launchProgram(deps(home, bundled, fakeServer(home)));

  const target = versionDir(paths, BUNDLED);
  await access(path.join(target, 'server', 'main.ts'), constants.W_OK);
  await access(path.join(target, 'web', 'dist', 'web', 'browser'), constants.W_OK);
  // a later update has to be able to remove the version
  await rm(target, { recursive: true });
});

test('сервер уже отвечает версией current — второй не запускается', async t => {
  const { home, bundled } = await setup(t);
  const server = fakeServer(home, { running: BUNDLED });

  const result = await launchProgram(deps(home, bundled, server));

  assert.equal(result.url, `http://localhost:${PORT}`);
  assert.deepEqual(server.state.starts, []);
  assert.deepEqual(server.state.stops, []);
});

test('сервер отвечает старой версией — остановлен по pid и запущен текущий', async t => {
  const { home, bundled } = await setup(t);
  const server = fakeServer(home, { running: '2026.12.10' });

  await launchProgram(deps(home, bundled, server));

  assert.deepEqual(server.state.stops, [SERVER_PID]);
  assert.deepEqual(server.state.starts, [BUNDLED]);
});

test('на порту Worklog без версии (клон) — не останавливаем, понятная ошибка', async t => {
  const { home, bundled } = await setup(t);
  const server = fakeServer(home);
  server.state.busy = true;

  await assert.rejects(
    launchProgram(deps(home, bundled, server, { health: async () => ({ version: null, pid: SERVER_PID }) })),
    new RegExp(`На порту ${PORT} работает другой Worklog`),
  );
  assert.deepEqual(server.state.stops, []);
  assert.deepEqual(server.state.starts, []);
});

test('идёт обновление — ждём, второй сервер не запускаем', async t => {
  const { home, bundled, paths } = await setup(t);
  await mkdir(paths.logs, { recursive: true });
  await writeFile(path.join(paths.logs, 'update.json'), JSON.stringify({ phase: 'running', startedAt: new Date().toISOString(), pid: process.pid }));
  const server = fakeServer(home);
  // the update starts the new server a little later
  const timer = setTimeout(() => (server.state.running = BUNDLED), 300);
  t.after(() => clearTimeout(timer));

  await launchProgram(deps(home, bundled, server));

  assert.deepEqual(server.state.starts, []);
  assert.ok(server.state.healthCalls > 1);
});

test('обновление прервалось (процесса нет) — сервер запускается сразу', async t => {
  const { home, bundled, paths } = await setup(t);
  await mkdir(paths.logs, { recursive: true });
  await writeFile(path.join(paths.logs, 'update.json'), JSON.stringify({ phase: 'running', startedAt: new Date().toISOString(), pid: 2 ** 22 + 1 }));
  const server = fakeServer(home);

  await launchProgram(deps(home, bundled, server));

  assert.deepEqual(server.state.starts, [BUNDLED]);
});

test('current не стартует — запускается другая полная версия, current переписан', async t => {
  const { home, bundled, paths } = await setup(t);
  await fullVersion(versionDir(paths, '2026.12.25'), '2026.12.25');
  await fullVersion(versionDir(paths, '2026.12.15'), '2026.12.15');
  // newer, but not a full version: nothing to start
  await mkdir(versionDir(paths, '2026.12.30'), { recursive: true });
  await writeCurrent(paths, '2026.12.25');
  const server = fakeServer(home, { broken: ['2026.12.25'] });

  await launchProgram(deps(home, bundled, server));

  assert.deepEqual(server.state.starts, ['2026.12.25', BUNDLED]);
  assert.equal(await readCurrent(paths), BUNDLED);
});

test('ни одна версия не стартует — ошибка со строкой ошибки из server.log', async t => {
  const { home, bundled, paths } = await setup(t);
  await mkdir(paths.logs, { recursive: true });
  await writeFile(path.join(paths.logs, 'server.log'), 'TypeError: старая ошибка прошлого запуска\n');
  const server = fakeServer(home, { broken: [BUNDLED] });

  await assert.rejects(launchProgram(deps(home, bundled, server)), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, new RegExp(`^SyntaxError: сломана версия ${BUNDLED}\n\nПодробности: `));
    assert.ok(error.message.endsWith(path.join(paths.logs, 'server.log')));
    return true;
  });
});

test('порт занят чужой программой — понятная ошибка', async t => {
  const { home, bundled } = await setup(t);
  const server = fakeServer(home);
  server.state.busy = true;

  await assert.rejects(launchProgram(deps(home, bundled, server)), new RegExp(`Порт ${PORT} занят другой программой`));
  assert.deepEqual(server.state.starts, []);
});

test('два запуска одновременно — одно развёртывание, один запуск сервера', async t => {
  const { home, bundled, paths } = await setup(t);
  const server = fakeServer(home);
  const launch = deps(home, bundled, server);

  const results = await Promise.all([launchProgram(launch), launchProgram({ ...launch, now: fastClock() })]);

  assert.equal(results.length, 2);
  assert.deepEqual(server.state.starts, [BUNDLED]);
  assert.deepEqual((await readdir(paths.app)).sort(), [BUNDLED, 'current']);
  assert.equal(await exists(path.join(home, 'launch.lock')), false);
});

test('во встроенном содержимом нет версии — понятная ошибка', async t => {
  const { home, bundled, paths } = await setup(t);
  await writeFile(path.join(bundled, 'package.json'), JSON.stringify({ name: 'worklog' }));

  await assert.rejects(deployBundled(paths, bundled), /нет версии/);
  assert.equal(await exists(paths.app), false);
});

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

/** the environment of a shell on a test machine: no setting of the user's, nothing real reached */
function launchEnv(home: string, port: number): NodeJS.ProcessEnv {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('WORKLOG_')));
  return {
    ...clean,
    WORKLOG_HOME: home,
    WORKLOG_PORT: String(port),
    WORKLOG_ENV_FILE: path.join(home, 'missing-env'),
    WORKLOG_PROFILE: path.join(home, 'missing-profile.json'),
    WORKLOG_JIRA_P12: path.join(home, 'missing.p12'),
    WORKLOG_UPDATE_CHECK: 'off',
  };
}

function runLaunch(env: NodeJS.ProcessEnv, bundled: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    execFile(process.execPath, [LAUNCH_MAIN, '--bundled', bundled, '--shell-version', BUNDLED], { env, timeout: 60_000 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
      resolve({ code, stdout, stderr });
    });
  });
}

test('запускальщик печатает одну строку JSON и запускает сервер встроенной версии', async t => {
  const { home, bundled } = await setup(t);
  execFileSync('chmod', ['-R', 'u+w', bundled]);
  for (const dir of ['server', 'shared', 'cli']) await cp(path.join(ROOT_DIR, dir), path.join(bundled, dir), { recursive: true });
  const port = await freePort();
  t.after(async () => {
    const health: unknown = await fetch(`http://127.0.0.1:${port}/api/health`).then(response => response.json(), () => null);
    if (typeof health === 'object' && health !== null && 'pid' in health && typeof health.pid === 'number') process.kill(health.pid);
  });

  const result = await runLaunch(launchEnv(home, port), bundled);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, `${JSON.stringify({ url: `http://localhost:${port}`, links: 'system' })}\n`);
  const health: unknown = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
  assert.ok(typeof health === 'object' && health !== null && 'version' in health);
  assert.equal(health.version, BUNDLED);
  assert.match(await readFile(path.join(home, 'logs', 'launch.log'), 'utf8'), /Запускаю версию 2026\.12\.20/);
});

test('запуск передаётся запускальщику текущей версии', async t => {
  const { home, bundled, paths } = await setup(t);
  const newer = versionDir(paths, '2026.12.25');
  await fullVersion(newer, '2026.12.25');
  await writeFile(path.join(newer, 'server', 'program-launch-main.ts'), 'console.log(JSON.stringify({ url: "передано", args: process.argv.slice(2) }));\n');
  await writeCurrent(paths, '2026.12.25');

  const result = await runLaunch(launchEnv(home, await freePort()), bundled);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { url: 'передано', args: ['--bundled', bundled, '--shell-version', BUNDLED, '--from-current'] });
  assert.ok(await exists(path.join(versionDir(paths, BUNDLED), 'server', 'main.ts')));
});

test('ошибка запуска — текст в stderr, код 1, stdout пуст', async t => {
  const { home, bundled } = await setup(t);
  const foreign = createServer((_req, res) => res.end('не Worklog'));
  foreign.listen(0, '127.0.0.1');
  await once(foreign, 'listening');
  t.after(() => foreign.close());
  const address = foreign.address();
  assert.ok(typeof address === 'object' && address !== null);

  const result = await runLaunch(launchEnv(home, address.port), bundled);

  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, `Порт ${address.port} занят другой программой\n`);
});
