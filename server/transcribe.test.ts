import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TranscribeConfig } from './transcribe.ts';
import { transcribe } from './transcribe.ts';

async function setup(t: TestContext): Promise<{ video: string; config: TranscribeConfig }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-transcribe-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const video = path.join(dir, 'call.mov');
  await writeFile(video, '');
  return { video, config: { whisperBin: '/opt/whisper', model: '/models/m.bin', lang: 'auto', ffmpegBin: 'ffmpeg', tmpDir: dir } };
}

test('расшифровка: звук через ffmpeg, текст через whisper, длительность по звуку', async t => {
  const { video, config } = await setup(t);
  const calls: string[][] = [];
  const result = await transcribe(video, config, async (bin, args) => {
    calls.push([bin, ...args]);
    if (bin === 'ffmpeg') await writeFile(args[args.length - 2], Buffer.alloc(44 + 32_000 * 90));
  });
  const audio = calls[0][calls[0].length - 2];
  assert.deepEqual(calls[0], ['ffmpeg', '-i', video, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', audio, '-y']);
  const out = result.transcriptPath.replace(/\.txt$/, '');
  assert.deepEqual(calls[1], ['/opt/whisper', '-m', '/models/m.bin', '-l', 'auto', '-f', audio, '-otxt', '-of', out, '-np']);
  assert.equal(result.durationMin, 2);
  await assert.rejects(access(audio), /ENOENT/);
});

test('расшифровка: не настроена, нет файла, сбой программы', async t => {
  const { video, config } = await setup(t);
  const run = async (): Promise<void> => undefined;
  await assert.rejects(transcribe(video, { ...config, model: undefined }, run), /Расшифровка не подключена: страница «Интеграции»/);
  await assert.rejects(transcribe(`${video}.nope`, config, run), /Нет файла/);
  await assert.rejects(
    transcribe(video, config, async () => {
      throw new Error('ffmpeg завершился с кодом 1: bad input');
    }),
    /bad input/,
  );
});
