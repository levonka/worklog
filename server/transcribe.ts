import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TranscriptLine } from '../shared/model.ts';
import { formatTranscript, transcriptParagraphs } from '../shared/model.ts';

export interface TranscribeConfig {
  whisperBin: string | undefined;
  model: string | undefined;
  lang: string;
  ffmpegBin: string;
  tmpDir: string;
}

export type TranscribeRunner = (bin: string, args: string[]) => Promise<void>;

// 16 kHz, mono, 16 bit
const WAV_HEADER_BYTES = 44;
const WAV_BYTES_PER_SECOND = 32_000;
const STDERR_TAIL = 2000;

export const TRANSCRIBE_NOT_SET = 'Расшифровка не подключена: страница «Интеграции» в окне Worklog или фраза агенту «подключи расшифровку созвонов в worklog»';

// whisper writes these over silence; nobody says them on a call
const SILENCE_PHRASES = ['субтитры создавал', 'субтитры делал', 'субтитры сделал', 'редактор субтитров', 'продолжение следует', 'спасибо за просмотр'];
const SRT_TIME = /^(\d{2}):(\d{2}):(\d{2})[,.]\d{3}\s+-->/;

/** `[чч:мм:сс] текст` lines from whisper's srt */
export function srtToTranscript(srt: string): string {
  const lines: TranscriptLine[] = [];
  for (const block of srt.replace(/\r\n/g, '\n').split(/\n\s*\n/)) {
    const rows = block.split('\n').map(row => row.trim());
    const timeRow = rows.findIndex(row => SRT_TIME.test(row));
    if (timeRow === -1) continue;
    const time = SRT_TIME.exec(rows[timeRow]);
    const text = rows.slice(timeRow + 1).filter(row => row !== '').join(' ');
    if (time === null || text === '') continue;
    const lower = text.toLocaleLowerCase('ru');
    if (SILENCE_PHRASES.some(phrase => lower.startsWith(phrase))) continue;
    lines.push({ at: Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]), text });
  }
  return formatTranscript(transcriptParagraphs(lines));
}

/** the sound of the video to text with whisper on this machine; nothing leaves it */
export async function transcribe(video: string, config: TranscribeConfig, run: TranscribeRunner): Promise<{ transcriptPath: string; durationMin: number | null }> {
  if (config.whisperBin === undefined || config.model === undefined) throw new Error(TRANSCRIBE_NOT_SET);
  try {
    await access(video);
  } catch {
    throw new Error(`Нет файла: ${video}`);
  }
  const dir = await mkdtemp(path.join(config.tmpDir, 'worklog-call-'));
  const audio = path.join(dir, 'audio.wav');
  const transcript = path.join(dir, 'transcript');
  await run(config.ffmpegBin, ['-i', video, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', audio, '-y']);
  await run(config.whisperBin, ['-m', config.model, '-l', config.lang, '-f', audio, '-osrt', '-of', transcript, '-np']);
  await writeFile(`${transcript}.txt`, `${srtToTranscript(await readFile(`${transcript}.srt`, 'utf8'))}\n`);
  const bytes = (await stat(audio).catch(() => null))?.size;
  const durationMin = bytes === undefined ? null : Math.max(1, Math.round((bytes - WAV_HEADER_BYTES) / WAV_BYTES_PER_SECOND / 60));
  // about 115 MB an hour: only the text is needed
  await rm(audio, { force: true });
  return { transcriptPath: `${transcript}.txt`, durationMin };
}

export const spawnRunner: TranscribeRunner = (bin, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-STDERR_TAIL);
    });
    child.on('error', error => reject(new Error(`Не запустился ${bin}: ${error.message}`)));
    child.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(bin)} завершился с кодом ${code}: ${stderr.trim().split('\n').slice(-3).join(' ')}`));
    });
  });
