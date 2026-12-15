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
  const route = skill.split('\n').find(line => line.trimStart().startsWith(`- «${MOVE}»`)) ?? '';
  assert.ok(route.includes('«Move to the program»'), route);
  assert.ok(route.includes(`«${REMOVE_OLD}»`) && route.includes('«Remove the old copy»'), route);
});

test('INSTALL.md: переезд берёт порт из WORKLOG_PORT и папки ссылок из переопределений', async () => {
  const move = section(await text('INSTALL.md'), 'Move to the program');
  assert.ok(!/127\.0\.0\.1:4317|TCP:4317/.test(move), 'порт в командах — <port>');
  for (const name of ['WORKLOG_PORT', 'WORKLOG_BIN_DIR', 'CLAUDE_SKILLS_DIR', 'CODEX_SKILLS_DIR']) assert.ok(move.includes(`\`${name}\``), name);
  assert.ok(!/-lname '~/.test(move), '-lname без ~');
});

test('worklog-setup: без команды находит клон через «Worklog (клон).app» и продолжает переезд с шага 6', async () => {
  const skill = await text('skills/worklog-setup/SKILL.md');
  const find = skill.split('\n').find(line => line.includes('No such command')) ?? '';
  assert.ok(find.includes('Worklog (клон).app') && find.includes('WorklogRoot') && find.includes('step 6'), find);
});

test('worklog-setup: в PowerShell команда — worklog или worklog.exe, не путь Git Bash', async () => {
  const lines = (await text('skills/worklog-setup/SKILL.md')).split('\n');
  for (const step of ['1. ', '3. ']) {
    const line = lines.find(item => item.startsWith(step)) ?? '';
    assert.ok(line.includes('~/.local/bin/worklog') && line.includes('PowerShell') && line.includes('& "$HOME\\.local\\bin\\worklog.exe"'), line);
  }
});

test('INSTALL.md: в командах переезда и удаления пути программы и клона в кавычках', async () => {
  const doc = await text('INSTALL.md');
  const commands = [section(doc, 'Move to the program'), section(doc, 'Uninstall')]
    .flatMap(body => [...body.matchAll(/`([^`]+)`/g)].map(match => match[1]))
    // a span with a space is a command; the marks inside the program's own files are not
    .filter(span => span.replace(/<[^>]+>/g, 'X').includes(' ') && !/^(#|rem) /.test(span));
  const bare = commands.filter(span => /(?<!["'])<(program folder|program data|home|data|clone|tmp|app)>/.test(span));
  assert.deepEqual(bare, []);
  assert.ok(section(doc, 'Move to the program').includes('quote every path'));
});
