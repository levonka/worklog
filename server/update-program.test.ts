import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ReleaseManifest, UpdateRun } from '../shared/model.ts';
import { UPDATE_STUCK } from '../shared/model.ts';
import { readCurrent, versionDir, writeCurrent } from './content-dir.ts';
import { programPaths } from './install-mode.ts';
import type { ProgramUpdateDeps } from './update-program.ts';
import { downloadFile, extractTar, runProgramUpdate, sha256File } from './update-program.ts';

const STARTED = '2026-12-14T12:00:00.000Z';
const OLD = '2026.12.10';
const NEW = '2026.12.20';

async function exists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false,
  );
}

/** the folder of the program as a user with a Cyrillic name and a space would have it */
async function programDir(t: TestContext): Promise<{ dir: string; paths: ReturnType<typeof programPaths> }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-program-update-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, paths: programPaths(path.join(dir, 'Мой Worklog')) };
}

/** a content archive built by the system tar; `without` leaves one of the required files out, `stamped` is the version in its package.json */
async function contentArchive(dir: string, without?: string, stamped = NEW): Promise<{ archive: string; sha256: string }> {
  const source = path.join(dir, 'source');
  const files = ['server/main.ts', 'cli/worklog.ts', 'web/dist/web/browser/index.html', 'package.json'];
  for (const file of files.filter(item => item !== without)) {
    await mkdir(path.join(source, path.dirname(file)), { recursive: true });
    await writeFile(path.join(source, file), file === 'package.json' ? JSON.stringify({ name: 'worklog', version: stamped }) : `${NEW} ${file}`);
  }
  const archive = path.join(dir, 'content.tar.gz');
  const tops = [...new Set(files.filter(item => item !== without).map(file => file.split('/')[0]))];
  execFileSync('tar', ['-czf', archive, '-C', source, ...tops], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  return { archive, sha256: createHash('sha256').update(await readFile(archive)).digest('hex') };
}

interface Setup {
  paths: ReturnType<typeof programPaths>;
  dataDir: string;
  profilePath: string;
  calls: string[];
  runs: UpdateRun[];
  deps: ProgramUpdateDeps;
}

/** app/2026.12.01 and app/2026.12.10 (current), data, a profile, and a release 2026.12.20 served by fakes */
async function setup(t: TestContext, opts: { without?: string; sha256?: string; shellMin?: string; stamped?: string } = {}, fakes: Partial<ProgramUpdateDeps> = {}): Promise<Setup> {
  const { dir, paths } = await programDir(t);
  for (const version of ['2026.12.01', OLD]) {
    await mkdir(path.join(versionDir(paths, version), 'server'), { recursive: true });
    await writeFile(path.join(versionDir(paths, version), 'server', 'main.ts'), version);
  }
  await writeCurrent(paths, OLD);
  await mkdir(paths.data, { recursive: true });
  await writeFile(path.join(paths.data, 'todos.json'), 'old todos');
  const profilePath = path.join(dir, 'Мой Worklog', 'profile.json');
  await writeFile(profilePath, 'old profile');
  const { archive, sha256 } = await contentArchive(dir, opts.without, opts.stamped);
  const manifest: ReleaseManifest = {
    version: NEW,
    shellMin: opts.shellMin ?? '2026.12.01',
    content: { url: `https://example.com/r/download/v${NEW}/worklog-content-${NEW}.tar.gz`, sha256: opts.sha256 ?? sha256 },
    shells: {},
    page: `https://example.com/r/tag/v${NEW}`,
  };

  const calls: string[] = [];
  const runs: UpdateRun[] = [];
  const deps: ProgramUpdateDeps = {
    paths,
    dataDir: paths.data,
    profilePath,
    shell: '2026.12.05',
    latest: async () => manifest,
    download: async (url, file) => {
      calls.push(`download ${url}`);
      await copyFile(archive, file);
    },
    sha256: sha256File,
    extract: extractTar,
    cli: async (version, args) => {
      calls.push(`cli ${version} ${args.join(' ')}`);
      return { code: 0, output: '' };
    },
    stopServer: async () => void calls.push('stop'),
    portFree: async () => true,
    startServer: async version => void calls.push(`start ${version}`),
    healthy: async (_timeoutMs, version) => {
      calls.push(`healthy ${version}`);
      return true;
    },
    afterSwitch: async () => undefined,
    writeRun: async run => void runs.push(run),
    now: () => new Date('2026-12-14T12:01:00.000Z'),
    log: () => {},
    ...fakes,
  };
  return { paths, dataDir: paths.data, profilePath, calls, runs, deps };
}

/** nothing of the new version is left behind and the previous one stays current */
async function untouched(s: Setup): Promise<void> {
  assert.equal(await readCurrent(s.paths), OLD);
  assert.deepEqual((await readdir(s.paths.app)).sort(), ['2026.12.01', OLD, 'current']);
  assert.deepEqual(await readdir(s.paths.downloads).catch(() => []), []);
  assert.equal(await readFile(path.join(s.dataDir, 'todos.json'), 'utf8'), 'old todos');
}

test('обновление: распаковано, переключено, старое сверх двух удалено', async t => {
  const s = await setup(t);
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.phase, 'done');
  assert.equal(run.startedAt, STARTED);
  assert.deepEqual(s.runs, [run]);
  assert.equal(await readCurrent(s.paths), NEW);
  assert.deepEqual((await readdir(s.paths.app)).sort(), [OLD, NEW, 'current']);
  assert.equal(await readFile(path.join(versionDir(s.paths, NEW), 'web', 'dist', 'web', 'browser', 'index.html'), 'utf8'), `${NEW} web/dist/web/browser/index.html`);
  assert.deepEqual(await readdir(s.paths.downloads), []);
  assert.equal((await readdir(s.paths.snapshots)).length, 1);
  assert.deepEqual(s.calls, [`download https://example.com/r/download/v${NEW}/worklog-content-${NEW}.tar.gz`, `cli ${NEW} profile check`, `cli ${NEW} profile update`, 'stop', `start ${NEW}`, `healthy ${NEW}`]);
});

