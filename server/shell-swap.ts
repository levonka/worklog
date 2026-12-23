import { access, constants, mkdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { ReleaseManifest, ReleaseShell, UpdateRun } from '../shared/model.ts';
import { compareVersions, RELEASE_SHELLS, releaseCheckOf, SHELL_NOT_SHOWN, updateFailureText, VERSION_PATTERN } from '../shared/model.ts';
import type { ProgramPaths } from './content-dir.ts';
import { readCurrent, writeCurrent } from './content-dir.ts';
import { restoreSnapshot, takeSnapshot } from './data-snapshot.ts';
import { errorMessage, writeJsonAtomic } from './fs-utils.ts';
import { isRecord } from './guards.ts';
import type { Platform } from './platform.ts';
import { noSpace, NO_SPACE } from './update-program.ts';

const WINDOW_WAIT_MS = 60_000;
// the first start after an install goes through the antivirus, and there is no way back to hurry to
const WIN_WINDOW_WAIT_MS = 180_000;
const READY_NAME = 'shell.json';
const APP_NAME = 'Worklog.app';
/** beside the program: a rename within one folder never copies and never leaves half a program */
const STAGE_NAME = '.Worklog-update';
const DOWNLOADS: Record<ReleaseShell, string> = { 'mac-arm64': 'Worklog-mac-arm64.zip', 'mac-x64': 'Worklog-mac-x64.zip', 'win-x64': 'Worklog-setup-win-x64.exe' };

const BROKEN = 'загруженная программа повреждена';
const NOT_FOUND = 'загруженная программа не найдена, обновите Worklog ещё раз';
const MOVED = 'программу Worklog перенесли, обновите её ещё раз';
const NOT_OPENED = 'новая программа не открылась';

/** what the replacement does to the system, so tests can stand in for it */
export interface ShellDeps {
  platform: Platform;
  arch: string;
  paths: ProgramPaths;
  dataDir: string;
  /** Worklog.app or Worklog.exe of this program; null when it is not found */
  app(): Promise<string | null>;
  /** the version of the program standing there; null when it does not say */
  installed(app: string): Promise<string | null>;
  /** the Windows program has all it needs to start */
  intact(app: string): Promise<boolean>;
  /** no launch deploys or starts a server meanwhile; throws when a launch holds on for too long */
  locked<T>(fn: () => Promise<T>): Promise<T>;
  download(url: string, file: string): Promise<void>;
  sha256(file: string): Promise<string>;
  /** the zip of the Mac program into the folder */
  extract(archive: string, dir: string): Promise<void>;
  /** the Mac program is whole, ours and of that version; throws otherwise */
  verify(app: string, version: string): Promise<void>;
  /** the old program back in its place */
  restore(from: string, to: string): Promise<void>;
  /** asks the program's window to close and waits; `force` ends all that runs from the program, its launcher too. True when it is gone or was not open */
  closeWindow(app: string, force: boolean): Promise<boolean>;
  stopServer(): Promise<void>;
  /** the Windows installer, silently; throws when it failed */
  install(installer: string): Promise<void>;
  open(app: string): Promise<void>;
  /** a window is connected to the server */
  windowUp(timeoutMs: number): Promise<boolean>;
  writeRun(run: UpdateRun): Promise<void>;
  now(): Date;
  log(message: string): void;
}

/** the program downloaded and checked, waiting for the window to close */
interface ReadyShell {
  version: string;
  app: string;
  /** the Windows installer; null on the Mac, where the program lies unpacked beside the old one */
  installer: string | null;
  sha256: string;
}

export function releaseShellOf(platform: Platform, arch: string): ReleaseShell | null {
  return RELEASE_SHELLS.find(shell => shell === `${platform}-${arch}`) ?? null;
}

/** the program around the bundled content; null when the content lies elsewhere */
export function shellAppOf(platform: Platform, bundled: string): string | null {
  if (platform === 'win') return path.win32.join(path.win32.dirname(bundled), 'Worklog.exe');
  const app = path.posix.resolve(bundled, '..', '..', '..');
  return app.endsWith('.app') && bundled.startsWith(`${app}/Contents/Resources/`) ? app : null;
}

const stageOf = (app: string): string => path.join(path.dirname(app), STAGE_NAME);
const readyFile = (paths: ProgramPaths): string => path.join(paths.downloads, READY_NAME);

async function readReady(paths: ProgramPaths): Promise<ReadyShell | null> {
  const raw: unknown = await readFile(readyFile(paths), 'utf8')
    .then((text): unknown => JSON.parse(text))
    .catch(() => null);
  if (!isRecord(raw) || typeof raw.version !== 'string' || !VERSION_PATTERN.test(raw.version) || typeof raw.app !== 'string' || typeof raw.sha256 !== 'string') return null;
  return { version: raw.version, app: raw.app, sha256: raw.sha256, installer: typeof raw.installer === 'string' ? raw.installer : null };
}

/** the reason for the user, the cause for the log */
async function step(deps: ShellDeps, reason: string, action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch (error) {
    deps.log(`${reason}: ${errorMessage(error)}`);
    throw new Error(noSpace(error) ? NO_SPACE : reason);
  }
}

/** downloads the program of the release and checks it; the working one is not touched. Throws the reason for the user */
export async function prepareShell(deps: ShellDeps, manifest: ReleaseManifest): Promise<void> {
  const { paths, platform } = deps;
  const kind = releaseShellOf(platform, deps.arch);
  const file = kind === null ? undefined : manifest.shells[kind];
  if (kind === null || file === undefined) throw new Error('в выпуске нет программы для этого компьютера');
  const app = await deps.app();
  if (app === null) throw new Error('не нашлась установленная программа');
  // macOS runs an app opened right from «Загрузки» from a read-only copy
  if (app.includes('/AppTranslocation/')) throw new Error('перенесите Worklog в «Программы» и откройте оттуда');
  // found out while the window is still open
  if (platform === 'mac') await step(deps, 'нет прав заменить программу', () => Promise.all([app, path.dirname(app)].map(item => access(item, constants.W_OK))));
  const download = path.join(paths.downloads, DOWNLOADS[kind]);
  const stage = stageOf(app);
  try {
    await step(deps, 'не удалось скачать новую программу', async () => {
      await mkdir(paths.downloads, { recursive: true });
      await deps.download(file.url, download);
    });
    await step(deps, BROKEN, async () => {
      const sum = await deps.sha256(download);
      if (sum !== file.sha256) throw new Error(`сумма ${sum} вместо ${file.sha256}`);
      if (platform !== 'mac') return;
      await rm(stage, { recursive: true, force: true });
      await mkdir(stage);
      await deps.extract(download, stage);
      await deps.verify(path.join(stage, APP_NAME), manifest.version);
      await rm(download, { force: true });
    });
    const ready: ReadyShell = { version: manifest.version, app, installer: platform === 'win' ? download : null, sha256: file.sha256 };
    await step(deps, 'не удалось подготовить новую программу', () => writeJsonAtomic(readyFile(paths), ready));
  } catch (error) {
    await rm(download, { force: true }).catch(() => undefined);
    if (platform === 'mac') await rm(stage, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * closes the window, puts the prepared program in place of the old one and opens it. On the Mac the old one comes back when the new
 * one shows no window; the Windows installer has no way back, and stays on the disk after a failure
 */
export async function swapShell(deps: ShellDeps, startedAt: string): Promise<UpdateRun> {
  const { paths } = deps;
  const quietly = (what: string) => (error: unknown) => deps.log(`${what}: ${errorMessage(error)}`);
  const finish = async (error?: string): Promise<UpdateRun> => {
    const over = { startedAt, finishedAt: deps.now().toISOString(), shell: true as const };
    const run: UpdateRun = error === undefined ? { phase: 'done', ...over } : { phase: 'failed', ...over, error };
    deps.log(error === undefined ? 'Программа заменена' : updateFailureText(run));
    await deps.writeRun(run).catch(quietly('Итог не записан'));
    return run;
  };

  const ready = await readReady(paths);
  if (ready === null) return finish(NOT_FOUND);
  const { app, version, installer } = ready;
  const stage = stageOf(app);
  const old = path.join(stage, 'old.app');
  const clean = async (): Promise<void> => {
    await rm(readyFile(paths), { force: true }).catch(quietly('Пометка не удалена'));
    if (installer === null) await rm(stage, { recursive: true, force: true }).catch(quietly('Временная папка не удалена'));
  };
  const putBack = (): Promise<boolean> =>
    deps.restore(old, app).then(
      () => true,
      error => {
        quietly('Прежняя программа не возвращена')(error);
        return false;
      },
    );
  const reopen = (): Promise<void> => deps.open(app).catch(quietly('Программа не открылась'));

  // it may have waited for days: by now the user could have put a newer program there or moved this one
  if ((await deps.app().catch(() => null))?.normalize() !== app.normalize()) {
    await clean();
    if (installer !== null) await rm(installer, { force: true }).catch(quietly('Установщик не удалён'));
    return finish(MOVED);
  }
  const standing = await deps.installed(app).catch(() => null);
  if (standing !== null && VERSION_PATTERN.test(standing) && compareVersions(standing, version) >= 0) {
    await clean();
    if (installer !== null) await rm(installer, { force: true }).catch(quietly('Установщик не удалён'));
    return finish();
  }

  try {
    if (installer === null) await deps.verify(path.join(stage, APP_NAME), version);
    else if ((await deps.sha256(installer)) !== ready.sha256) throw new Error('сумма не сошлась');
  } catch (error) {
    quietly(BROKEN)(error);
    await clean();
    return finish(BROKEN);
  }
  if (!(await deps.closeWindow(app, false).catch(() => false))) {
    await clean();
    return finish('окно Worklog не закрылось');
  }

  let before: string | null = null;
  let snapshot: string | null = null;
  let moved = false;
  let reason = 'не удалось остановить сервер Worklog';
  try {
    // it remembers the old program's version, and nothing writes data once it is down
    await deps.stopServer();
    // opened again meanwhile: its launcher waits for this update and holds the files of the program
    if (!(await deps.closeWindow(app, true))) deps.log('Что-то ещё работает из папки программы');
    reason = 'нет снимка данных';
    before = await readCurrent(paths);
    // a newer content inside the program may convert the data
    if (before === null || compareVersions(version, before) > 0) snapshot = await takeSnapshot(deps.dataDir, paths.snapshots, deps.now());
    if (installer === null) {
      reason = 'не удалось заменить программу';
      await rename(app, old);
      moved = true;
      await rename(path.join(stage, APP_NAME), app);
    } else {
      reason = `установщик не сработал, его можно запустить самому: ${installer}`;
      await deps.install(installer);
    }
  } catch (error) {
    quietly(reason)(error);
    if (moved && !(await putBack())) return finish(`${reason}, прежняя лежит в ${old}`);
    await clean();
    const run = await finish(reason);
    // the installer clears the old files first: a program left without them only says it is damaged
    if (installer !== null && !(await deps.intact(app))) await deps.open(installer).catch(quietly('Установщик не открылся'));
    else await reopen();
    return run;
  }

  // before it opens: a launch waits while an update runs, and this one waits for the window
  const done = await finish();
  const opened = await deps.open(app).then(
    () => deps.windowUp(installer === null ? WINDOW_WAIT_MS : WIN_WINDOW_WAIT_MS),
    error => {
      quietly(NOT_OPENED)(error);
      return false;
    },
  );
  if (opened) {
    if (installer !== null) await rm(installer, { force: true }).catch(quietly('Установщик не удалён'));
    await clean();
    return done;
  }
  if (installer !== null) {
    await clean();
    return finish(SHELL_NOT_SHOWN);
  }

  await deps.closeWindow(app, true).catch(quietly('Новая программа не закрылась'));
  const undo = async (): Promise<boolean> => {
    await deps.stopServer().catch(quietly('Сервер не остановлен'));
    await rename(app, path.join(stage, APP_NAME)).catch(quietly('Новая программа не убрана'));
    const returned = await putBack();
    if (snapshot !== null && before !== null && (await readCurrent(paths).catch(() => null)) !== before) {
      await writeCurrent(paths, before).catch(quietly('app/current не возвращён'));
      await restoreSnapshot(snapshot, deps.dataDir).catch(quietly('Данные не возвращены'));
    }
    return returned;
  };
  // undo keeps its own failures, so a refusal here is the lock's
  const back = await deps.locked(undo).catch(error => {
    quietly('Запуск не дождался')(error);
    return undo();
  });
  // without the way back the old program stays in the folder beside
  if (back) await clean();
  const failed = await finish(back ? NOT_OPENED : `${NOT_OPENED}, прежняя лежит в ${old}`);
  if (back) await reopen();
  return failed;
}

export interface FullUpdateDeps {
  latest(): Promise<ReleaseManifest>;
  /** the content in use now */
  content(): Promise<string | null>;
  /** the version of the program around it; null when it does not say */
  shell: string | null;
  updateContent(latest: () => Promise<ReleaseManifest>, writeRun: (run: UpdateRun) => Promise<void>): Promise<UpdateRun>;
  prepare(manifest: ReleaseManifest): Promise<void>;
  writeRun(run: UpdateRun): Promise<void>;
  now(): Date;
  log(message: string): void;
}

/** the content first, with its own way back; then the program, downloaded while the window is open. Only the last result is written */
export async function runUpdateWithShell(deps: FullUpdateDeps, startedAt: string): Promise<void> {
  const [manifest, content] = await Promise.all([deps.latest().catch(() => null), deps.content().catch(() => null)]);
  // the content update words these failures itself
  if (manifest === null || content === null) {
    await deps.updateContent(deps.latest, deps.writeRun);
    return;
  }
  const check = releaseCheckOf(manifest, content, deps.shell);
  if (check !== 'shell' && check !== 'new-shell') {
    const shellNext = releaseCheckOf(manifest, manifest.version, deps.shell) === 'shell';
    const run = await deps.updateContent(async () => manifest, async result => (shellNext && result.phase === 'done' ? undefined : deps.writeRun(result)));
    if (!shellNext || run.phase !== 'done') return;
  }
  try {
    await deps.prepare(manifest);
    await deps.writeRun({ phase: 'ready', startedAt, shell: true });
  } catch (error) {
    const failed: UpdateRun = { phase: 'failed', startedAt, finishedAt: deps.now().toISOString(), error: errorMessage(error), shell: true };
    deps.log(updateFailureText(failed));
    await deps.writeRun(failed);
  }
}
