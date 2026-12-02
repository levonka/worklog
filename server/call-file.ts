import type { Call, CallFrame, CallPromise, CallTopic } from '../shared/model.ts';
import { arrayOf, isOptionalString, isRecord, isString, isStringArray } from './guards.ts';
import { parseFrontMatter, serializeFrontMatter } from './note-file.ts';

type Entry = readonly [string, unknown];

const optional = (key: string, value: unknown): Entry[] => (value === undefined ? [] : [[key, value]]);
const list = (key: string, value: readonly unknown[]): Entry[] => (value.length === 0 ? [] : [[key, value]]);

export function serializeCall(call: Call): string {
  return serializeFrontMatter(
    [
      ...optional('title', call.title),
      ['startedAt', call.startedAt],
      ...optional('durationMin', call.durationMin),
      ['participants', call.participantIds],
      ...list('guests', call.guests),
      ...list('directions', call.directionIds),
      ...(call.attended ? [] : [['attended', false] as const]),
      ...optional('readAt', call.readAt),
      ['summary', call.summary],
      ...list('forMe', call.forMe),
      ...list('topics', call.topics),
      ...list('promises', call.promises),
      ['outcomes', call.outcomes],
      ...list('open', call.open),
      ...list('next', call.next),
      ...optional('recording', call.recording),
      ...list('frames', call.frames),
      ['createdAt', call.createdAt],
      ['updatedAt', call.updatedAt],
    ],
    call.transcript,
  );
}

function isOptionalNumber(v: unknown): boolean {
  return v === undefined || typeof v === 'number';
}

function isTopic(v: unknown): v is CallTopic {
  return isRecord(v) && isString(v.title) && isString(v.text) && isOptionalNumber(v.at);
}

function isPromise(v: unknown): v is CallPromise {
  return isRecord(v) && isString(v.id) && isString(v.text) && isOptionalString(v.colleagueId) && isOptionalString(v.guest) && isOptionalString(v.doneAt);
}

function isFrame(v: unknown): v is CallFrame {
  return isRecord(v) && isString(v.file) && isString(v.caption) && isOptionalNumber(v.at);
}

function listOf<T>(value: unknown, guard: (v: unknown) => v is T[]): T[] | null {
  if (value === undefined) return [];
  return guard(value) ? value : null;
}

const isTopics = arrayOf(isTopic);
const isPromises = arrayOf(isPromise);
const isFrames = arrayOf(isFrame);

/** null when the text is not a call file; a file before several directions has `direction` */
export function parseCall(id: string, text: string): Call | null {
  const parsed = parseFrontMatter(text);
  if (parsed === null) return null;
  const m = parsed.meta;
  const { title, startedAt, durationMin, participants, direction, directions, attended, readAt, summary, outcomes, recording, createdAt, updatedAt } = m;
  if (typeof startedAt !== 'string' || typeof summary !== 'string' || typeof createdAt !== 'string' || typeof updatedAt !== 'string') return null;
  if (!isStringArray(participants) || !isStringArray(outcomes)) return null;
  if (!isOptionalNumber(durationMin)) return null;
  if (!isOptionalString(title) || !isOptionalString(direction) || !isOptionalString(readAt) || !isOptionalString(recording)) return null;
  if (attended !== undefined && typeof attended !== 'boolean') return null;
  const guests = listOf(m.guests, isStringArray);
  const directionIds = directions === undefined ? (typeof direction === 'string' ? [direction] : []) : listOf(directions, isStringArray);
  const forMe = listOf(m.forMe, isStringArray);
  const open = listOf(m.open, isStringArray);
  const next = listOf(m.next, isStringArray);
  const topics = listOf(m.topics, isTopics);
  const promises = listOf(m.promises, isPromises);
  const frames = listOf(m.frames, isFrames);
  if (guests === null || directionIds === null || forMe === null || open === null || next === null || topics === null || promises === null || frames === null) return null;
  return {
    id,
    ...(typeof title === 'string' ? { title } : {}),
    startedAt,
    ...(typeof durationMin === 'number' ? { durationMin } : {}),
    participantIds: participants,
    guests,
    directionIds,
    attended: attended !== false,
    ...(typeof readAt === 'string' ? { readAt } : {}),
    summary,
    forMe,
    topics,
    promises,
    outcomes,
    open,
    next,
    ...(typeof recording === 'string' ? { recording } : {}),
    frames,
    transcript: parsed.body,
    createdAt,
    updatedAt,
  };
}
