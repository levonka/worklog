import type { Call } from '../shared/model.ts';
import { isStringArray } from './guards.ts';
import { parseFrontMatter, serializeFrontMatter } from './note-file.ts';

export function serializeCall(call: Call): string {
  return serializeFrontMatter(
    [
      ['startedAt', call.startedAt],
      ...(call.durationMin === undefined ? [] : [['durationMin', call.durationMin] as const]),
      ['participants', call.participantIds],
      ...(call.directionId === undefined ? [] : [['direction', call.directionId] as const]),
      ['summary', call.summary],
      ['outcomes', call.outcomes],
      ['createdAt', call.createdAt],
      ['updatedAt', call.updatedAt],
    ],
    call.transcript,
  );
}

/** null when the text is not a call file */
export function parseCall(id: string, text: string): Call | null {
  const parsed = parseFrontMatter(text);
  if (parsed === null) return null;
  const { startedAt, durationMin, participants, direction, summary, outcomes, createdAt, updatedAt } = parsed.meta;
  if (typeof startedAt !== 'string' || typeof summary !== 'string' || typeof createdAt !== 'string' || typeof updatedAt !== 'string') return null;
  if (!isStringArray(participants) || !isStringArray(outcomes)) return null;
  if (durationMin !== undefined && typeof durationMin !== 'number') return null;
  if (direction !== undefined && typeof direction !== 'string') return null;
  return {
    id,
    startedAt,
    ...(durationMin === undefined ? {} : { durationMin }),
    participantIds: participants,
    ...(direction === undefined ? {} : { directionId: direction }),
    summary,
    outcomes,
    transcript: parsed.body,
    createdAt,
    updatedAt,
  };
}
