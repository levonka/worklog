import path from 'node:path';
import type { BotEntry } from '../shared/model.ts';
import { BOT_FAILURES } from '../shared/model.ts';
import { readJsonFile, withLock, writeJsonAtomic } from './fs-utils.ts';
import { arrayOf, isRecord, isString, oneOf } from './guards.ts';

const BOT_LOG_FILE = 'bot.json';
export const BOT_LOG_MAX = 200;
const isFailure = oneOf(BOT_FAILURES);

function isBotEntry(v: unknown): v is BotEntry {
  return (
    isRecord(v) &&
    isString(v.id) &&
    isString(v.at) &&
    isString(v.login) &&
    isString(v.question) &&
    isString(v.link) &&
    (v.branch === null || isString(v.branch)) &&
    (v.name === undefined || isString(v.name)) &&
    (v.answer === undefined || isString(v.answer)) &&
    (v.unsent === undefined || v.unsent === true) &&
    (v.failure === undefined || isFailure(v.failure)) &&
    (v.answeredAt === undefined || isString(v.answeredAt))
  );
}

/** the bot's questions and answers, the newest first; outside undo */
export function readBotLog(dataDir: string): Promise<BotEntry[]> {
  return readJsonFile<BotEntry[]>(path.join(dataDir, BOT_LOG_FILE), [], arrayOf(isBotEntry));
}

export async function saveBotEntry(dataDir: string, entry: BotEntry): Promise<void> {
  await withLock(dataDir, async () => {
    const entries = await readBotLog(dataDir);
    await writeJsonAtomic(path.join(dataDir, BOT_LOG_FILE), [entry, ...entries.filter(e => e.id !== entry.id)].slice(0, BOT_LOG_MAX));
  });
}
