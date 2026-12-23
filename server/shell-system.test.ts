import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { constants, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { processAlive } from './fs-utils.ts';
import { installerArgs, shellSystem } from './shell-system.ts';

const system = (platform: 'mac' | 'win') => shellSystem({ platform, env: {}, shellVersion: null, openBin: '', osascriptBin: '', powershellBin: '', logsDir: '', log: () => undefined });

test('установщик работает молча и сам закрывает то, что держит его файлы', () => {
  const args = installerArgs('C:\\logs\\install.log');
  for (const flag of ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/FORCECLOSEAPPLICATIONS']) assert.ok(args.includes(flag), flag);
});

test('мак: силой закрываются окно и запускальщик программы, папка с русским именем, сервер без языка в окружении; соседняя программа живёт', { skip: process.platform !== 'darwin' && 'процессы мака' }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-shell-system-'));
  const locale = process.env.LC_ALL;
  process.env.LC_ALL = 'C';
  const children: ReturnType<typeof spawn>[] = [];
  t.after(async () => {
    if (locale === undefined) delete process.env.LC_ALL;
    else process.env.LC_ALL = locale;
    for (const child of children) child.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  });
  const start = async (file: string): Promise<number> => {
    await mkdir(path.dirname(file), { recursive: true });
    await copyFile(process.execPath, file, constants.COPYFILE_FICLONE);
    const child = spawn(file, ['-e', 'console.log(1); setTimeout(() => {}, 60_000)'], { stdio: ['ignore', 'pipe', 'ignore'] });
    children.push(child);
    await new Promise(resolve => child.stdout?.once('data', resolve));
    return child.pid ?? 0;
  };
  const app = path.join(dir, 'Мои программы', 'Worklog.app');
  const window = await start(path.join(app, 'Contents', 'MacOS', 'Worklog'));
  const launcher = await start(path.join(app, 'Contents', 'Resources', 'node', 'bin', 'node'));
  const neighbour = await start(path.join(dir, 'Мои программы', 'Worklog.app 2', 'Contents', 'MacOS', 'Worklog'));

  assert.equal(await system('mac').closeWindow(app, true), true);
  assert.deepEqual([window, launcher, neighbour].map(processAlive), [false, false, true]);
});

test('Windows: программа цела, пока на месте содержимое и Node; её версия — из содержимого', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-shell-system-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = path.join(dir, 'Worklog.exe');
  await mkdir(path.join(dir, 'node'));
  await writeFile(path.join(dir, 'node', 'node.exe'), 'MZ');
  assert.equal(await system('win').intact(app), false);
  assert.equal(await system('win').installed(app), null);
  await mkdir(path.join(dir, 'content'));
  await writeFile(path.join(dir, 'content', 'package.json'), '{"version":"2026.12.25"}');
  assert.equal(await system('win').intact(app), true);
  assert.equal(await system('win').installed(app), '2026.12.25');
});
