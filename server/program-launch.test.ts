import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { access, appendFile, constants, cp, mkdir, mkdtemp, readdir, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readCurrent, versionDir, writeCurrent } from './content-dir.ts';
import { processAlive } from './fs-utils.ts';
import { programPaths } from './install-mode.ts';
import type { LaunchDeps } from './program-launch.ts';
import { deployBundled, handOff, handOffEnv, launchProgram, parseLaunchResult, programServerEnv } from './program-launch.ts';
import { runtimeNode } from './program-links.ts';
import { WIN_SKIP } from './win-skip.ts';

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
    if (!WIN_SKIP) execFileSync('chmod', ['-R', 'u+w', root]);
    await rm(root, { recursive: true, force: true });
  });
  const home = path.join(root, 'Папка программы');
  const bundled = path.join(root, 'Встроенное содержимое');
  await fullVersion(bundled, BUNDLED);
  return { home, bundled, paths: programPaths(home) };
}

/** the server on the port as the launcher sees it: the version it runs, the versions that crash and those that take `slow` looks to answer (Infinity: never) */
function fakeServer(home: string, opts: { running?: string | null; broken?: string[]; slow?: number } = {}) {
  const state: { running: string | null; starting: string | null; looksLeft: number; starts: string[]; stops: number[]; healthCalls: number; busy: boolean } = {
    running: opts.running ?? null,
    starting: null,
    looksLeft: 0,
    starts: [],
    stops: [],
    healthCalls: 0,
    busy: false,
  };
  return {
    state,
    health: async () => {
      state.healthCalls++;
      if (state.starting !== null && --state.looksLeft <= 0) {
        state.running = state.starting;
        state.starting = null;
      }
      return state.running === null ? null : { version: state.running, pid: SERVER_PID };
    },
    portBusy: async () => state.busy || state.running !== null,
    start: async (versionRoot: string) => {
      const version = path.basename(versionRoot);
      state.starts.push(version);
      if (opts.broken?.includes(version)) {
        await mkdir(path.join(home, 'logs'), { recursive: true });
        await appendFile(path.join(home, 'logs', 'server.log'), `SyntaxError: сломана версия ${version}\n    at main.ts:1\n\nNode.js v24.2.0\n`);
        return { exited: () => true };
      }
      if (opts.slow === undefined) state.running = version;
      else {
        state.starting = version;
        state.looksLeft = opts.slow;
      }
      return { exited: () => false };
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

test('встроенное лежит только для чтения (как из «Загрузок»)', { skip: WIN_SKIP && 'chmod a-w и биты прав есть только на маке' }, async t => {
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

test('на порту клон без окон — ждём, пока он завершится сам, и запускаем свой; клон не останавливаем', async t => {
  const { home, bundled } = await setup(t);
  const server = fakeServer(home);
  let looks = 0;
  const health = async (): Promise<{ version: string | null; pid: number; clients?: number } | null> => (++looks <= 3 ? { version: null, pid: SERVER_PID, clients: 0 } : server.health());

  await launchProgram(deps(home, bundled, server, { health }));

  assert.deepEqual(server.state.stops, []);
  assert.deepEqual(server.state.starts, [BUNDLED]);
});

test('клон без окон не завершился за отведённое время - понятная ошибка, свой сервер не запускаем', async t => {
  const { home, bundled } = await setup(t);
  const server = fakeServer(home);
  server.state.busy = true;

  await assert.rejects(
    launchProgram(deps(home, bundled, server, { health: async () => ({ version: null, pid: SERVER_PID, clients: 0 }) })),
    new RegExp(`На порту ${PORT} работает другой Worklog`),
  );
  assert.deepEqual(server.state.stops, []);
  assert.deepEqual(server.state.starts, []);
});

test('клон с открытым окном - отказ сразу, без ожидания', async t => {
  const { home, bundled } = await setup(t);
  const server = fakeServer(home);
  server.state.busy = true;
  let looks = 0;

  await assert.rejects(
    launchProgram(deps(home, bundled, server, { health: async () => (looks++, { version: null, pid: SERVER_PID, clients: 1 }) })),
    new RegExp(`На порту ${PORT} работает другой Worklog`),
  );
  assert.equal(looks, 1);
});

test('идёт обновление — ждём, второй сервер не запускаем', async t => {
  const { home, bundled, paths } = await setup(t);
  await fullVersion(versionDir(paths, BUNDLED), BUNDLED);
  await writeCurrent(paths, BUNDLED);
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

test('пока идёт обновление, встроенное не развёртывается', async t => {
  const { home, bundled, paths } = await setup(t);
  await fullVersion(versionDir(paths, '2026.12.10'), '2026.12.10');
  await writeCurrent(paths, '2026.12.10');
  await mkdir(paths.logs, { recursive: true });
  await writeFile(path.join(paths.logs, 'update.json'), JSON.stringify({ phase: 'running', startedAt: new Date().toISOString(), pid: process.pid }));
  const server = fakeServer(home);
  const deployedWhileUpdating: boolean[] = [];
  const timer = setTimeout(() => (server.state.running = '2026.12.10'), 300);
  t.after(() => clearTimeout(timer));
  const health = async (port: number) => {
    if (server.state.running === null) deployedWhileUpdating.push(await exists(versionDir(paths, BUNDLED)));
    return server.health();
  };

  await launchProgram(deps(home, bundled, server, { health, portBusy: async () => false }));

  assert.ok(deployedWhileUpdating.length > 0);
  assert.deepEqual([...new Set(deployedWhileUpdating)], [false]);
  // after the update the bundled newer content still wins
  assert.equal(await readCurrent(paths), BUNDLED);
  assert.deepEqual(server.state.starts, [BUNDLED]);
});

test('блокировка запуска умершего процесса не держит следующий запуск', async t => {
  const { home, bundled } = await setup(t);
  await mkdir(path.join(home, 'launch.lock'), { recursive: true });
  await writeFile(path.join(home, 'launch.lock', 'pid'), String(2 ** 22 + 1));
  const server = fakeServer(home);
  const started = Date.now();

  await launchProgram(deps(home, bundled, server));

  assert.ok(Date.now() - started < 5_000);
  assert.deepEqual(server.state.starts, [BUNDLED]);
});

test('обновление прервалось (процесса нет) — сервер запускается сразу', async t => {
  const { home, bundled, paths } = await setup(t);
  await mkdir(paths.logs, { recursive: true });
  await writeFile(path.join(paths.logs, 'update.json'), JSON.stringify({ phase: 'running', startedAt: new Date().toISOString(), pid: 2 ** 22 + 1 }));
  const server = fakeServer(home);

  await launchProgram(deps(home, bundled, server));

  assert.deepEqual(server.state.starts, [BUNDLED]);
});

test('current падает при запуске — на этот раз запускается другая полная версия, current не меняется', async t => {
  const { home, bundled, paths } = await setup(t);
  await fullVersion(versionDir(paths, '2026.12.25'), '2026.12.25');
  await fullVersion(versionDir(paths, '2026.12.15'), '2026.12.15');
  // newer, but not a full version: nothing to start
  await mkdir(versionDir(paths, '2026.12.30'), { recursive: true });
  await writeCurrent(paths, '2026.12.25');
  const server = fakeServer(home, { broken: ['2026.12.25'] });
  const logged: string[] = [];

  await launchProgram(deps(home, bundled, server, { log: message => void logged.push(message) }));

  assert.deepEqual(server.state.starts, ['2026.12.25', BUNDLED]);
  assert.equal(await readCurrent(paths), '2026.12.25');
  assert.ok(logged.some(line => line.includes(`на этот раз запускаю ${BUNDLED}, app/current не меняю`)));
});

test('медленный запуск — ждём, другую версию не пробуем и сервер не останавливаем', async t => {
  const { home, bundled, paths } = await setup(t);
  await fullVersion(versionDir(paths, '2026.12.15'), '2026.12.15');
  const server = fakeServer(home, { slow: 8 });

  await launchProgram(deps(home, bundled, server));

  assert.deepEqual(server.state.starts, [BUNDLED]);
  assert.deepEqual(server.state.stops, []);
  assert.equal(await readCurrent(paths), BUNDLED);
});

test('сервер жив, но не ответил за 30 с — ошибка, без другой версии и без остановки', async t => {
  const { home, bundled, paths } = await setup(t);
  await fullVersion(versionDir(paths, '2026.12.15'), '2026.12.15');
  const server = fakeServer(home, { slow: Infinity });

  await assert.rejects(launchProgram(deps(home, bundled, server)), /не ответил за 30 с/);
  assert.deepEqual(server.state.starts, [BUNDLED]);
  assert.deepEqual(server.state.stops, []);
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
  const root = path.dirname(home);
  return {
    ...clean,
    // the command and the skills links go into the test folder, never into the user's ~/.local/bin and skill folders
    HOME: path.join(root, 'home'),
    WORKLOG_BIN_DIR: path.join(root, 'bin'),
    CLAUDE_SKILLS_DIR: path.join(root, 'claude-skills'),
    CODEX_SKILLS_DIR: path.join(root, 'codex-skills'),
    WORKLOG_HOME: home,
    WORKLOG_PORT: String(port),
    WORKLOG_ENV_FILE: path.join(home, 'missing-env'),
    WORKLOG_PROFILE: path.join(home, 'missing-profile.json'),
    WORKLOG_JIRA_P12: path.join(home, 'missing.p12'),
    WORKLOG_UPDATE_CHECK: 'off',
  };
}

function runLaunch(env: NodeJS.ProcessEnv, bundled: string, extra: string[] = []): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    execFile(process.execPath, [LAUNCH_MAIN, '--bundled', bundled, '--shell-version', BUNDLED, ...extra], { env, timeout: 60_000 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
      resolve({ code, stdout, stderr });
    });
  });
}

test('запускальщик печатает одну строку JSON и запускает сервер встроенной версии', { skip: WIN_SKIP && 'запускальщик настоящим процессом: на Windows он трогает PATH и профиль runner-а, а launchEnv подменяет только HOME; ещё ps и chmod' }, async t => {
  const { home, bundled } = await setup(t);
  await realBundle(bundled);
  const port = await freePort();
  stopServerAfter(t, port);

  const result = await runLaunch(launchEnv(home, port), bundled);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, `${JSON.stringify({ url: `http://localhost:${port}`, links: 'system' })}\n`);
  const health: unknown = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
  assert.ok(typeof health === 'object' && health !== null && 'version' in health);
  assert.equal(health.version, BUNDLED);
  assert.match(await readFile(path.join(home, 'logs', 'launch.log'), 'utf8'), /Запускаю версию 2026\.12\.20/);
  const root = path.dirname(home);
  assert.equal(await readlink(path.join(root, 'bin', 'worklog')), path.join(home, 'bin', 'worklog'));
  assert.equal(await readlink(path.join(root, 'claude-skills', 'worklog')), path.join(home, 'skills', 'worklog'));
  // the server, and the update and restart it starts, run on the copy of Node that stays when the .app goes
  assert.ok(typeof health === 'object' && health !== null && 'pid' in health && typeof health.pid === 'number');
  assert.ok(commandOf(health.pid).startsWith(`${runtimeNode(home, BUNDLED, 'mac')} `), commandOf(health.pid));
});

test('запускальщик: Node не скопировался — сервер работает на Node оболочки, в логе причина', { skip: WIN_SKIP && 'запускальщик настоящим процессом: на Windows он трогает PATH и профиль runner-а, а launchEnv подменяет только HOME; ещё ps и chmod' }, async t => {
  const { home, bundled } = await setup(t);
  await realBundle(bundled);
  // a file where the runtime folder should be: the copy cannot be made
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'runtime'), 'не папка');
  const port = await freePort();
  stopServerAfter(t, port);

  const result = await runLaunch(launchEnv(home, port), bundled);

  assert.equal(result.code, 0, result.stderr);
  const health: unknown = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
  assert.ok(typeof health === 'object' && health !== null && 'pid' in health && typeof health.pid === 'number');
  assert.ok(commandOf(health.pid).startsWith(`${process.execPath} `), commandOf(health.pid));
  assert.match(await readFile(path.join(home, 'logs', 'launch.log'), 'utf8'), /Node не скопирован/);
});

test('окружение сервера программы: папка его Node первой в PATH, режим, папка и версия оболочки', () => {
  const env = programServerEnv({ PATH: '/usr/bin:/bin', OTHER: 'x', WORKLOG_SHELL_BIN: '/s' }, { home: '/h', shellVersion: BUNDLED, nodePath: '/h/runtime/node-1/bin/node' });

  assert.equal(env.PATH, `/h/runtime/node-1/bin${path.delimiter}/usr/bin:/bin`);
  assert.equal(env.WORKLOG_INSTALL_MODE, 'program');
  assert.equal(env.WORKLOG_HOME, '/h');
  assert.equal(env.WORKLOG_SHELL_VERSION, BUNDLED);
  assert.equal(env.OTHER, 'x');
  assert.equal('WORKLOG_SHELL_APP' in env, false);
  assert.equal(programServerEnv({ WORKLOG_SHELL_APP: '/old.app' }, { home: '/h', shellVersion: BUNDLED, nodePath: '/n', shellApp: '/Applications/Worklog.app' }).WORKLOG_SHELL_APP, '/Applications/Worklog.app');
  // the shell's folder is the launcher's business, not the server's
  assert.equal('WORKLOG_SHELL_BIN' in env, false);
});

test('запуск передаётся запускальщику текущей версии', { skip: WIN_SKIP && 'запускальщик настоящим процессом: на Windows он трогает PATH и профиль runner-а, а launchEnv подменяет только HOME; ещё ps и chmod' }, async t => {
  const { home, bundled, paths } = await setup(t);
  const newer = versionDir(paths, '2026.12.25');
  await fullVersion(newer, '2026.12.25');
  const argsFile = path.join(home, 'args.json');
  await writeFile(
    path.join(newer, 'server', 'program-launch-main.ts'),
    `require('node:fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));\nconsole.log(JSON.stringify({ url: 'http://localhost:1/передано', links: 'chrome' }));\n`,
  );
  await writeCurrent(paths, '2026.12.25');

  const result = await runLaunch(launchEnv(home, await freePort()), bundled);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, `${JSON.stringify({ url: 'http://localhost:1/передано', links: 'chrome' })}\n`);
  assert.deepEqual(JSON.parse(await readFile(argsFile, 'utf8')), ['--bundled', bundled, '--shell-version', BUNDLED, '--from-current']);
  assert.ok(await exists(path.join(versionDir(paths, BUNDLED), 'server', 'main.ts')));
});

test('передача: папка оболочки идёт запускальщику версии в WORKLOG_SHELL_BIN, не аргументом', { skip: WIN_SKIP && 'запускальщик настоящим процессом: на Windows он трогает PATH и профиль runner-а, а launchEnv подменяет только HOME; ещё ps и chmod' }, async t => {
  const { home, bundled, paths } = await setup(t);
  const shellBin = path.join(path.dirname(home), 'Оболочка', 'bin');
  const newer = versionDir(paths, '2026.12.25');
  await fullVersion(newer, '2026.12.25');
  const seenFile = path.join(home, 'seen.json');
  // a launcher of before --shell-bin: its strict parseArgs would fail on an unknown option, an unknown variable it never reads
  await writeFile(
    path.join(newer, 'server', 'program-launch-main.ts'),
    `require('node:fs').writeFileSync(${JSON.stringify(seenFile)}, JSON.stringify({ args: process.argv.slice(2), shellBin: process.env.WORKLOG_SHELL_BIN ?? null }));\nconsole.log(JSON.stringify({ url: 'http://localhost:1/передано', links: 'chrome' }));\n`,
  );
  await writeCurrent(paths, '2026.12.25');
  const base = ['--bundled', bundled, '--shell-version', BUNDLED, '--from-current'];

  let result = await runLaunch(launchEnv(home, await freePort()), bundled, ['--shell-bin', shellBin]);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(await readFile(seenFile, 'utf8')), { args: base, shellBin });

  result = await runLaunch(launchEnv(home, await freePort()), bundled);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(await readFile(seenFile, 'utf8')), { args: base, shellBin: null });
});

