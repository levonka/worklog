// node server/program-launch-main.ts --bundled <dir> --shell-version <v> [--shell-bin <dir>] [--from-current] — run by the program's shell.
// --shell-bin: the Windows shell's folder with worklog.exe and worklog-secrets.exe, copied into the program folder; a hand-off passes it in WORKLOG_SHELL_BIN.
// Prints one line of JSON { url, links } and exits 0; an error goes to stderr with code 1. Its own log is <home>/logs/launch.log.
// Never imports server/config.ts: a broken env file must come out as a message, not a stack.
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readCurrent, versionDir } from './content-dir.ts';
import type { SettingName } from './env-file.ts';
import { envFilePath, readEnvFile, settingIn } from './env-file.ts';
import { errorMessage, isErrorCode, processAlive } from './fs-utils.ts';
import { isRecord } from './guards.ts';
import { linksBrowserOf, programHome, programPaths } from './install-mode.ts';
import { platformFrom } from './platform.ts';
import type { LaunchDeps } from './program-launch.ts';
import { deployAfterUpdate, HANDOFF_TIMEOUT_MS, handOff, handOffEnv, launchProgram, programServerEnv, SHELL_BIN_ENV, withLaunchLock } from './program-launch.ts';
import { ensureRuntime, installProgramLinks, linkTargets } from './program-links.ts';
import { shellAppOf } from './shell-swap.ts';
import { listenerPid, startServer, stopServer } from './server-process.ts';

const DEFAULT_PORT = 4317;
const PROBE_TIMEOUT_MS = 2_000;
const USAGE = 'Использование: node server/program-launch-main.ts --bundled <папка> --shell-version <версия> [--shell-bin <папка>] [--from-current]';

let log = (_message: string): void => undefined;

async function health(port: number): Promise<{ version: string | null; pid: number; clients: number } | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    const body: unknown = await response.json();
    if (!isRecord(body) || body.ok !== true || typeof body.clients !== 'number') return null;
    // a server of a version before /api/health told its pid
    const pid = typeof body.pid === 'number' ? body.pid : ((await listenerPid(port)) ?? 0);
    return { version: typeof body.version === 'string' ? body.version : null, pid, clients: body.clients };
  } catch {
    return null;
  }
}

function portBusy(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(PROBE_TIMEOUT_MS, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', error => resolve(!isErrorCode(error, 'ECONNREFUSED')));
  });
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { bundled: { type: 'string' }, 'shell-version': { type: 'string' }, 'shell-bin': { type: 'string' }, 'from-current': { type: 'boolean', default: false } }, strict: true });
  const shellVersion = values['shell-version'];
  if (values.bundled === undefined || values.bundled === '' || shellVersion === undefined || shellVersion === '') throw new Error(USAGE);
  const bundled = path.resolve(values.bundled);
  const shellBinValue = values['shell-bin'] ?? process.env[SHELL_BIN_ENV];
  const shellBin = shellBinValue === undefined || shellBinValue === '' ? undefined : path.resolve(shellBinValue);
  // WORKLOG_PLATFORM only from the environment, as server/config.ts reads it
  const platform = platformFrom(process.env.WORKLOG_PLATFORM, process.platform);

  const file = readEnvFile(envFilePath());
  const get = (name: SettingName): string | undefined => settingIn(file, name);
  const home = path.resolve(programHome(platform === 'win' ? 'win32' : 'darwin', { WORKLOG_HOME: get('WORKLOG_HOME'), LOCALAPPDATA: process.env.LOCALAPPDATA }, homedir()));
  const paths = programPaths(home);
  log = message => {
    try {
      mkdirSync(paths.logs, { recursive: true });
      appendFileSync(path.join(paths.logs, 'launch.log'), `${new Date().toISOString()} ${message}\n`);
    } catch {
      // the log is a help, never a reason not to start
    }
  };
  const port = Number(get('WORKLOG_PORT') ?? DEFAULT_PORT);
  const links = linksBrowserOf('program', get('WORKLOG_LINKS_BROWSER'));

  // the copy of the shell's Node, made once under the launch lock: the server, and the update and restart it starts, outlive a moved or deleted .app
  let runtime: Promise<string> | null = null;
  const node = (): Promise<string> => (runtime ??= ensureRuntime(home, shellVersion, platform, process.execPath, log).catch(error => {
    log(`Node не скопирован: ${errorMessage(error)}`);
    return process.execPath;
  }));
  const deps: LaunchDeps = {
    home,
    bundled,
    shellVersion,
    port,
    nodePath: process.execPath,
    env: { ...process.env, WORKLOG_LINKS_BROWSER: links },
    health,
    portBusy,
    start: async versionRoot => {
      const nodePath = await node();
      // the server takes the rest of its settings from the env file itself
      const pid = await startServer(versionRoot, paths.logs, programServerEnv(process.env, { home, shellVersion, nodePath, shellApp: shellAppOf(platform, bundled) }), log, nodePath);
      return { exited: () => !processAlive(pid) };
    },
    stop: pid => stopServer(port, pid),
    afterDeploy: async version =>
      installProgramLinks({
        platform,
        home,
        version,
        nodePath: await node(),
        shellBin,
        targets: linkTargets({ ...process.env, WORKLOG_CLAUDE_BIN: get('WORKLOG_CLAUDE_BIN'), WORKLOG_CODEX_BIN: get('WORKLOG_CODEX_BIN') }, homedir()),
        log,
      }),
    now: () => new Date(),
    log,
  };

  let handedStderr = '';
  if (!values['from-current']) {
    const deployed = await withLaunchLock(home, () => deployAfterUpdate(deps));
    const current = await readCurrent(paths);
    const launcher = current === null ? '' : path.join(versionDir(paths, current), 'server', 'program-launch-main.ts');
    if (current !== null && current !== deployed && existsSync(launcher)) {
      log(`Запуск передан версии ${current}`);
      const handed = await handOff({ nodePath: process.execPath, launcher, args: ['--bundled', bundled, '--shell-version', shellVersion], env: handOffEnv(process.env, shellBin), home, timeoutMs: HANDOFF_TIMEOUT_MS });
      if (handed.result !== null) {
        process.stdout.write(`${JSON.stringify(handed.result)}\n`);
        return;
      }
      log(`Запускальщик версии ${current} не справился (${handed.problem}) — запускаю сам`);
      handedStderr = handed.stderr;
    }
  }

  try {
    const result = await launchProgram(deps);
    log(`Готово: ${result.url}`);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    if (handedStderr.trim() !== '') process.stderr.write(handedStderr.endsWith('\n') ? handedStderr : `${handedStderr}\n`);
    throw error;
  }
}

try {
  await main();
} catch (error) {
  log(`Не запустился: ${errorMessage(error)}`);
  process.stderr.write(`${errorMessage(error)}\n`);
  process.exitCode = 1;
}
