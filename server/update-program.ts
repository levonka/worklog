import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import type { ReleaseManifest, UpdateRun } from '../shared/model.ts';
import { UPDATE_HEALTH_MS, UPDATE_STUCK, VERSION_PATTERN, releaseCheckOf, updateFailureText } from '../shared/model.ts';
import type { ProgramPaths } from './content-dir.ts';
import { missingFiles, NEXT_SUFFIX, pruneVersions, readCurrent, versionDir, writeCurrent } from './content-dir.ts';
import { restoreSnapshot, takeSnapshot } from './data-snapshot.ts';
import { errorMessage, isErrorCode, renameWithRetry } from './fs-utils.ts';
import { UNSIGNED_RELEASE } from './release-check.ts';

const run = promisify(execFile);
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const EXTRACT_TIMEOUT_MS = 5 * 60_000;

/** everything the update of the installed program does outside its folder, so tests can stand in for the network and the server */
export interface ProgramUpdateDeps {
  paths: ProgramPaths;
  dataDir: string;
  profilePath: string;
  /** the version of the shell around the program; null when it does not say */
  shell: string | null;
  latest(): Promise<ReleaseManifest>;
  download(url: string, file: string): Promise<void>;
  sha256(file: string): Promise<string>;
  extract(archive: string, dir: string): Promise<void>;
  /** the CLI of that version in app/<version> */
  cli(version: string, args: string[]): Promise<{ code: number; output: string }>;
  stopServer(): Promise<void>;
  /** nobody listens on the server's port */
  portFree(): Promise<boolean>;
  /** the server of that version in app/<version> */
  startServer(version: string): Promise<void>;
  /** the server on the port answers, and it is that version */
  healthy(timeoutMs: number, version: string): Promise<boolean>;
  /** the program's command and skills of the version just switched to; its failure only goes to the log */
  afterSwitch(version: string): Promise<void>;
  writeRun(run: UpdateRun): Promise<void>;
  now(): Date;
  log(message: string): void;
}

const PROFILE_OLD = 3;
const NEEDS_PROFILE = 'нужен новый профиль компании';
const BROKEN = 'архив новой версии повреждён';
const NOT_DOWNLOADED = 'не удалось скачать новую версию';
export const NO_SPACE = 'не хватает места на диске';

class StepFailed extends Error {}

/** ENOSPC of node, or the system tar saying the same in its output */
export function noSpace(error: unknown): boolean {
  const stderr = typeof error === 'object' && error !== null && 'stderr' in error && typeof error.stderr === 'string' ? error.stderr : '';
  return isErrorCode(error, 'ENOSPC') || /No space left on device/i.test(`${errorMessage(error)} ${stderr}`);
}

/** the version a release stamped into the package.json of its content; null without one */
async function stampedVersion(dir: string): Promise<string | null> {
  try {
    const raw: unknown = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
    return typeof raw === 'object' && raw !== null && 'version' in raw && typeof raw.version === 'string' ? raw.version : null;
  } catch {
    return null;
  }
}

/** the response body into the file as it comes; a cut connection or a timeout rejects */
export async function downloadFile(url: string, file: string, timeoutMs = DOWNLOAD_TIMEOUT_MS): Promise<void> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok || response.body === null) throw new Error(`${url}: ответ ${response.status}`);
    await pipeline(response.body, createWriteStream(file));
  } catch (error) {
    await rm(file, { force: true });
    throw error;
  }
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** the system tar: bsdtar on the mac, the one of Windows itself there */
export async function extractTar(archive: string, dir: string): Promise<void> {
  // entries are trusted by the signed SHA-256; tar itself refuses `..` and absolute paths besides
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
  await run(tar, ['-xzf', archive, '-C', dir], { timeout: EXTRACT_TIMEOUT_MS, windowsHide: true });
}

