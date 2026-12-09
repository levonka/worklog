import type { Note } from '../shared/model.ts';
import { CHECKLIST_STAGES } from '../shared/model.ts';
import { isNoteUrl, isStoredNoteFile, isStringArray } from './guards.ts';

// a note or call file: metadata between `---` lines, one `key: <JSON>` per line, then the body as it is
const FENCE = '---';
const META_LINE = /^([A-Za-z]+):\s*(.*)$/;

export function serializeFrontMatter(meta: readonly (readonly [string, unknown])[], body: string): string {
  return `${FENCE}\n${meta.map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n')}\n${FENCE}\n\n${body}\n`;
}

/** null when the text is not such a file */
export function parseFrontMatter(text: string): { meta: Record<string, unknown>; body: string } | null {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines[0] !== FENCE) return null;
  const end = lines.indexOf(FENCE, 1);
  if (end === -1) return null;

  const meta: Record<string, unknown> = {};
  for (const line of lines.slice(1, end)) {
    if (line.trim() === '') continue;
    const match = META_LINE.exec(line);
    if (!match) return null;
    try {
      meta[match[1]] = JSON.parse(match[2]);
    } catch {
      return null;
    }
  }
  const body = lines
    .slice(end + 1)
    .join('\n')
    .replace(/^\n/, '')
    .replace(/\n+$/, '');
  return { meta, body };
}

export function serializeNote(note: Note): string {
  return serializeFrontMatter(
    [
      ['title', note.title],
      ['directions', note.directionIds],
      ['files', note.files],
      ['urls', note.urls],
      ...(note.beforeStage === undefined ? [] : [['beforeStage', note.beforeStage] as const]),
      ...(note.verifiedAt === undefined ? [] : [['verifiedAt', note.verifiedAt] as const]),
      ['createdAt', note.createdAt],
      ['updatedAt', note.updatedAt],
    ],
    note.body,
  );
}

/** null when the text is not a note file */
export function parseNote(id: string, text: string): Note | null {
  const parsed = parseFrontMatter(text);
  if (parsed === null) return null;
  const { title, directions, files, urls, beforeStage, verifiedAt, createdAt, updatedAt } = parsed.meta;
  if (typeof title !== 'string' || typeof createdAt !== 'string' || typeof updatedAt !== 'string') return null;
  if (!isStringArray(directions) || !Array.isArray(files) || !files.every(isStoredNoteFile) || !Array.isArray(urls) || !urls.every(isNoteUrl)) return null;
  const stage = CHECKLIST_STAGES.find(item => item === beforeStage);
  return { id, title, body: parsed.body, directionIds: directions, files, urls, ...(stage === undefined ? {} : { beforeStage: stage }), ...(typeof verifiedAt === 'string' ? { verifiedAt } : {}), createdAt, updatedAt };
}
