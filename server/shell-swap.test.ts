import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ReleaseManifest, UpdateRun } from '../shared/model.ts';
import { updateFailureText } from '../shared/model.ts';
import { readCurrent, writeCurrent } from './content-dir.ts';
import { programPaths } from './install-mode.ts';
import { prepareShell, releaseShellOf, runUpdateWithShell, shellAppOf, swapShell } from './shell-swap.ts';
import type { ShellDeps } from './shell-swap.ts';

const STARTED = '2026-12-23T12:00:00.000Z';
const OLD = '2026.12.18';
const NEW = '2026.12.25';
const SUM = 'a'.repeat(64);
const FILE = { url: 'https://example.com/shell', sha256: SUM };
const MANIFEST: ReleaseManifest = { version: NEW, shellMin: '2026.12.01', shell: NEW, content: FILE, shells: { 'mac-arm64': FILE, 'win-x64': FILE }, page: 'https://example.com/page' };

const exists = (file: string): Promise<boolean> =>
  access(file).then(
    () => true,
    () => false,
  );

interface Setup {
  deps: ShellDeps;
  app: string;
  calls: string[];
  runs: UpdateRun[];
  /** the version of the program standing in its place */
  installed(): Promise<string>;
}

/** Worklog.app of the old version in «Программы», the content NEW and the data; the new program «downloads» as a folder */
async function setup(t: TestContext, fakes: Partial<ShellDeps> = {}, current = NEW): Promise<Setup> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-shell-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = programPaths(path.join(dir, 'Мой Worklog'));
  const app = path.join(dir, 'Мои программы', 'Worklog.app');
  await mkdir(app, { recursive: true });
  await writeFile(path.join(app, 'version'), OLD);
  await mkdir(paths.data, { recursive: true });
  await writeFile(path.join(paths.data, 'todos.json'), 'old todos');
  await mkdir(paths.app, { recursive: true });
  await writeCurrent(paths, current);
  const calls: string[] = [];
  const runs: UpdateRun[] = [];
  const deps: ShellDeps = {
    platform: 'mac',
    arch: 'arm64',
    paths,
    dataDir: paths.data,
    app: async () => app,
    installed: async target => readFile(path.join(target, 'version'), 'utf8'),
    intact: async () => true,
    locked: async fn => {
      calls.push('lock');
      return fn().finally(() => calls.push('unlock'));
    },
    download: async (_url, file) => writeFile(file, NEW),
    sha256: async () => SUM,
    extract: async (_archive, target) => {
      await mkdir(path.join(target, 'Worklog.app'), { recursive: true });
      await writeFile(path.join(target, 'Worklog.app', 'version'), NEW);
    },
    verify: async () => undefined,
    restore: rename,
    closeWindow: async (_app, force) => {
      calls.push(force ? 'close!' : 'close');
      return true;
    },
    stopServer: async () => void calls.push('stop'),
    install: async () => void calls.push('install'),
    open: async target => void calls.push(`open ${await readFile(path.join(target, 'version'), 'utf8')} (${runs.at(-1)?.phase ?? 'нет итога'})`),
    windowUp: async () => true,
    writeRun: async run => void runs.push(run),
    now: () => new Date('2026-12-23T12:01:00.000Z'),
    log: () => undefined,
    ...fakes,
  };
  return { deps, app, calls, runs, installed: () => readFile(path.join(app, 'version'), 'utf8') };
}

const beside = async (s: Setup): Promise<string[]> => (await readdir(path.dirname(s.app))).sort();

test('файл программы — по системе и процессору, чужой компьютер — null', () => {
  assert.equal(releaseShellOf('mac', 'arm64'), 'mac-arm64');
  assert.equal(releaseShellOf('mac', 'x64'), 'mac-x64');
  assert.equal(releaseShellOf('win', 'x64'), 'win-x64');
  assert.equal(releaseShellOf('win', 'arm64'), null);
});