test('обновление заодно скачивает свежий профиль; не скачался — остаётся прежний без копии, обновление идёт дальше', async t => {
  const fresh = await setup(t, {}, {
    cli: async (_version, args) => {
      if (args[1] === 'update') await writeFile(fresh.profilePath, 'new profile');
      return { code: 0, output: '' };
    },
  });
  assert.equal((await runProgramUpdate(fresh.deps, STARTED)).phase, 'done');
  assert.equal(await readFile(fresh.profilePath, 'utf8'), 'new profile');
  assert.equal(await exists(path.join(fresh.paths.logs, 'profile-before-update.json')), false);

  const logs: string[] = [];
  const offline = await setup(t, {}, {
    log: message => void logs.push(message),
    cli: async (_version, args) => {
      if (args[1] !== 'update') return { code: 0, output: '' };
      await writeFile(offline.profilePath, 'half-written');
      return { code: 1, output: 'нет доступа к GitLab' };
    },
  });
  const run = await runProgramUpdate(offline.deps, STARTED);

  assert.equal(run.phase, 'done');
  assert.equal(await readCurrent(offline.paths), NEW);
  assert.equal(await readFile(offline.profilePath, 'utf8'), 'old profile');
  assert.equal(await exists(path.join(offline.paths.logs, 'profile-before-update.json')), false);
  assert.ok(logs.some(line => line.startsWith('Профиль не обновлён: нет доступа к GitLab')));
  assert.ok(!logs.some(line => line.startsWith('Профиль не возвращён')));
});

test('после успешного обновления вызван afterSwitch с новой версией, до записи итога', async t => {
  const events: string[] = [];
  const s = await setup(t, {}, {
    afterSwitch: async version => void events.push(`switch ${version}`),
    writeRun: async run => void events.push(`run ${run.phase}`),
  });
  await runProgramUpdate(s.deps, STARTED);

  assert.deepEqual(events, [`switch ${NEW}`, 'run done']);
});

test('сбой afterSwitch обновление не портит: итог done, строка в лог', async t => {
  const logs: string[] = [];
  const s = await setup(t, {}, { afterSwitch: async () => Promise.reject(new Error('нет места для ссылок')), log: message => void logs.push(message) });
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.phase, 'done');
  assert.equal(await readCurrent(s.paths), NEW);
  assert.ok(logs.some(line => line.includes('нет места для ссылок')));
});

