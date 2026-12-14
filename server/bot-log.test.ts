import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BotEntry } from '../shared/model.ts';
import { BOT_LOG_MAX, readBotLog, readBotStyle, saveBotEntry, saveBotStyle } from './bot-log.ts';

async function dataDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-bot-log-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const entry = (id: string, extra: Partial<BotEntry> = {}): BotEntry => ({ id, at: '2026-12-14T10:00:00.000Z', login: 'ivanov_aa', question: 'q', link: `https://chat.example.com/direct/r?msg=${id}`, branch: null, ...extra });

test('журнал бота: пустой без файла; запись по id заменяется; новые сверху', async t => {
  const dir = await dataDir(t);
  assert.deepEqual(await readBotLog(dir), []);
  await saveBotEntry(dir, entry('a'));
  await saveBotEntry(dir, entry('b'));
  await saveBotEntry(dir, entry('a', { answer: 'ответ' }));
  const log = await readBotLog(dir);
  assert.deepEqual(log.map(e => e.id), ['a', 'b']);
  assert.equal(log[0]?.answer, 'ответ');
});

test('журнал бота: хранится 200 последних', async t => {
  const dir = await dataDir(t);
  assert.equal(BOT_LOG_MAX, 200);
  for (let i = 0; i < BOT_LOG_MAX + 1; i += 1) await saveBotEntry(dir, entry(`m${i}`));
  const log = await readBotLog(dir);
  assert.equal(log.length, BOT_LOG_MAX);
  assert.equal(log[0]?.id, `m${BOT_LOG_MAX}`);
  assert.ok(!log.some(e => e.id === 'm0'));
});

test('журнал бота: имя, тред, сессия и неотправленный ответ сохраняются', async t => {
  const dir = await dataDir(t);
  await saveBotEntry(dir, entry('a', { name: 'Иван Иванов', thread: 'root1', session: 's1', answer: 'ответ', unsent: true }));
  assert.deepEqual(await readBotLog(dir), [entry('a', { name: 'Иван Иванов', thread: 'root1', session: 's1', answer: 'ответ', unsent: true })]);
});

test('манера ответа: пустая без файла; сохраняется в data/bot-style.md', async t => {
  const dir = await dataDir(t);
  assert.equal(await readBotStyle(dir), '');
  await saveBotStyle(dir, 'со строчной буквы\n- списком');
  assert.equal(await readBotStyle(dir), 'со строчной буквы\n- списком');
  await saveBotStyle(dir, '');
  assert.equal(await readBotStyle(dir), '');
});
