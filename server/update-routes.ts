import { readFile, rm } from 'node:fs/promises';
import type { UpdateCheckResult, UpdateRun, UpdateStatus } from '../shared/model.ts';
import { parseUpdateRun } from '../shared/model.ts';
import { HttpError } from './http.ts';
import type { Route } from './http.ts';
import { isErrorCode, writeJsonAtomic } from './fs-utils.ts';
import type { UpdateChecker } from './update-check.ts';

const OK = 200;
const ACCEPTED = 202;
const NO_CONTENT = 204;
const CONFLICT = 409;
const FAILED = 500;
const UNAVAILABLE = 503;
const OFF = 'Обновление по кнопке выключено';

/** the self-update; none (tests, the demo, WORKLOG_UPDATE_CHECK=off) answers «nothing new» and refuses to update */
export interface UpdateOptions {
  checker: UpdateChecker;
  /** the page of the newest release, where the program is downloaded by hand when the button could not replace it */
  page?: () => string | null;
  /** the code this server runs */
  version: string | null;
  /** update.json in the logs folder: the last run, shared with server/update-main.ts */
  runFile: string;
  /** starts server/update-main.ts, detached: the whole update, or with `shell` only the replacement of the program it has prepared; which writes its own pid into the run; throws when it could not start */
  launch: (startedAt: string, step?: 'shell') => void;
  /** whether that process still lives */
  alive?: (pid: number) => boolean;
  now?: () => Date;
  /** tells the open windows to reload: the run file is not among the data files they follow */
  notify?: () => void;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isErrorCode(error, 'EPERM');
  }
}

export async function readUpdateRun(update: UpdateOptions | undefined): Promise<UpdateRun | null> {
  if (update === undefined) return null;
  // a missing or broken file is no run: the window can still update and clear it
  const raw = await readFile(update.runFile, 'utf8')
    .then((text): unknown => JSON.parse(text))
    .catch(() => null);
  return parseUpdateRun(raw, (update.now ?? (() => new Date()))(), update.alive ?? processAlive);
}

export async function updateRunning(update: UpdateOptions | undefined): Promise<boolean> {
  return (await readUpdateRun(update))?.phase === 'running';
}

async function status(update: UpdateOptions | undefined): Promise<UpdateStatus> {
  if (update === undefined) return { check: 'none', version: null, run: null, page: null };
  const check = update.checker.check();
  return { check, version: update.version, run: await readUpdateRun(update), page: check === 'shell' || check === 'new-shell' ? (update.page?.() ?? null) : null };
}

/** written before the launch: the update process writes after it, its pid first and its result last */
async function launchRun(update: UpdateOptions, run: UpdateRun): Promise<UpdateRun> {
  await writeJsonAtomic(update.runFile, run);
  try {
    update.launch(run.startedAt, run.shell === true ? 'shell' : undefined);
  } catch {
    await rm(update.runFile, { force: true });
    throw new HttpError(FAILED, 'Не удалось запустить обновление');
  }
  update.notify?.();
  return run;
}

/** all outside the undo history: an update is no change of the user's data */
export function createUpdateRoutes(update: UpdateOptions | undefined): Route[] {
  // a second click arriving while the first still reads the run file
  let starting = false;
  return [
    { method: 'GET', pattern: /^\/api\/update$/, handler: async () => ({ status: OK, body: await status(update) }) },
    {
      method: 'POST',
      pattern: /^\/api\/update\/check$/,
      handler: async () => {
        if (update === undefined) throw new HttpError(UNAVAILABLE, OFF);
        // git in the clone while the update pulls and resets it could collide on its lock
        const result: UpdateCheckResult = (await updateRunning(update)) ? update.checker.check() : await update.checker.refresh();
        return { status: OK, body: { result, status: await status(update) } };
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/update$/,
      handler: async () => {
        if (update === undefined) throw new HttpError(UNAVAILABLE, OFF);
        if (starting) throw new HttpError(CONFLICT, 'Обновление уже идёт');
        // the click's time: asking GitHub below takes seconds, and the window counts from the click
        const startedAt = (update.now ?? (() => new Date()))().toISOString();
        starting = true;
        try {
          if (await updateRunning(update)) throw new HttpError(CONFLICT, 'Обновление уже идёт');
          // the clone as it is now, not as it was at the last check hours ago
          const check = await update.checker.refresh();
          if (check === 'unreachable') throw new HttpError(CONFLICT, 'Нет связи с GitHub — попробуйте позже');
          if (check === 'none') throw new HttpError(CONFLICT, 'Новой версии нет');
          if (check === 'local-changes') throw new HttpError(CONFLICT, 'В папке Worklog есть свои правки — обновите её через git');
          return { status: ACCEPTED, body: { run: await launchRun(update, { phase: 'running', startedAt }) } };
        } finally {
          starting = false;
        }
      },
    },
    {
      // the window agrees to close: the program prepared by the update takes its place
      method: 'POST',
      pattern: /^\/api\/update\/shell$/,
      handler: async () => {
        if (update === undefined) throw new HttpError(UNAVAILABLE, OFF);
        if (starting) throw new HttpError(CONFLICT, 'Обновление уже идёт');
        starting = true;
        try {
          if ((await readUpdateRun(update))?.phase !== 'ready') throw new HttpError(CONFLICT, 'Новая программа ещё не готова');
          const startedAt = (update.now ?? (() => new Date()))().toISOString();
          return { status: ACCEPTED, body: { run: await launchRun(update, { phase: 'running', startedAt, shell: true }) } };
        } finally {
          starting = false;
        }
      },
    },
    {
      method: 'DELETE',
      pattern: /^\/api\/update\/run$/,
      handler: async () => {
        if (update !== undefined && !(await updateRunning(update))) {
          await rm(update.runFile, { force: true });
          update.notify?.();
        }
        return { status: NO_CONTENT };
      },
    },
  ];
}