test('где программа — по папке вложенного содержимого', () => {
  assert.equal(shellAppOf('mac', '/Applications/Worklog.app/Contents/Resources/content'), '/Applications/Worklog.app');
  assert.equal(shellAppOf('mac', '/tmp/content'), null);
  assert.equal(shellAppOf('win', 'C:\\Users\\Аня\\AppData\\Local\\Programs\\Worklog\\content'), 'C:\\Users\\Аня\\AppData\\Local\\Programs\\Worklog\\Worklog.exe');
});

test('мак: новая программа на месте старой, окно открыто, следов нет', async t => {
  const s = await setup(t);
  await prepareShell(s.deps, MANIFEST);
  // the window is still open and nothing has moved
  assert.equal(await s.installed(), OLD);
  assert.deepEqual(s.calls, []);

  const run = await swapShell(s.deps, STARTED);
  assert.deepEqual(run, { phase: 'done', startedAt: STARTED, finishedAt: '2026-12-23T12:01:00.000Z', shell: true });
  assert.equal(await s.installed(), NEW);
  // the result is on disk before the window opens: a launch waits while an update runs
  assert.deepEqual(s.calls, ['close', 'stop', 'close!', `open ${NEW} (done)`]);
  assert.deepEqual(await beside(s), ['Worklog.app']);
  assert.deepEqual(await readdir(s.deps.paths.downloads), []);
});

test('мак: новая программа не поднялась — старая на месте и открыта', async t => {
  const s = await setup(t, { windowUp: async () => false });
  await prepareShell(s.deps, MANIFEST);
  const run = await swapShell(s.deps, STARTED);
  assert.equal(run.phase, 'failed');
  assert.equal(run.shell, true);
  assert.equal(run.error, 'новая программа не открылась');
  assert.equal(await s.installed(), OLD);
  assert.deepEqual(s.calls, ['close', 'stop', 'close!', `open ${NEW} (done)`, 'close!', 'lock', 'stop', 'unlock', `open ${OLD} (failed)`]);
  assert.deepEqual(await beside(s), ['Worklog.app']);
});

test('мак: программа принесла новое содержимое и не поднялась — содержимое и данные прежние', async t => {
  const s = await setup(
    t,
    {
      windowUp: async () => {
        await writeCurrent(s.deps.paths, NEW);
        await writeFile(path.join(s.deps.dataDir, 'todos.json'), 'new format');
        return false;
      },
    },
    OLD,
  );
  await prepareShell(s.deps, MANIFEST);
  assert.equal((await swapShell(s.deps, STARTED)).phase, 'failed');
  assert.equal(await readCurrent(s.deps.paths), OLD);
  assert.equal(await readFile(path.join(s.deps.dataDir, 'todos.json'), 'utf8'), 'old todos');
});

test('окно не закрылось — программа и сервер не тронуты', async t => {
  const s = await setup(t, { closeWindow: async () => false });
  await prepareShell(s.deps, MANIFEST);
  const run = await swapShell(s.deps, STARTED);
  assert.equal(run.error, 'окно Worklog не закрылось');
  assert.equal(await s.installed(), OLD);
  assert.deepEqual(s.calls, []);
  assert.deepEqual(await beside(s), ['Worklog.app']);
});

test('сервер не остановился — старая программа открыта снова', async t => {
  const s = await setup(t, { stopServer: async () => Promise.reject(new Error('порт занят')) });
  await prepareShell(s.deps, MANIFEST);
  const run = await swapShell(s.deps, STARTED);
  assert.equal(run.error, 'не удалось остановить сервер Worklog');
  assert.equal(await s.installed(), OLD);
  assert.deepEqual(s.calls, ['close', `open ${OLD} (failed)`]);
});

test('прежнюю программу не вернуть на место — её копия не удаляется', async t => {
  const s = await setup(t, {
    windowUp: async () => {
      // something else took the place meanwhile, and the new program is gone
      await rm(s.app, { recursive: true });
      return false;
    },
  });
  await prepareShell(s.deps, MANIFEST);
  const old = path.join(path.dirname(s.app), '.Worklog-update', 'old.app');
  const run = await swapShell(s.deps, STARTED);
  assert.equal(run.phase, 'failed');
  assert.equal((await exists(old)) || (await exists(s.app)), true);
});