test('handOffEnv: папка оболочки в WORKLOG_SHELL_BIN, без неё переменной нет', () => {
  assert.deepEqual(handOffEnv({ A: '1' }, '/s'), { A: '1', WORKLOG_SHELL_BIN: '/s' });
  assert.deepEqual(handOffEnv({ A: '1', WORKLOG_SHELL_BIN: '/прежняя' }, '/s'), { A: '1', WORKLOG_SHELL_BIN: '/s' });
  assert.deepEqual(handOffEnv({ A: '1', WORKLOG_SHELL_BIN: '/прежняя' }, undefined), { A: '1' });
});

for (const via of ['--shell-bin', 'WORKLOG_SHELL_BIN'] as const) {
  test(`запускальщик на Windows: папка оболочки из ${via} доходит до установки команды — worklog.exe с указателем в bin программы и в папке команды`, { skip: WIN_SKIP && 'трогает PATH пользователя через PowerShell: на маке PowerShell нет и вызов падает строкой лога' }, async t => {
    const { home, bundled } = await setup(t);
    const root = path.dirname(home);
    const shellBin = path.join(root, 'Оболочка', 'bin');
    await mkdir(shellBin, { recursive: true });
    await writeFile(path.join(shellBin, 'worklog.exe'), 'MZ worklog.exe');
    await writeFile(path.join(shellBin, 'worklog-secrets.exe'), 'MZ worklog-secrets.exe');
    // a foreign server on the port: the launch ends after the deploy and its links, no server is started
    const foreign = createServer((_req, res) => res.end('не Worklog'));
    foreign.listen(0, '127.0.0.1');
    await once(foreign, 'listening');
    t.after(() => foreign.close());
    const address = foreign.address();
    assert.ok(typeof address === 'object' && address !== null);

    const env = { ...launchEnv(home, address.port), WORKLOG_PLATFORM: 'win' };
    const result = via === '--shell-bin' ? await runLaunch(env, bundled, ['--shell-bin', shellBin]) : await runLaunch({ ...env, WORKLOG_SHELL_BIN: shellBin }, bundled);

    assert.equal(result.code, 1);
    assert.equal(result.stderr, `Порт ${address.port} занят другой программой\n`);
    const pointer = `home=${home}\r\nnode=${runtimeNode(home, BUNDLED, 'win')}\r\n`;
    assert.equal(await readFile(path.join(home, 'bin', 'worklog.exe'), 'utf8'), 'MZ worklog.exe');
    assert.equal(await readFile(path.join(home, 'bin', 'worklog-secrets.exe'), 'utf8'), 'MZ worklog-secrets.exe');
    assert.equal(await readFile(path.join(home, 'bin', 'worklog-program.txt'), 'utf8'), pointer);
    assert.equal(await readFile(path.join(root, 'bin', 'worklog.exe'), 'utf8'), 'MZ worklog.exe');
    assert.equal(await readFile(path.join(root, 'bin', 'worklog-program.txt'), 'utf8'), pointer);
    assert.doesNotMatch(await readFile(path.join(home, 'logs', 'launch.log'), 'utf8'), /Папка оболочки/);
  });
}

