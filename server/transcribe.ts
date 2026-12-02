import { spawn } from 'node:child_process';
import { access, mkdtemp, rm, stat } from 'node:fs/promises';
import path from 'node:path';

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
  await run(config.whisperBin, ['-m', config.model, '-l', config.lang, '-f', audio, '-otxt', '-of', transcript, '-np']);
  const bytes = (await stat(audio).catch(() => null))?.size;
  const durationMin = bytes === undefined ? null : Math.max(1, Math.round((bytes - WAV_HEADER_BYTES) / WAV_BYTES_PER_SECOND / 60));
  // about 115 MB an hour: only the text is needed
  await rm(audio, { force: true });
  return { transcriptPath: `${transcript}.txt`, durationMin };
}

export const spawnRunner: TranscribeRunner = (bin, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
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