test('новая не встала, а старая не вернулась — копия старой цела, и сказано, где она', async t => {
  const s = await setup(t);
  await prepareShell(s.deps, MANIFEST);
  const dir = path.dirname(s.app);
  // the new program disappears after its check; something takes the old one's place meanwhile
  s.deps.stopServer = async () => rm(path.join(dir, '.Worklog-update', 'Worklog.app'), { recursive: true });
  s.deps.restore = async () => Promise.reject(new Error('занято'));
  const run = await swapShell(s.deps, STARTED);
  assert.match(run.error ?? '', /прежняя лежит в .*old\.app/);
  assert.equal(await exists(path.join(dir, '.Worklog-update', 'old.app')), true);
});

test('подготовка: сумма не та, чужая программа, нет файла или самой программы — понятная причина, следов нет', async t => {
  const cases: [Partial<ShellDeps>, ReleaseManifest, RegExp][] = [
    [{ sha256: async () => 'b'.repeat(64) }, MANIFEST, /повреждена/],
    [{ verify: async () => Promise.reject(new Error('чужой id')) }, MANIFEST, /повреждена/],
    [{ download: async () => Promise.reject(new Error('обрыв')) }, MANIFEST, /не удалось скачать новую программу/],
    [{ download: async () => Promise.reject(Object.assign(new Error('write'), { code: 'ENOSPC' })) }, MANIFEST, /не хватает места/],
    [{ arch: 'ia32' }, MANIFEST, /нет программы для этого компьютера/],
    [{ app: async () => null }, MANIFEST, /не нашлась установленная программа/],
    [{ app: async () => '/private/var/folders/x/AppTranslocation/1/d/Worklog.app' }, MANIFEST, /перенесите Worklog в «Программы»/],
  ];
  for (const [fakes, manifest, reason] of cases) {
    const s = await setup(t, fakes);
    await assert.rejects(prepareShell(s.deps, manifest), reason);
    assert.equal(await s.installed(), OLD);
    assert.deepEqual(await beside(s), ['Worklog.app']);
    assert.deepEqual(await readdir(s.deps.paths.downloads).catch(() => []), []);
  }
});

test('готовая программа пропала или испорчена до замены — окно не закрывается', async t => {
  const s = await setup(t);
  assert.match((await swapShell(s.deps, STARTED)).error ?? '', /не найдена/);
  await prepareShell(s.deps, MANIFEST);
  s.deps.verify = async () => Promise.reject(new Error('подпись'));
  assert.match((await swapShell(s.deps, STARTED)).error ?? '', /повреждена/);
  assert.deepEqual(s.calls, []);
});

test('Windows: установщик молча, потом окно; ошибка — открыто то, что стоит, установщик остаётся', async t => {
  const good = await setup(t, { platform: 'win', arch: 'x64' });
  await prepareShell(good.deps, MANIFEST);
  assert.equal((await swapShell(good.deps, STARTED)).phase, 'done');
  assert.deepEqual(good.calls, ['close', 'stop', 'close!', 'install', `open ${OLD} (done)`]);
  assert.deepEqual(await readdir(good.deps.paths.downloads), []);

  const bad = await setup(t, { platform: 'win', arch: 'x64', install: async () => Promise.reject(new Error('код 5')) });
  await prepareShell(bad.deps, MANIFEST);
  const run = await swapShell(bad.deps, STARTED);
  const installer = path.join(bad.deps.paths.downloads, 'Worklog-setup-win-x64.exe');
  assert.equal(run.error, `установщик не сработал, его можно запустить самому: ${installer}`);
  assert.deepEqual(bad.calls, ['close', 'stop', 'close!', `open ${OLD} (failed)`]);
  assert.equal(await exists(installer), true);
});

test('Windows: установщик сломал программу на полпути — он открывается сам, а не сломанная программа', async t => {
  const opened: string[] = [];
  const s = await setup(t, { platform: 'win', arch: 'x64', install: async () => Promise.reject(new Error('код 5')), intact: async () => false, open: async file => void opened.push(file) });
  await prepareShell(s.deps, MANIFEST);
  await swapShell(s.deps, STARTED);
  assert.deepEqual(opened, [path.join(s.deps.paths.downloads, 'Worklog-setup-win-x64.exe')]);
});

