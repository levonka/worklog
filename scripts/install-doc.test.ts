import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const MOVE = 'переведи worklog на программу';
const REMOVE_OLD = 'удали старую копию worklog';

async function text(file: string): Promise<string> {
  return readFile(path.join(ROOT, file), 'utf8');
}

/** the body of a `## ` section up to the next `## ` heading */
function section(doc: string, heading: string): string {
  const start = doc.split('\n').findIndex(line => line.startsWith(`## ${heading}`));
  assert.notEqual(start, -1, `нет раздела «${heading}»`);
  const lines = doc.split('\n').slice(start + 1);
  const end = lines.findIndex(line => line.startsWith('## '));
  return lines.slice(0, end === -1 ? undefined : end).join('\n');
}

test('INSTALL.md: раздел переезда с фразой и шагами 1–7 по порядку', async () => {
  const doc = await text('INSTALL.md');
  assert.ok(doc.includes(`## Move to the program («${MOVE}»)`), 'заголовок раздела с фразой');
  const move = section(doc, 'Move to the program');
  const steps = [...move.matchAll(/^\*\*(\d+)\. /gm)].map(match => Number(match[1]));
  assert.deepEqual(steps, [1, 2, 3, 4, 5, 6, 7]);
});

test('INSTALL.md: удаление старой копии — в разделе переезда, «Uninstall» отсылает к нему', async () => {
  const doc = await text('INSTALL.md');
  assert.ok(section(doc, 'Move to the program').includes(`### Remove the old copy («${REMOVE_OLD}»)`));
  const uninstall = section(doc, 'Uninstall');
  assert.ok(uninstall.includes(`«${REMOVE_OLD}»`) && uninstall.includes('«Remove the old copy»'), 'отсылка в «Uninstall»');
});

test('worklog-setup: обе фразы в описании и ведут в раздел переезда', async () => {
  const skill = await text('skills/worklog-setup/SKILL.md');
  const description = skill.split('\n').find(line => line.startsWith('description:')) ?? '';
  for (const phrase of [MOVE, REMOVE_OLD]) assert.ok(description.includes(`«${phrase}»`), phrase);
  const route = skill.split('\n').find(line => line.includes(`«${MOVE}»`) && !line.startsWith('description:')) ?? '';
  assert.ok(route.includes('«Move to the program»'), route);
  assert.ok(route.includes(`«${REMOVE_OLD}»`) && route.includes('«Remove the old copy»'), route);
});