test('новая версия не поднялась — afterSwitch не вызван', async t => {
  const versions: string[] = [];
  const s = await setup(t, {}, { healthy: async () => false, afterSwitch: async version => void versions.push(version) });
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.phase, 'failed');
  assert.deepEqual(versions, []);
});

test('в архиве другая версия, чем в манифесте — архив повреждён, ничего не тронуто', async t => {
  const s = await setup(t, { stamped: '2026.12.19' });
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.error, 'архив новой версии повреждён');
  await untouched(s);
  assert.equal(s.calls.includes('stop'), false);
});

test('в архиве нет package.json — архив повреждён', async t => {
  const s = await setup(t, { without: 'package.json' });
  assert.equal((await runProgramUpdate(s.deps, STARTED)).error, 'архив новой версии повреждён');
  await untouched(s);
});

const noSpace = (): Error => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });

test('место на диске кончилось при загрузке — так и сказано, недокачанного нет', async t => {
  const s = await setup(t, {}, {
    download: async (_url, file) => {
      await writeFile(file, 'half');
      await rm(file);
      throw noSpace();
    },
  });
  assert.equal((await runProgramUpdate(s.deps, STARTED)).error, 'не хватает места на диске');
  await untouched(s);
  assert.equal(s.calls.includes('stop'), false);
});

test('место на диске кончилось при распаковке — так и сказано, распакованное удалено', async t => {
  const s = await setup(t, {}, {
    extract: async (_archive, dir) => {
      await writeFile(path.join(dir, 'half'), 'x');
      throw Object.assign(new Error('Command failed: tar'), { stderr: 'tar: server/main.ts: Write failed: No space left on device' });
    },
  });
  assert.equal((await runProgramUpdate(s.deps, STARTED)).error, 'не хватает места на диске');
  await untouched(s);
});

test('сумма не сошлась — ничего не тронуто', async t => {
  const s = await setup(t, { sha256: 'f'.repeat(64) });
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.phase, 'failed');
  assert.equal(run.error, 'архив новой версии повреждён');
  assert.equal(run.dataRestored, undefined);
  await untouched(s);
  assert.equal(s.calls.includes('stop'), false);
});

test('в архиве нет index.html — не переключаемся', async t => {
  const s = await setup(t, { without: 'web/dist/web/browser/index.html' });
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.error, 'архив новой версии повреждён');
  await untouched(s);
  assert.deepEqual(s.calls.filter(call => call === 'stop' || call.startsWith('start')), []);
});

test('в архиве нет server/main.ts — не переключаемся', async t => {
  const s = await setup(t, { without: 'server/main.ts' });
  assert.equal((await runProgramUpdate(s.deps, STARTED)).error, 'архив новой версии повреждён');
  await untouched(s);
});

test('оболочка старше shellMin — нужна новая программа', async t => {
  const s = await setup(t, { shellMin: '2026.12.15' });
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.error, 'нужна новая программа Worklog — скачайте её со страницы выпуска');
  await untouched(s);
  assert.deepEqual(s.calls, []);
});

test('выпуск без верной подписи — обновление не начинается', async t => {
  const s = await setup(t, {}, {
    latest: async () => {
      throw new Error('выпуск не подписан Worklog');
    },
  });
  assert.equal((await runProgramUpdate(s.deps, STARTED)).error, 'выпуск не подписан Worklog');
  await untouched(s);
  assert.deepEqual(s.calls, []);
});

test('обрыв загрузки — недокачанный файл удалён, сервер не останавливался', async t => {
  const s = await setup(t, {}, {
    download: async (_url, file) => {
      await writeFile(file, 'half');
      throw new Error('ECONNRESET');
    },
  });
  assert.equal((await runProgramUpdate(s.deps, STARTED)).error, 'не удалось скачать новую версию');
  await untouched(s);
  assert.equal(s.calls.includes('stop'), false);
});

