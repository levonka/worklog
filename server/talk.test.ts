import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchTalkRecording, talkOrigin, talkRecordingRef } from './talk.ts';
import type { TalkFetch } from './talk.ts';

const URL_OF_RECORDING = 'https://talk.example.com/recordings/AbC123xyz';

const SPACE = { origin: 'https://talk.example.com', token: 'talkusr.secret' };

test('talkOrigin: https-адрес пространства без пути, другое — null', () => {
  assert.equal(talkOrigin(' https://talk.example.com/recordings '), 'https://talk.example.com');
  for (const bad of ['http://talk.example.com', 'talk.example.com', 'https://localhost', '']) assert.equal(talkOrigin(bad), null, bad);
});

test('talkRecordingRef: только запись своего пространства', () => {
  assert.equal(talkRecordingRef(`${URL_OF_RECORDING}?t=10`, SPACE.origin), 'AbC123xyz');
  for (const bad of ['http://talk.example.com/recordings/AbC', 'https://talk.example.com.evil.example.com/recordings/AbC', 'https://talk.example.com/rooms/AbC', 'не ссылка']) {
    assert.throws(() => talkRecordingRef(bad, SPACE.origin), /ссылка на запись Толка: https:\/\/talk\.example\.com\/recordings/, bad);
  }
});

function fakeTalk(answers: Record<string, { status: number; body: unknown }>): { fetch: TalkFetch; seen: { url: string; token: string | null }[] } {
  const seen: { url: string; token: string | null }[] = [];
  const fetch: TalkFetch = async (url, init) => {
    seen.push({ url, token: init.headers['X-Auth-Token'] ?? null });
    const answer = answers[url.replace('https://talk.example.com', '')] ?? { status: 404, body: {} };
    return { status: answer.status, text: async () => (typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body)) };
  };
  return { fetch, seen };
}

const RECORDING = {
  title: 'Планёрка',
  createdDate: '2026-12-01T09:00:00.05Z',
  duration: 3000,
  participants: [{ userInfo: { firstname: 'Олег', surname: 'Смирнов' } }, { userInfo: { firstname: 'Марина', surname: 'Соколова' } }],
  transcription: { status: 'complete' },
};
const SUMMARY = {
  shortSummaryV2: {
    status: 'success',
    chunks: [
      { type: 'briefSummaryWithHighlights', timestamp: 2, text: JSON.stringify({ headline: 'Схема старта', summary: 'Олег показал этапы.' }) },
      { type: 'other', timestamp: 5, text: 'не тема' },
      { type: 'briefSummaryWithHighlights', timestamp: 403, text: JSON.stringify({ headline: 'Кэш', summary: '' }) },
    ],
  },
};
const TRANSCRIPT = 'Транскрипция записи "Планёрка" 1 декабря 2026 г\n00:00:02\tОлег Смирнов\tНачнём.\n';

test('fetchTalkRecording: запись, темы из глав пересказа и реплики, ключ в заголовке', async () => {
  const { fetch, seen } = fakeTalk({
    '/api/recordings/AbC123xyz': { status: 200, body: RECORDING },
    '/api/recordings/v2/AbC123xyz/summary': { status: 200, body: SUMMARY },
    '/api/recordings/AbC123xyz/transcript/file?type=Text': { status: 200, body: TRANSCRIPT },
  });
  const recording = await fetchTalkRecording(URL_OF_RECORDING, SPACE, fetch);
  assert.deepEqual(recording, {
    url: URL_OF_RECORDING,
    title: 'Планёрка',
    startedAt: '2026-12-01T09:00:00.050Z',
    durationMin: 50,
    participants: ['Олег Смирнов', 'Марина Соколова'],
    topics: [
      { title: 'Схема старта', at: 2, text: 'Олег показал этапы.' },
      { title: 'Кэш', at: 403, text: '' },
    ],
    transcript: '[00:00:02] Олег Смирнов: Начнём.',
  });
  assert.ok(seen.every(request => request.token === 'talkusr.secret'));
});

test('fetchTalkRecording: ключ не принят — понятная ошибка; нет пересказа и транскрипции — пусто', async () => {
  const refused = fakeTalk({ '/api/recordings/AbC123xyz': { status: 403, body: {} } });
  await assert.rejects(fetchTalkRecording(URL_OF_RECORDING, { ...SPACE, token: 'talkusr.old' }, refused.fetch), /Толк не принял ключ/);
  const missing = fakeTalk({});
  await assert.rejects(fetchTalkRecording(URL_OF_RECORDING, SPACE, missing.fetch), /Запись не найдена/);
  const bare = fakeTalk({
    '/api/recordings/AbC123xyz': { status: 200, body: { ...RECORDING, transcription: { status: 'inProgress' } } },
    '/api/recordings/v2/AbC123xyz/summary': { status: 200, body: { shortSummaryV2: { status: 'inProgress', chunks: [] } } },
  });
  const recording = await fetchTalkRecording(URL_OF_RECORDING, SPACE, bare.fetch);
  assert.deepEqual([recording.topics, recording.transcript], [[], '']);
  assert.ok(!bare.seen.some(request => request.url.includes('/transcript/')));
});