test('Windows: программа встала, а окна долго нет — не сказано, что осталась прежняя', async t => {
  const s = await setup(t, { platform: 'win', arch: 'x64', windowUp: async () => false });
  await prepareShell(s.deps, MANIFEST);
  const text = updateFailureText(await swapShell(s.deps, STARTED));
  assert.match(text, /установлена/);
  assert.doesNotMatch(text, /прежняя/);
});

test('пока готовая ждала, программу поставили руками или перенесли — окно не закрывается, старое поверх не ставится', async t => {
  const newer = await setup(t);
  await prepareShell(newer.deps, MANIFEST);
  await writeFile(path.join(newer.app, 'version'), '2026.12.30');
  assert.equal((await swapShell(newer.deps, STARTED)).phase, 'done');
  assert.equal(await newer.installed(), '2026.12.30');

  const moved = await setup(t);
  await prepareShell(moved.deps, MANIFEST);
  moved.deps.app = async () => '/Applications/Worklog.app';
  assert.match((await swapShell(moved.deps, STARTED)).error ?? '', /перенесли/);
  for (const s of [newer, moved]) {
    assert.deepEqual(s.calls, []);
    assert.deepEqual(await beside(s), ['Worklog.app']);
    assert.deepEqual(await readdir(s.deps.paths.downloads), []);
  }
});

test('запуск держит блокировку слишком долго — старая программа всё равно возвращается', async t => {
  const s = await setup(t, { windowUp: async () => false, locked: async () => Promise.reject(new Error('всё ещё запускается')) });
  await prepareShell(s.deps, MANIFEST);
  assert.equal((await swapShell(s.deps, STARTED)).phase, 'failed');
  assert.equal(await s.installed(), OLD);
});

test('порядок: содержимое, потом программа; менять нечего — программа не скачивается', async t => {
  const s = await setup(t);
  const steps: string[] = [];
  const deps = (content: string, shell: string | null, result: UpdateRun['phase'] = 'done') => ({
    latest: async () => MANIFEST,
    content: async () => content,
    shell,
    updateContent: async (_latest: () => Promise<ReleaseManifest>, writeRun: (run: UpdateRun) => Promise<void>) => {
      steps.push('content');
      const run: UpdateRun = { phase: result, startedAt: STARTED };
      await writeRun(run);
      return run;
    },
    prepare: async () => void steps.push('prepare'),
    writeRun: s.deps.writeRun,
    now: s.deps.now,
    log: s.deps.log,
  });
  const last = (): [string[], string | undefined, number] => [steps.splice(0), s.runs.at(-1)?.phase, s.runs.splice(0).length];

  await runUpdateWithShell(deps('2026.12.20', OLD), STARTED);
  assert.deepEqual(last(), [['content', 'prepare'], 'ready', 1]);
  await runUpdateWithShell(deps('2026.12.20', NEW), STARTED);
  assert.deepEqual(last(), [['content'], 'done', 1]);
  await runUpdateWithShell(deps(NEW, OLD), STARTED);
  assert.deepEqual(last(), [['prepare'], 'ready', 1]);
  await runUpdateWithShell(deps('2026.12.20', OLD, 'failed'), STARTED);
  assert.deepEqual(last(), [['content'], 'failed', 1]);
  // the content needs a newer program: it comes inside it
  await runUpdateWithShell({ ...deps('2026.12.20', OLD), latest: async () => ({ ...MANIFEST, shellMin: NEW }) }, STARTED);
  assert.deepEqual(last(), [['prepare'], 'ready', 1]);
  await runUpdateWithShell({ ...deps(NEW, OLD), prepare: async () => Promise.reject(new Error('нет прав')) }, STARTED);
  assert.deepEqual(s.runs.at(-1), { phase: 'failed', startedAt: STARTED, finishedAt: '2026-12-23T12:01:00.000Z', error: 'нет прав', shell: true });
});
