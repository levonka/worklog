import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** the icon sizes of the Windows program, each stored as a PNG inside the ICO */
export const ICO_SIZES = [16, 32, 48, 256] as const;

/** PNG bytes of `source` scaled to size×size */
export type Resize = (source: string, size: number) => Buffer;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DIR_SIZE = 6;
const ENTRY_SIZE = 16;

function checkPng(png: Buffer, size: number): void {
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString('latin1', 12, 16) !== 'IHDR') {
    throw new Error(`Масштабирование до ${size} дало не PNG`);
  }
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  if (width !== size || height !== size) throw new Error(`Масштабирование до ${size} дало ${width}×${height}`);
}

/** ICONDIR, one ICONDIRENTRY per size (0 means 256), then the PNGs in the same order */
export function buildIco(source: string, resize: Resize): Buffer {
  const images = ICO_SIZES.map(size => {
    const png = resize(source, size);
    checkPng(png, size);
    return { size, png };
  });
  const header = Buffer.alloc(DIR_SIZE + ENTRY_SIZE * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const entry = DIR_SIZE + ENTRY_SIZE * i;
    header.writeUInt8(size >= 256 ? 0 : size, entry);
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(image => image.png)]);
}

export function makeIco(opts: { source: string; out: string; resize: Resize }): void {
  const ico = buildIco(opts.source, opts.resize);
  mkdirSync(dirname(opts.out), { recursive: true });
  writeFileSync(opts.out, ico);
}

/** macOS sips: the maintainer runs this script and commits the result */
export function sipsResize(source: string, size: number): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'wl-ico-'));
  try {
    const out = join(dir, `${size}.png`);
    const result = spawnSync('sips', ['-s', 'format', 'png', '-z', String(size), String(size), source, '--out', out], { encoding: 'utf8' });
    if (result.error !== undefined || result.status !== 0) {
      throw new Error(`sips не масштабировал ${source} до ${size}: ${result.error?.message ?? result.stderr.trim()}`);
    }
    return readFileSync(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const source = fileURLToPath(new URL('../launcher/icon.png', import.meta.url));
  const out = fileURLToPath(new URL('../launcher-win/icon.ico', import.meta.url));
  try {
    makeIco({ source, out, resize: sipsResize });
    process.stdout.write(`${out}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