test('ошибка запуска — текст в stderr, код 1, stdout пуст', { skip: WIN_SKIP && 'запускальщик настоящим процессом: на Windows он трогает PATH и профиль runner-а, а launchEnv подменяет только HOME; ещё ps и chmod' }, async t => {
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

/** a launcher of the current version as a script, run by handOff */
async function childLauncher(dir: string, body: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'program-launch-main.cjs');
  await writeFile(file, body);
  return file;
}

function runHandOff(home: string, launcher: string, timeoutMs = 10_000) {
  return handOff({ nodePath: process.execPath, launcher, args: ['--bundled', 'x', '--shell-version', BUNDLED], env: process.env, home, timeoutMs });
}

test('ответ запускальщика — ровно одна строка JSON с адресом и браузером', () => {
  assert.deepEqual(parseLaunchResult('{"url":"http://localhost:1","links":"chrome"}\n'), { url: 'http://localhost:1', links: 'chrome' });
  assert.equal(parseLaunchResult('{"url":"http://localhost:1","links":"chrome"}'), null);
  assert.equal(parseLaunchResult('шум\n{"url":"http://localhost:1","links":"chrome"}\n'), null);
  assert.equal(parseLaunchResult('{"url":"http://localhost:1","links":"firefox"}\n'), null);
  assert.equal(parseLaunchResult('{"links":"system"}\n'), null);
  assert.equal(parseLaunchResult('не json\n'), null);
});

test('передача: запускальщик версии ответил — его ответ', async t => {
  const { home } = await setup(t);
  const launcher = await childLauncher(home, `console.log(JSON.stringify({ url: 'http://localhost:1', links: 'system', from: process.argv.at(-1) }));\n`);

  const outcome = await runHandOff(home, launcher);

  assert.deepEqual(outcome.result, { url: 'http://localhost:1', links: 'system' });
});

test('передача: запускальщик версии упал с кодом 1 — ответа нет, его stderr сохранён', async t => {
  const { home } = await setup(t);
  const launcher = await childLauncher(home, `console.error('сломанный запускальщик'); process.exit(1);\n`);

  const outcome = await runHandOff(home, launcher);

  assert.equal(outcome.result, null);
  assert.equal(outcome.problem, 'код 1');
  assert.equal(outcome.stderr, 'сломанный запускальщик\n');
});

test('передача: запускальщик версии напечатал непонятное — ответа нет', async t => {
  const { home } = await setup(t);
  const launcher = await childLauncher(home, `console.log('всё хорошо');\n`);

  const outcome = await runHandOff(home, launcher);

  assert.equal(outcome.result, null);
  assert.match(outcome.problem, /непонятный ответ: всё хорошо/);
});

test('передача: запускальщик версии завис — убит по таймауту, его блокировка снята', async t => {
  const { home } = await setup(t);
  const lockDir = path.join(home, 'launch.lock');
  const pidFile = path.join(home, 'child.pid');
  const launcher = await childLauncher(
    home,
    `const fs = require('node:fs');\nfs.mkdirSync(${JSON.stringify(lockDir)});\nfs.writeFileSync(${JSON.stringify(path.join(lockDir, 'pid'))}, String(process.pid));\nfs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => undefined, 1000);\n`,
  );

  const outcome = await runHandOff(home, launcher, 1_000);

  assert.equal(outcome.result, null);
  assert.match(outcome.problem, /не ответил за 1 с/);
  assert.equal(await exists(lockDir), false);
  assert.equal(processAlive(Number(await readFile(pidFile, 'utf8'))), false);
});

/** the command line of a process, as ps shows it */
function commandOf(pid: number): string {
  return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim();
}

/** the real content of this repository as the shell's bundle, for a launch that starts a real server */
async function realBundle(bundled: string): Promise<void> {
  execFileSync('chmod', ['-R', 'u+w', bundled]);
  for (const dir of ['server', 'shared', 'cli', 'skills']) await cp(path.join(ROOT_DIR, dir), path.join(bundled, dir), { recursive: true });
}

function stopServerAfter(t: TestContext, port: number): void {
  t.after(async () => {
    const health: unknown = await fetch(`http://127.0.0.1:${port}/api/health`).then(response => response.json(), () => null);
    if (typeof health === 'object' && health !== null && 'pid' in health && typeof health.pid === 'number') process.kill(health.pid);
  });
}

test('запускальщик текущей версии напечатал непонятное — запускает встроенный, сломанная версия падает, работает встроенная', { skip: WIN_SKIP && 'запускальщик настоящим процессом: на Windows он трогает PATH и профиль runner-а, а launchEnv подменяет только HOME; ещё ps и chmod' }, async t => {
  const { home, bundled, paths } = await setup(t);
  await realBundle(bundled);
  const broken = versionDir(paths, '2026.12.25');
  // its server/main.ts is empty: the server ends at once
  await fullVersion(broken, '2026.12.25');
  await writeFile(path.join(broken, 'server', 'program-launch-main.ts'), `console.log('всё хорошо');\n`);
  await writeCurrent(paths, '2026.12.25');
  const port = await freePort();
  stopServerAfter(t, port);

  const result = await runLaunch(launchEnv(home, port), bundled);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, `${JSON.stringify({ url: `http://localhost:${port}`, links: 'system' })}\n`);
  const health: unknown = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
  assert.ok(typeof health === 'object' && health !== null && 'version' in health);
  assert.equal(health.version, BUNDLED);
  assert.equal(await readCurrent(paths), '2026.12.25');
  const log = await readFile(path.join(home, 'logs', 'launch.log'), 'utf8');
  assert.match(log, /Запускальщик версии 2026\.12\.25 не справился \(непонятный ответ: всё хорошо/);
  assert.match(log, /на этот раз запускаю 2026\.12\.20, app\/current не меняю/);
});

test('запускальщик текущей версии упал и встроенный не смог — оба текста в stderr, код 1', { skip: WIN_SKIP && 'запускальщик настоящим процессом: на Windows он трогает PATH и профиль runner-а, а launchEnv подменяет только HOME; ещё ps и chmod' }, async t => {
  const { home, bundled, paths } = await setup(t);
  const broken = versionDir(paths, '2026.12.25');
  await fullVersion(broken, '2026.12.25');
  await writeFile(path.join(broken, 'server', 'program-launch-main.ts'), `console.error('сломанный запускальщик'); process.exit(1);\n`);
  await writeCurrent(paths, '2026.12.25');
  const foreign = createServer((_req, res) => res.end('не Worklog'));
  foreign.listen(0, '127.0.0.1');
  await once(foreign, 'listening');
  t.after(() => foreign.close());
  const address = foreign.address();
  assert.ok(typeof address === 'object' && address !== null);

  const result = await runLaunch(launchEnv(home, address.port), bundled);

  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, `сломанный запускальщик\nПорт ${address.port} занят другой программой\n`);
});

test('новая программа ещё скачивается — запуск не ждёт', async t => {
  const { home, bundled, paths } = await setup(t);
  await mkdir(paths.logs, { recursive: true });
  await writeFile(path.join(paths.logs, 'update.json'), JSON.stringify({ phase: 'running', startedAt: new Date().toISOString(), pid: process.pid, downloading: true }));
  const server = fakeServer(home);
  const messages: string[] = [];

  await launchProgram(deps(home, bundled, server, { log: message => void messages.push(message) }));

  assert.deepEqual(server.state.starts, [BUNDLED]);
  assert.ok(!messages.some(message => message.includes('Идёт обновление')));
});
