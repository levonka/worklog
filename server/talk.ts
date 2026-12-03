import type { CallTopic } from '../shared/model.ts';
import { talkTranscript } from '../shared/model.ts';
import { isRecord, isString } from './guards.ts';

/** the personal key from Толк → Настройки → API ключи, kept in the keychain under this name */
export const TALK_TOKEN_SERVICE = 'worklog-talk-token';
const RECORDING_PATH = /^\/recordings\/([A-Za-z0-9_-]+)\/?$/;
/** Talk spells it «briefsummaryWithHighlights»; compared without case in case it changes */
const CHAPTER = 'briefsummarywithhighlights';
const STATUS_OK = 200;
const STATUS_NOT_FOUND = 404;
const REFUSED = [401, 403];

export type TalkFetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; text(): Promise<string> }>;

export interface TalkRecording {
  url: string;
  title: string;
  startedAt: string;
  durationMin: number;
  /** «Имя Фамилия», as the meeting service knows them */
  participants: string[];
  /** the chapters of Talk's own summary */
  topics: CallTopic[];
  /** Worklog's form, lines with the speakers' names; empty while Talk is still transcribing */
  transcript: string;
}

const notARecording = (origin: string): string => `Нужна ссылка на запись Толка: ${origin}/recordings/<id>`;
const KEY_REFUSED = 'Толк не принял ключ: выпустите новый в Толке (аватар → Настройки → API ключи) и сохраните его на странице «Интеграции»';

/** the address of the user's Talk space as typed («https://space.example.com/…»): its https origin, null for anything else */
export function talkOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && url.hostname.includes('.') ? url.origin : null;
  } catch {
    return null;
  }
}

/** the recording in a link of the user's own space: the key goes nowhere else */
export function talkRecordingRef(link: string, origin: string): string {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    throw new Error(notARecording(origin));
  }
  const key = RECORDING_PATH.exec(url.pathname)?.[1];
  if (url.origin !== origin || key === undefined) throw new Error(notARecording(origin));
  return key;
}

function personName(value: unknown): string | null {
  const user = isRecord(value) && isRecord(value.userInfo) ? value.userInfo : null;
  if (user === null) return null;
  const name = [user.firstname, user.surname].filter(isString).join(' ').trim();
  return name === '' ? null : name;
}

function chapters(summary: unknown): CallTopic[] {
  const short = isRecord(summary) ? summary.shortSummaryV2 : null;
  if (!isRecord(short) || short.status !== 'success' || !Array.isArray(short.chunks)) return [];
  return short.chunks.flatMap((chunk: unknown) => {
    if (!isRecord(chunk) || !isString(chunk.type) || chunk.type.toLowerCase() !== CHAPTER || !isString(chunk.text)) return [];
    try {
      const body: unknown = JSON.parse(chunk.text);
      if (!isRecord(body) || !isString(body.headline) || body.headline.trim() === '') return [];
      const at = typeof chunk.timestamp === 'number' ? Math.round(chunk.timestamp) : undefined;
      return [{ title: body.headline.trim(), ...(at === undefined ? {} : { at }), text: isString(body.summary) ? body.summary.trim() : '' }];
    } catch {
      return [];
    }
  });
}

/** a recording with its summary chapters and transcript, read with the user's personal key */
export async function fetchTalkRecording(link: string, space: { origin: string; token: string }, fetch: TalkFetch): Promise<TalkRecording> {
  const { origin, token } = space;
  const key = talkRecordingRef(link, origin);
  const get = async (path: string): Promise<{ status: number; body: string }> => {
    const answer = await fetch(`${origin}${path}`, { headers: { 'X-Auth-Token': token, Accept: 'application/json, text/plain' } });
    if (REFUSED.includes(answer.status)) throw new Error(KEY_REFUSED);
    return { status: answer.status, body: await answer.text() };
  };
  const json = (text: string): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };
  const recordingAnswer = await get(`/api/recordings/${key}`);
  if (recordingAnswer.status === STATUS_NOT_FOUND) throw new Error(`Запись не найдена в Толке: ${link}`);
  const recording = json(recordingAnswer.body);
  if (recordingAnswer.status !== STATUS_OK || !isRecord(recording) || !isString(recording.createdDate)) throw new Error(`Толк ответил непонятно (${recordingAnswer.status})`);
  const summaryAnswer = await get(`/api/recordings/v2/${key}/summary`);
  const ready = isRecord(recording.transcription) && recording.transcription.status === 'complete';
  const transcriptAnswer = ready ? await get(`/api/recordings/${key}/transcript/file?type=Text`) : null;
  return {
    url: link,
    title: isString(recording.title) ? recording.title.trim() : '',
    startedAt: new Date(recording.createdDate).toISOString(),
    durationMin: typeof recording.duration === 'number' ? Math.round(recording.duration / 60) : 0,
    participants: Array.isArray(recording.participants) ? recording.participants.map(personName).filter(name => name !== null) : [],
    topics: summaryAnswer.status === STATUS_OK ? chapters(json(summaryAnswer.body)) : [],
    transcript: transcriptAnswer?.status === STATUS_OK ? (talkTranscript(transcriptAnswer.body) ?? '') : '',
  };
}
