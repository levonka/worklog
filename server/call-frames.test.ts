import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findFrameCandidates, importFrame, parseScenePrint } from './call-frames.ts';

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-frames-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const SCENES = ['frame:0    pts:24500   pts_time:24.5', 'lavfi.scene_score=0.41', 'frame:1    pts:35080   pts_time:35.08', 'lavfi.scene_score=0.37', ''].join('\n');

test('parseScenePrint: время каждого кадра по порядку', () => {
  assert.deepEqual(parseScenePrint(SCENES), [24.5, 35.08]);
  assert.deepEqual(parseScenePrint(''), []);
});

test('findFrameCandidates: старые временные папки кадров убираются, свежие остаются', async t => {
  const dir = await tempDir(t);
  const video = path.join(dir, 'call.mov');
  await writeFile(video, '');
  const old = path.join(dir, 'worklog-frames-old');
  const fresh = path.join(dir, 'worklog-frames-fresh');
  const other = path.join(dir, 'other-old');
  for (const folder of [old, fresh, other]) await mkdir(folder);
  const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
  await utimes(old, dayAgo, dayAgo);
  await utimes(other, dayAgo, dayAgo);
  await findFrameCandidates(video, { ffmpegBin: 'ffmpeg', tmpDir: dir }, async () => undefined);
  assert.equal(await stat(old).catch(() => null), null);
  assert.ok(await stat(fresh));
  assert.ok(await stat(other));
});

test('findFrameCandidates: один запуск ffmpeg, кадры с секундами', async t => {
  const dir = await tempDir(t);
  const video = path.join(dir, 'call.mov');
  await writeFile(video, '');
  const runs: string[][] = [];
  const result = await findFrameCandidates(video, { ffmpegBin: 'ffmpeg', tmpDir: dir }, async (bin, args) => {
    runs.push([bin, ...args]);
    await writeFile(path.join(outDirOf(args), 'scenes.txt'), SCENES);
    await writeFile(path.join(outDirOf(args), 'frame-01.jpg'), 'a');
    await writeFile(path.join(outDirOf(args), 'frame-02.jpg'), 'b');
  });
  const out = result.dir;
  assert.deepEqual(runs, [
    [
      'ffmpeg',
      '-i',
      video,
      '-vf',
      `select='eq(n,0)+gt(scene,0.25)*gte(t-prev_selected_t,20)',metadata=mode=print:file=${out}/scenes.txt,scale='min(1600,iw)':-2`,
      '-fps_mode',
      'vfr',
      '-frames:v',
      '30',
      '-q:v',
      '4',
      `${out}/frame-%02d.jpg`,
      '-y',
    ],
  ]);
  assert.deepEqual(result.frames, [
    { file: path.join(out, 'frame-01.jpg'), at: 25 },
    { file: path.join(out, 'frame-02.jpg'), at: 35 },
  ]);
  await assert.rejects(findFrameCandidates(`${video}.nope`, { ffmpegBin: 'ffmpeg', tmpDir: dir }, async () => undefined), /Нет файла/);
});

function outDirOf(args: readonly string[]): string {
  return path.dirname(args[args.length - 2]);
}

test('importFrame: сжатый JPEG в папку созвона, слишком большой — ошибка', async t => {
  const dir = await tempDir(t);
  const source = path.join(dir, 'shot.png');
  await writeFile(source, 'png');
  const dest = path.join(dir, 'calls', 'k1');
  const name = await importFrame(source, dest, { ffmpegBin: 'ffmpeg' }, async (_bin, args) => {
    assert.deepEqual(args.slice(0, 6), ['-i', source, '-vf', "scale='min(1600,iw)':-2", '-q:v', '4']);
    await writeFile(args[args.length - 2], Buffer.alloc(1000));
  });
  assert.match(name, /\.jpg$/);
  await access(path.join(dest, name));
  await assert.rejects(
    importFrame(source, dest, { ffmpegBin: 'ffmpeg' }, async (_bin, args) => {
      await writeFile(args[args.length - 2], Buffer.alloc(400 * 1024));
    }),
    /Кадр больше 300 КБ после сжатия/,
  );
  assert.deepEqual(await readdir(dest), [name]);
  await assert.rejects(importFrame(`${source}.nope`, dest, { ffmpegBin: 'ffmpeg' }, async () => undefined), /Нет файла/);
});
