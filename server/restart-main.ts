// node server/restart-main.ts [--pid <server pid>] — started detached after a setting changed: the server reads settings only on start.
import { parseArgs } from 'node:util';
import { LOGS_DIR, PORT, ROOT_DIR } from './config.ts';
import { worklogHealth } from './doctor.ts';
import { healthy, listenerPid, startServer, stopServer } from './server-process.ts';

const START_WAIT_MS = 30_000;
const log = (message: string): void => console.log(`${new Date().toISOString()} ${message}`);

const { values } = parseArgs({ options: { pid: { type: 'string' } }, strict: true });

try {
  if ((await worklogHealth(PORT)) !== 'worklog') {
    log('Перезапуск не нужен: Worklog не запущен');
  } else {
    const pid = values.pid === undefined ? await listenerPid(PORT) : Number(values.pid);
    await stopServer(PORT, pid ?? 0);
    await startServer(ROOT_DIR, LOGS_DIR, process.env, log);
    log((await healthy(PORT, START_WAIT_MS)) ? 'Worklog перезапущен с новыми настройками' : 'Worklog не ответил после перезапуска');
  }
} catch (error) {
  log(`Перезапуск прерван: ${error instanceof Error ? error.message : String(error)}`);
}
