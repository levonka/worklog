import { access, mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { newId } from './store.ts';
import type { TranscribeConfig, TranscribeRunner } from './transcribe.ts';

export const MAX_FRAME_CANDIDATES = 30;
export const MAX_FRAME_BYTES = 300 * 1024;
const MAX_FRAME_WIDTH = 1600;
const SCENE_THRESHOLD = 0.25;
/** a picture counts as settled once the screen stays still this long */
const SETTLE_SECONDS = 5;
const TEMP_PREFIX = 'worklog-frames-';
const TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const JPEG_QUALITY = '4';
const SCALE = `scale='min(${MAX_FRAME_WIDTH},iw)':-2`;
const PTS_TIME = /pts_time:([\d.]+)/;

async function requireFile(file: string): Promise<void> {
  try {
    await access(file);
  } catch {
    throw new Error(`Нет файла: ${file}`);
  }
}

/** the times of the frames written by ffmpeg's metadata=print, in order */
export function parseScenePrint(text: string): number[] {
  return text
    .split('\n')
    .map(line => PTS_TIME.exec(line))
    .filter(match => match !== null)
    .map(match => Number(match[1]));
}

async function removeOldCandidates(tmpDir: string): Promise<void> {
  const entries = await readdir(tmpDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(TEMP_PREFIX)) continue;
    const folder = path.join(tmpDir, entry.name);
    const info = await stat(folder).catch(() => null);
    if (info !== null && Date.now() - info.mtimeMs > TEMP_MAX_AGE_MS) await rm(folder, { recursive: true, force: true });
  }
}

/** one moment per settled picture: a burst of changes (scrolling, a slide animating) gives its last frame, a second after it; spread out over the call when there are too many */
export function settledMoments(changes: readonly number[], max = MAX_FRAME_CANDIDATES): number[] {
  const times = [0, ...changes].sort((a, b) => a - b);
  const moments: number[] = [];
  for (const [index, at] of times.entries()) {
    const next = times[index + 1];
    if (next === undefined || next - at >= SETTLE_SECONDS) moments.push(Math.round(at) + 1);
  }
  if (moments.length <= max) return moments;
  return Array.from({ length: max }, (_, i) => moments[Math.round((i * (moments.length - 1)) / (max - 1))]);
}

/** frames where the shared screen changed and settled, not the faces; the agent picks from them */
export async function findFrameCandidates(
  video: string,
  config: Pick<TranscribeConfig, 'ffmpegBin' | 'tmpDir'>,
  run: TranscribeRunner,
): Promise<{ dir: string; frames: { file: string; at: number }[] }> {
  await requireFile(video);
  await removeOldCandidates(config.tmpDir);
  const dir = await mkdtemp(path.join(config.tmpDir, TEMP_PREFIX));
  const scenes = path.join(dir, 'scenes.txt');
  await run(config.ffmpegBin, ['-i', video, '-vf', `select='gt(scene,${SCENE_THRESHOLD})',metadata=mode=print:file=${scenes}`, '-f', 'null', '-']);
  const moments = settledMoments(parseScenePrint(await readFile(scenes, 'utf8').catch(() => '')));
  const frames: { file: string; at: number }[] = [];
  for (const [index, at] of moments.entries()) {
    const file = path.join(dir, `frame-${String(index + 1).padStart(2, '0')}.jpg`);
    // a moment past the end of the video gives no picture
    await run(config.ffmpegBin, ['-ss', String(at), '-i', video, '-frames:v', '1', '-vf', SCALE, '-q:v', JPEG_QUALITY, file, '-y']).catch(() => undefined);
    if (await stat(file).catch(() => null)) frames.push({ file, at });
  }
  return { dir, frames };
}

/** a picture into the call's folder as a small JPEG; the name inside the folder */
export async function importFrame(source: string, destDir: string, config: Pick<TranscribeConfig, 'ffmpegBin'>, run: TranscribeRunner): Promise<string> {
  await requireFile(source);
  await mkdir(destDir, { recursive: true });
  const name = `${newId()}.jpg`;
  const dest = path.join(destDir, name);
  await run(config.ffmpegBin, ['-i', source, '-vf', SCALE, '-q:v', JPEG_QUALITY, dest, '-y']);
  const size = (await stat(dest)).size;
  if (size > MAX_FRAME_BYTES) {
    await rm(dest, { force: true });
    throw new Error(`Кадр больше 300 КБ после сжатия: ${source}`);
  }
  return name;
}
