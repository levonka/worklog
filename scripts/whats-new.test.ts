import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { RELEASES } from '../shared/whats-new.ts';

const PUBLIC = path.resolve(import.meta.dirname, '..', 'web', 'public');
const WIDTH = 1080;
const MAX_HEIGHT = 580;
const MAX_BYTES = 300 * 1024;

test('releases go from the newest, each id once', () => {
  const ids = RELEASES.map(release => release.id);
  assert.deepEqual(ids, [...new Set(ids)].sort().reverse());
  for (const release of RELEASES) {
    assert.match(release.date, /^\d{4}-\d{2}-\d{2}$/, release.id);
    assert.ok(release.items.length > 0, release.id);
  }
});

test('every item of a release has its picture: a PNG 1080 px wide, not too tall, not too heavy', async () => {
  for (const item of RELEASES.flatMap(release => release.items)) {
    const file = path.join(PUBLIC, item.image);
    const bytes = await readFile(file);
    assert.equal(bytes.subarray(1, 4).toString('latin1'), 'PNG', item.image);
    assert.equal(bytes.readUInt32BE(16), WIDTH, item.image);
    assert.ok(bytes.readUInt32BE(20) <= MAX_HEIGHT, item.image);
    assert.ok((await stat(file)).size <= MAX_BYTES, item.image);
    assert.ok(item.alt.trim() !== '' && item.text.trim() !== '', item.image);
  }
});

test('a phrase for the agent says what to copy in a clone and what to show in the program instead', () => {
  for (const item of RELEASES.flatMap(release => release.items)) {
    if (item.prompt === undefined) continue;
    for (const line of [item.prompt.clone, item.prompt.program]) {
      assert.ok(line.trim() === line && line !== '' && !line.includes('\n'), item.image);
    }
  }
});

test('the release of the program hands the clone its phrase for the move', () => {
  const item = RELEASES.find(release => release.id === '2026-12-15')?.items.find(entry => entry.prompt !== undefined);
  assert.deepEqual(item?.prompt, { clone: 'переведи worklog на программу', program: 'Вы уже в программе' });
  assert.equal(item?.image, 'whats-new/2026-12-15/program.png');
});