/** the newest release unpacked beside the current version and switched to; whatever fails, the previous version is left working */
export async function runProgramUpdate(deps: ProgramUpdateDeps, startedAt: string): Promise<UpdateRun> {
  const profileCopy = path.join(deps.paths.logs, 'profile-before-update.json');
  let profileSaved = false;

  const finish = async (result: UpdateRun): Promise<UpdateRun> => {
    // logs/update.log keeps the outcome too: the run file is replaced by the next update
    deps.log(result.phase === 'done' ? 'Обновление прошло' : updateFailureText(result));
    await deps.writeRun(result).catch(error => deps.log(`Итог обновления не записан: ${errorMessage(error)}`));
    return result;
  };
  const failed = (error: string, dataRestored = false): UpdateRun => ({
    phase: 'failed',
    startedAt,
    finishedAt: deps.now().toISOString(),
    error,
    ...(dataRestored ? { dataRestored: true } : {}),
  });
  const step = async (reason: string, action: () => Promise<unknown>): Promise<void> => {
    try {
      await action();
    } catch (error) {
      deps.log(`${reason}: ${errorMessage(error)}`);
      throw new StepFailed(noSpace(error) ? NO_SPACE : reason);
    }
  };
  const quietly = (what: string) => (error: unknown) => deps.log(`${what}: ${errorMessage(error)}`);
  // the copy is the company profile: it goes once the profile is back; kept only when it could not be put back
  const restoreProfile = async (): Promise<void> => {
    if (!profileSaved) return;
    const restored = await copyFile(profileCopy, deps.profilePath).then(
      () => true,
      error => {
        quietly('Профиль не возвращён')(error);
        return false;
      },
    );
    if (restored) await rm(profileCopy, { force: true }).catch(quietly('Копия профиля не удалена'));
  };

  const previous = await readCurrent(deps.paths).catch(() => null);
  if (previous === null) return finish(failed('не удалось прочитать версию Worklog'));
  let manifest: ReleaseManifest;
  try {
    manifest = await deps.latest();
  } catch (error) {
    deps.log(`Выпуск не прочитан: ${errorMessage(error)}`);
    return finish(failed(errorMessage(error) === UNSIGNED_RELEASE ? UNSIGNED_RELEASE : NOT_DOWNLOADED));
  }
  // it names folders below: nothing but a version may reach path.join
  if (!VERSION_PATTERN.test(manifest.version)) return finish(failed(NOT_DOWNLOADED));
  // the check behind the button may be hours old
  const check = releaseCheckOf(manifest, previous, deps.shell);
  if (check === 'new-shell') return finish(failed('нужна новая программа Worklog — скачайте её со страницы выпуска'));
  if (check === 'none') return finish(failed('новой версии нет'));

  const version = manifest.version;
  const target = versionDir(deps.paths, version);
  const next = `${target}${NEXT_SUFFIX}`;
  const archive = path.join(deps.paths.downloads, `worklog-content-${version}.tar.gz`);
  // newer than the current one, so neither the running version nor the one kept for a rollback
  const removeNew = (): Promise<unknown> =>
    Promise.all([rm(next, { recursive: true, force: true }), rm(target, { recursive: true, force: true }), rm(archive, { force: true })]).catch(quietly('Новая версия не удалена'));
  let stopped = false;
  let snapshot = '';

  try {
    await step(NOT_DOWNLOADED, async () => {
      await mkdir(deps.paths.downloads, { recursive: true });
      await deps.download(manifest.content.url, archive);
    });
    await step(BROKEN, async () => {
      const sum = await deps.sha256(archive);
      if (sum !== manifest.content.sha256) throw new Error(`сумма ${sum} вместо ${manifest.content.sha256}`);
    });
    await step(BROKEN, async () => {
      await rm(next, { recursive: true, force: true });
      await mkdir(next, { recursive: true });
      await deps.extract(archive, next);
      const [missing] = await missingFiles(next);
      if (missing !== undefined) throw new Error(`нет ${missing}`);
      const stamped = await stampedVersion(next);
      if (stamped !== version) throw new Error(`в архиве версия ${stamped ?? 'без номера'} вместо ${version}`);
      await rm(target, { recursive: true, force: true });
      await renameWithRetry(next, target);
    });
    const updateProfile = async (): Promise<void> => {
      await mkdir(path.dirname(profileCopy), { recursive: true });
      await copyFile(deps.profilePath, profileCopy);
      profileSaved = true;
      const updated = await deps.cli(version, ['profile', 'update']);
      if (updated.code !== 0) throw new Error(updated.output);
    };
    if ((await deps.cli(version, ['profile', 'check'])).code === PROFILE_OLD) {
      await step(NEEDS_PROFILE, updateProfile);
    } else {
      // the company may have changed its profile without a new format: a failed fetch keeps the one that works
      await updateProfile().catch(async error => {
        quietly('Профиль не обновлён')(error);
        await restoreProfile();
        profileSaved = false;
      });
    }
    await step('не удалось остановить прежний сервер', () => deps.stopServer());
    stopped = true;
    // after the stop: nothing writes data any more, so a rollback loses nothing
    await step('нет снимка данных', async () => {
      await mkdir(deps.dataDir, { recursive: true });
      snapshot = await takeSnapshot(deps.dataDir, deps.paths.snapshots, deps.now());
    });
  } catch (error) {
    await removeNew();
    await restoreProfile();
    const result = await finish(failed(error instanceof StepFailed ? error.message : errorMessage(error)));
    if (stopped) await deps.startServer(previous).catch(quietly('Прежняя версия не стартовала'));
    return result;
  }

  let started = false;
  try {
    await writeCurrent(deps.paths, version);
    await deps.startServer(version);
    started = true;
  } catch (error) {
    quietly('Новая версия не стартовала')(error);
  }
  if (started && (await deps.healthy(UPDATE_HEALTH_MS, version))) {
    await deps.afterSwitch(version).catch(quietly('Команда и навыки не обновлены'));
    await pruneVersions(deps.paths, [version, previous]).catch(quietly('Старые версии не удалены'));
    await rm(archive, { force: true }).catch(quietly('Загрузка не удалена'));
    await rm(profileCopy, { force: true }).catch(quietly('Копия профиля не удалена'));
    return finish({ phase: 'done', startedAt, finishedAt: deps.now().toISOString() });
  }

  const stoppedNew = await deps.stopServer().then(
    () => true,
    async error => {
      quietly('Новая версия не остановлена')(error);
      return deps.portFree().catch(() => false);
    },
  );
  if (!stoppedNew) {
    // its data and its code stay under it: the shell starts the previous version after a restart
    await writeCurrent(deps.paths, previous).catch(quietly('app/current не возвращён'));
    await rm(archive, { force: true }).catch(quietly('Загрузка не удалена'));
    await restoreProfile();
    return finish(failed(UPDATE_STUCK));
  }
  const switchedBack = await writeCurrent(deps.paths, previous).then(
    () => true,
    error => {
      quietly('app/current не возвращён')(error);
      return false;
    },
  );
  // app/current may still name the new version: then its folder is all the shell can start
  if (switchedBack) await removeNew();
  await restoreProfile();
  const dataRestored = await restoreSnapshot(snapshot, deps.dataDir).catch(error => {
    quietly('Данные не возвращены')(error);
    return false;
  });
  // recorded before the old server starts: it reads the file, and it may not start at all
  const result = await finish(failed('новая версия не запустилась', dataRestored));
  await deps.startServer(previous).catch(quietly('Прежняя версия не стартовала'));
  return result;
}
