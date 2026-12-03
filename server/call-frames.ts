import { access, mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { newId } from './store.ts';
import type { TranscribeConfig, TranscribeRunner } from './transcribe.ts';

export const MAX_FRAME_CANDIDATES = 30;
export const MAX_FRAME_BYTES = 300 * 1024;
const MAX_FRAME_WIDTH = 1600;
const SCENE_THRESHOLD = 0.25;
/** a changed picture comes as a burst of scene changes a second apart: one frame per burst */
export const FRAME_MIN_GAP_SECONDS = 20;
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

/** frames where the picture changes: the shared screen, not the faces; the agent picks from them */
export async function findFrameCandidates(
  video: string,
  config: Pick<TranscribeConfig, 'ffmpegBin' | 'tmpDir'>,
  run: TranscribeRunner,
): Promise<{ dir: string; frames: { file: string; at: number }[] }> {
  await requireFile(video);
  await removeOldCandidates(config.tmpDir);
  const dir = await mkdtemp(path.join(config.tmpDir, TEMP_PREFIX));
  const scenes = path.join(dir, 'scenes.txt');
  await run(config.ffmpegBin, [
    '-i',
    video,
    '-vf',
    `select='eq(n,0)+gt(scene,${SCENE_THRESHOLD})*gte(t-prev_selected_t,${FRAME_MIN_GAP_SECONDS})',metadata=mode=print:file=${scenes},${SCALE}`,
    '-fps_mode',
    'vfr',
    '-frames:v',
    String(MAX_FRAME_CANDIDATES),
    '-q:v',
    JPEG_QUALITY,
    path.join(dir, 'frame-%02d.jpg'),
    '-y',
  ]);
  const times = parseScenePrint(await readFile(scenes, 'utf8').catch(() => ''));
  const frames: { file: string; at: number }[] = [];
  for (const [index, at] of times.entries()) {
    const file = path.join(dir, `frame-${String(index + 1).padStart(2, '0')}.jpg`);
    if (await stat(file).catch(() => null)) frames.push({ file, at: Math.round(at) });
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
