import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findFrameCandidates, importFrame, parseScenePrint, settledMoments } from './call-frames.ts';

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

test('settledMoments: по кадру на каждую устоявшуюся картинку, не больше 30', () => {
  assert.deepEqual(settledMoments([]), [1]);
  assert.deepEqual(settledMoments([10]), [1, 11]);
  assert.deepEqual(settledMoments([60, 70, 85]), [1, 61, 71, 86]);
  assert.deepEqual(settledMoments(Array.from({ length: 21 }, (_, i) => 100 + i / 2)), [1, 111]);
  assert.deepEqual(settledMoments([3, 4]), [5]);
  const many = settledMoments(Array.from({ length: 100 }, (_, i) => 10 * (i + 1)));
  assert.equal(many.length, 30);
  assert.equal(many[0], 1);
  assert.equal(many.at(-1), 1001);
});

test('findFrameCandidates: смены сцены одним проходом, потом кадр на каждый момент', async t => {
  const dir = await tempDir(t);
  const video = path.join(dir, 'call.mov');
  await writeFile(video, '');
  const runs: string[][] = [];
  const result = await findFrameCandidates(video, { ffmpegBin: 'ffmpeg', tmpDir: dir }, async (bin, args) => {
    runs.push([bin, ...args]);
    const scenes = /file=([^,']+)$/.exec(args[args.indexOf('-vf') + 1])?.[1];
    if (scenes !== undefined) await writeFile(scenes, SCENES);
    else if (!args.includes('36')) await writeFile(args[args.length - 2], 'jpg');
  });
  const out = result.dir;
  const frame = (at: string, name: string): string[] => ['ffmpeg', '-ss', at, '-i', video, '-frames:v', '1', '-vf', "scale='min(1600,iw)':-2", '-q:v', '4', path.join(out, name), '-y'];
  assert.deepEqual(runs, [
    ['ffmpeg', '-i', video, '-vf', `select='gt(scene,0.25)',metadata=mode=print:file=${out}/scenes.txt`, '-f', 'null', '-'],
    frame('1', 'frame-01.jpg'),
    frame('26', 'frame-02.jpg'),
    frame('36', 'frame-03.jpg'),
  ]);
  assert.deepEqual(result.frames, [
    { file: path.join(out, 'frame-01.jpg'), at: 1 },
    { file: path.join(out, 'frame-02.jpg'), at: 26 },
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
