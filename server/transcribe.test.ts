import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TranscribeConfig } from './transcribe.ts';
import { srtToTranscript, transcribe } from './transcribe.ts';

const SRT = [
  '1',
  '00:00:01,200 --> 00:00:04,000',
  'привет всем',
  '',
  '2',
  '00:05:46,000 --> 00:06:16,000',
  'Субтитры создавал Кто-то',
  '',
  '4',
  '00:10:00,000 --> 00:10:05,000',
  'Субтитры сделал Выдуманный Ник',
  '',
  '3',
  '00:41:59,100 --> 00:42:03,000',
  'обсудили субтитры',
  'к видео',
  '',
].join('\n');

test('srt в строки с таймкодами, без фраз на тишине', () => {
  assert.equal(srtToTranscript(SRT), '[00:00:01] привет всем\n[00:41:59] обсудили субтитры к видео');
  assert.equal(srtToTranscript(SRT.replace(/\n/g, '\r\n')), '[00:00:01] привет всем\n[00:41:59] обсудили субтитры к видео');
  const fragments = ['1\n00:00:01,000 --> 00:00:02,000\nНу, то есть,', '2\n00:00:02,000 --> 00:00:03,000\nесть понимание.', '3\n01:02:03,000 --> 01:02:04,000\nПосле паузы'].join('\n\n');
  assert.equal(srtToTranscript(fragments), '[00:00:01] Ну, то есть, есть понимание.\n[01:02:03] После паузы');
});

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
    else await writeFile(`${args[args.indexOf('-of') + 1]}.srt`, SRT);
  });
  const audio = calls[0][calls[0].length - 2];
  assert.deepEqual(calls[0], ['ffmpeg', '-i', video, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', audio, '-y']);
  const out = result.transcriptPath.replace(/\.txt$/, '');
  assert.deepEqual(calls[1], ['/opt/whisper', '-m', '/models/m.bin', '-l', 'auto', '-f', audio, '-osrt', '-of', out, '-np']);
  assert.match(await readFile(result.transcriptPath, 'utf8'), /^\[00:00:01\] привет всем/);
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