test('профиль устарел и не обновился — нужен новый профиль компании, сервер не останавливался', async t => {
  const calls: string[] = [];
  const s = await setup(t, {}, {
    cli: async (version, args) => {
      calls.push(`cli ${version} ${args.join(' ')}`);
      if (args[1] === 'check') return { code: 3, output: 'профиль устарел' };
      await writeFile(s.profilePath, 'half-updated profile');
      return { code: 1, output: 'нет доступа' };
    },
  });
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.error, 'нужен новый профиль компании');
  assert.deepEqual(calls, [`cli ${NEW} profile check`, `cli ${NEW} profile update`]);
  assert.equal(s.calls.includes('stop'), false);
  assert.equal(await readFile(s.profilePath, 'utf8'), 'old profile');
  assert.equal(await exists(path.join(s.paths.logs, 'profile-before-update.json')), false);
  await untouched(s);
});

test('профиль обновился, а новая версия не поднялась — профиль прежний, его копии нет', async t => {
  const s = await setup(t, {}, {
    healthy: async () => false,
    cli: async (_version, args) => {
      if (args[1] === 'check') return { code: 3, output: '' };
      await writeFile(s.profilePath, 'new profile');
      return { code: 0, output: '' };
    },
  });
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.error, 'новая версия не запустилась');
  assert.equal(await readFile(s.profilePath, 'utf8'), 'old profile');
  assert.equal(await exists(path.join(s.paths.logs, 'profile-before-update.json')), false);
  await untouched(s);
});

test('профиль устарел и обновился — обновление идёт дальше', async t => {
  const s = await setup(t, {}, {
    cli: async (_version, args) => ({ code: args[1] === 'check' ? 3 : 0, output: '' }),
  });
  assert.equal((await runProgramUpdate(s.deps, STARTED)).phase, 'done');
  assert.equal(await readCurrent(s.paths), NEW);
});

test('прежний сервер не остановился — версия прежняя, его не перезапускаем', async t => {
  const s = await setup(t, {}, {
    stopServer: async () => {
      throw new Error('порт 4317 занят');
    },
  });
  assert.equal((await runProgramUpdate(s.deps, STARTED)).error, 'не удалось остановить прежний сервер');
  await untouched(s);
  assert.deepEqual(s.calls.filter(call => call.startsWith('start')), []);
});

test('новая версия не поднялась — прежняя версия и данные из снимка', async t => {
  const s = await setup(t, {}, { healthy: async () => false });
  s.deps.startServer = async version => {
    s.calls.push(`start ${version}`);
    if (version === NEW) await writeFile(path.join(s.dataDir, 'todos.json'), 'written by the new version');
  };
  await writeFile(s.profilePath, 'old profile');
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.phase, 'failed');
  assert.equal(run.error, 'новая версия не запустилась');
  assert.equal(run.dataRestored, true);
  assert.deepEqual(s.runs, [run]);
  await untouched(s);
  assert.equal(s.calls.at(-1), `start ${OLD}`);
  assert.deepEqual(s.calls.slice(-3), [`start ${NEW}`, 'stop', `start ${OLD}`]);
});

test('новая версия не поднялась и ничего не записала — данные не тронуты', async t => {
  const s = await setup(t, {}, { healthy: async () => false });
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.error, 'новая версия не запустилась');
  assert.equal(run.dataRestored, undefined);
  await untouched(s);
});

test('новая версия не запускается вовсе — откат как при нездоровой', async t => {
  const s = await setup(t);
  s.deps.startServer = async version => {
    s.calls.push(`start ${version}`);
    if (version === NEW) throw new Error('spawn node ENOENT');
  };
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.error, 'новая версия не запустилась');
  await untouched(s);
  assert.equal(s.calls.at(-1), `start ${OLD}`);
});

test('снимок не сделался после остановки — прежняя версия запущена снова', async t => {
  const s = await setup(t);
  await mkdir(path.dirname(s.paths.snapshots), { recursive: true });
  await writeFile(s.paths.snapshots, 'not a folder');
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.error, 'нет снимка данных');
  await untouched(s);
  assert.deepEqual(s.calls.slice(-2), ['stop', `start ${OLD}`]);
  assert.equal(s.calls.includes(`start ${NEW}`), false);
});

