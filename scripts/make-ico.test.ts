import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ICO_SIZES, buildIco, makeIco } from './make-ico.ts';

/** a stand-in PNG: the signature, an IHDR with the given size and a tail that tells sizes apart */
function fakePng(width: number, height = width): Buffer {
  const head = Buffer.alloc(8 + 8 + 13);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.alloc(width, width & 0xff)]);
}

test('ICO: заголовок 00 00 01 00, четыре записи 16, 32, 48 и 256, PNG подряд за каталогом', () => {
  const calls: Array<[string, number]> = [];
  const ico = buildIco('/src/icon.png', (source, size) => {
    calls.push([source, size]);
    return fakePng(size);
  });

  assert.deepEqual(calls, ICO_SIZES.map(size => ['/src/icon.png', size]));
  assert.deepEqual([...ico.subarray(0, 4)], [0, 0, 1, 0]);
  assert.equal(ico.readUInt16LE(4), 4);

  let expectedOffset = 6 + 16 * 4;
  ICO_SIZES.forEach((size, i) => {
    const entry = 6 + 16 * i;
    const png = fakePng(size);
    assert.equal(ico[entry], size === 256 ? 0 : size, `ширина ${size}`);
    assert.equal(ico[entry + 1], size === 256 ? 0 : size, `высота ${size}`);
    assert.equal(ico[entry + 2], 0);
    assert.equal(ico[entry + 3], 0);
    assert.equal(ico.readUInt16LE(entry + 4), 1);
    assert.equal(ico.readUInt16LE(entry + 6), 32);
    assert.equal(ico.readUInt32LE(entry + 8), png.length, `длина ${size}`);
    assert.equal(ico.readUInt32LE(entry + 12), expectedOffset, `смещение ${size}`);
    assert.deepEqual(ico.subarray(expectedOffset, expectedOffset + png.length), png);
    expectedOffset += png.length;
  });
  assert.equal(ico.length, expectedOffset);
});

test('ICO: масштабирование не того размера или не PNG — ошибка', () => {
  assert.throws(() => buildIco('/src/icon.png', (_source, size) => fakePng(size === 48 ? 47 : size)), /48/);
  assert.throws(() => buildIco('/src/icon.png', (_source, size) => fakePng(size, size === 32 ? 31 : size)), /32/);
  assert.throws(() => buildIco('/src/icon.png', () => Buffer.from('not a png at all, just text')), /PNG/);
});

test('makeIco пишет файл по пути назначения', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wl-make-ico-'));
  try {
    const out = join(dir, 'нов ая', 'icon.ico');
    makeIco({ source: '/src/icon.png', out, resize: (_source, size) => fakePng(size) });
    const ico = readFileSync(out);
    assert.deepEqual(ico, buildIco('/src/icon.png', (_source, size) => fakePng(size)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('icon.ico в репозитории: заголовок, четыре записи, PNG нужного размера внутри файла', () => {
  const ico = readFileSync(fileURLToPath(new URL('../launcher-win/icon.ico', import.meta.url)));
  assert.deepEqual([...ico.subarray(0, 4)], [0, 0, 1, 0]);
  assert.equal(ico.readUInt16LE(4), ICO_SIZES.length);
  let expectedOffset = 6 + 16 * ICO_SIZES.length;
  ICO_SIZES.forEach((size, i) => {
    const entry = 6 + 16 * i;
    assert.equal(ico[entry], size === 256 ? 0 : size, `ширина ${size}`);
    assert.equal(ico[entry + 1], size === 256 ? 0 : size, `высота ${size}`);
    const length = ico.readUInt32LE(entry + 8);
    const offset = ico.readUInt32LE(entry + 12);
    assert.equal(offset, expectedOffset, `смещение ${size}`);
    assert.ok(offset + length <= ico.length, `запись ${size} внутри файла`);
    const png = ico.subarray(offset, offset + length);
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `PNG ${size}`);
    assert.equal(png.toString('latin1', 12, 16), 'IHDR');
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
    expectedOffset += length;
  });
  assert.equal(ico.length, expectedOffset);
});