/** the new version writes data and then will not stop: the second stop fails */
function stuckNewServer(s: Setup, portFree: boolean): void {
  let stops = 0;
  s.deps.healthy = async () => false;
  s.deps.stopServer = async () => {
    s.calls.push('stop');
    if (++stops > 1) throw new Error('порт 4398 занят');
  };
  s.deps.portFree = async () => portFree;
  s.deps.startServer = async version => {
    s.calls.push(`start ${version}`);
    if (version === NEW) await writeFile(path.join(s.dataDir, 'todos.json'), 'written by the new version');
  };
}

test('новая версия не останавливается — её данные и папка не тронуты, прежняя не запускается', async t => {
  const s = await setup(t);
  stuckNewServer(s, false);
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.error, UPDATE_STUCK);
  assert.equal(run.dataRestored, undefined);
  assert.equal(await readCurrent(s.paths), OLD);
  assert.equal(await exists(path.join(versionDir(s.paths, NEW), 'server', 'main.ts')), true);
  assert.equal(await readFile(path.join(s.dataDir, 'todos.json'), 'utf8'), 'written by the new version');
  assert.deepEqual(await readdir(s.paths.downloads), []);
  assert.equal(s.calls.at(-1), 'stop');
});

test('остановка новой версии упала, но порт свободен — обычный откат', async t => {
  const s = await setup(t);
  stuckNewServer(s, true);
  const run = await runProgramUpdate(s.deps, STARTED);

  assert.equal(run.error, 'новая версия не запустилась');
  assert.equal(run.dataRestored, true);
  await untouched(s);
  assert.equal(s.calls.at(-1), `start ${OLD}`);
});

test('версия выпуска не по образцу — никаких путей из неё', async t => {
  const s = await setup(t);
  const manifest = await s.deps.latest();
  s.deps.latest = async () => ({ ...manifest, version: '2026.12.20/../../evil' });
  assert.equal((await runProgramUpdate(s.deps, STARTED)).error, 'не удалось скачать новую версию');
  await untouched(s);
  assert.deepEqual(s.calls, []);
});

test('без app/current не обновляемся', async t => {
  const s = await setup(t);
  await rm(s.paths.current);
  assert.equal((await runProgramUpdate(s.deps, STARTED)).error, 'не удалось прочитать версию Worklog');
  assert.deepEqual(s.calls, []);
});

test('переключение current атомарно', async t => {
  const { paths } = await programDir(t);
  assert.equal(await readCurrent(paths), null);
  await writeCurrent(paths, OLD);
  await writeCurrent(paths, NEW);

  assert.equal(await readCurrent(paths), NEW);
  assert.equal(await readFile(paths.current, 'utf8'), `${NEW}\n`);
  assert.deepEqual(await readdir(paths.app), ['current']);
  await assert.rejects(writeCurrent(paths, '../evil'));
  await writeFile(paths.current, 'garbage');
  assert.equal(await readCurrent(paths), null);
});

test('загрузка: файл целиком, ответ не 200 — ошибка', async t => {
  const { dir } = await programDir(t);
  const body = Buffer.alloc(256 * 1024, 7);
  const server = createServer((req, res) => {
    if (req.url === '/content.tar.gz') res.end(body);
    else res.writeHead(404).end('нет');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  const { port } = address;
  const file = path.join(dir, 'Мой Worklog', 'downloads', 'content.tar.gz');
  await mkdir(path.dirname(file), { recursive: true });

  await downloadFile(`http://127.0.0.1:${port}/content.tar.gz`, file);
  assert.equal(await sha256File(file), createHash('sha256').update(body).digest('hex'));
  await assert.rejects(downloadFile(`http://127.0.0.1:${port}/missing`, path.join(dir, 'missing')), /404/);
  assert.equal(await exists(path.join(dir, 'missing')), false);
});

test('загрузка: обрыв соединения — ошибка, недокачанного файла нет', async t => {
  const { dir } = await programDir(t);
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Length': '100000' });
    res.write(Buffer.alloc(1000, 1), () => res.destroy());
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  const file = path.join(dir, 'content.tar.gz');

  await assert.rejects(downloadFile(`http://127.0.0.1:${address.port}/content.tar.gz`, file));
  assert.equal(await exists(file), false);
});
