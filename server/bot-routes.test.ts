import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BotEntry, BotSettings, BotView } from '../shared/model.ts';
import { BOT_DEFAULTS } from '../shared/model.ts';
import type { Bot } from './bot.ts';
import type { BotRoutesOptions } from './bot-routes.ts';
import { BOT_VIEW_ENTRIES, createBotRoutes } from './bot-routes.ts';
import type { SettingName } from './env-file.ts';
import { HttpError, matchRoute } from './http.ts';
import type { RouteContext } from './http.ts';

function setup(people: string[] = ['ivanov_aa']) {
  const saved: [SettingName, string][] = [];
  let syncs = 0;
  let style = 'коротко';
  const settings: BotSettings = { on: false, people, trigger: BOT_DEFAULTS.trigger, model: BOT_DEFAULTS.model, effort: null, limit: BOT_DEFAULTS.limit, prefix: BOT_DEFAULTS.prefix };
  const entries: BotEntry[] = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, at: '2026-12-14T10:00:00.000Z', login: 'ivanov_aa', question: 'q', link: 'l', branch: null }));
  const bot: Bot = {
    sync: async () => {
      syncs += 1;
    },
    state: () => ({ status: 'live', error: null, queue: 0, busy: false }),
    close: () => {},
  };
  const options: BotRoutesOptions = {
    bot,
    settings: () => settings,
    ready: async () => ({ chat: true, claude: true, code: false }),
    log: async () => entries,
    style: async () => style,
    saveStyle: async text => {
      style = text;
    },
    saveSetting: async (name, value) => {
      saved.push([name, value]);
    },
  };
  return { options, saved, syncs: () => syncs, settings, style: () => style };
}

function isBotView(v: unknown): v is BotView {
  return typeof v === 'object' && v !== null && 'settings' in v && 'state' in v && 'entries' in v && 'ready' in v;
}

async function call(options: BotRoutesOptions | undefined, method: string, pathname: string, body?: unknown): Promise<{ status: number; body?: unknown }> {
  const found = matchRoute(createBotRoutes(options), method, pathname);
  if (found === null) throw new Error(`нет маршрута ${method} ${pathname}`);
  const ctx: RouteContext = { params: found.params, query: new URLSearchParams(), readBody: async () => body };
  try {
    return await found.route.handler(ctx);
  } catch (error) {
    if (error instanceof HttpError) return { status: error.status, body: error.message };
    throw error;
  }
}

test('GET /api/bot: настройки, состояние, последние записи журнала и чего не хватает', async () => {
  const { options } = setup();
  const answer = await call(options, 'GET', '/api/bot');
  assert.equal(answer.status, 200);
  const view = answer.body;
  if (!isBotView(view)) throw new Error('не BotView');
  assert.equal(view.entries.length, BOT_VIEW_ENTRIES);
  assert.equal(BOT_VIEW_ENTRIES, 50);
  assert.deepEqual(view.ready, { chat: true, claude: true, code: false });
  assert.equal(view.state.status, 'live');
  assert.deepEqual(view.settings.people, ['ivanov_aa']);
  assert.equal(view.style, 'коротко');
  assert.ok(!JSON.stringify(view).includes('secret'));
});

test('POST /api/bot: включение пишет WORKLOG_BOT=on и пересинхронизирует бота; выключение — off', async () => {
  const { options, saved, syncs } = setup();
  assert.equal((await call(options, 'POST', '/api/bot', { on: true })).status, 200);
  assert.equal((await call(options, 'POST', '/api/bot', { on: false })).status, 200);
  assert.deepEqual(saved, [
    ['WORKLOG_BOT', 'on'],
    ['WORKLOG_BOT', 'off'],
  ]);
  assert.equal(syncs(), 2);
});

test('POST /api/bot: включение без собеседников — 400; не булево — 400', async () => {
  const { options, saved } = setup([]);
  assert.deepEqual(await call(options, 'POST', '/api/bot', { on: true }), { status: 400, body: 'Добавьте хотя бы одного собеседника' });
  assert.equal((await call(options, 'POST', '/api/bot', { on: 'yes' })).status, 400);
  assert.deepEqual(saved, []);
});

const good = { people: ['ivanov_aa', 'petrova.bb'], trigger: 'бот', model: 'haiku', effort: 'low', limit: 20, prefix: '🤖 Ответ:' };

test('PUT /api/bot/settings: неизвестный effort — 400, пустой — как в Claude Code', async () => {
  const { options, saved } = setup();
  assert.equal((await call(options, 'PUT', '/api/bot/settings', { ...good, effort: 'minimal' })).status, 400);
  assert.equal(saved.length, 0);
  assert.equal((await call(options, 'PUT', '/api/bot/settings', { ...good, effort: '' })).status, 200);
  assert.deepEqual(saved.find(([name]) => name === 'WORKLOG_BOT_EFFORT'), ['WORKLOG_BOT_EFFORT', '']);
});

test('PUT /api/bot/settings: сохраняет каждую настройку и пересинхронизирует', async () => {
  const { options, saved, syncs } = setup();
  assert.equal((await call(options, 'PUT', '/api/bot/settings', good)).status, 200);
  assert.deepEqual(saved, [
    ['WORKLOG_BOT_PEOPLE', 'ivanov_aa,petrova.bb'],
    ['WORKLOG_BOT_TRIGGER', 'бот'],
    ['WORKLOG_BOT_MODEL', 'haiku'],
    ['WORKLOG_BOT_EFFORT', 'low'],
    ['WORKLOG_BOT_LIMIT', '20'],
    ['WORKLOG_BOT_PREFIX', '🤖 Ответ:'],
  ]);
  assert.equal(syncs(), 1);
});

test('PUT /api/bot/settings: неверные значения — 400 с причиной, ничего не сохранено', async () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ ...good, limit: 0 }, 'Вопросов в день: от 1 до 1000'],
    [{ ...good, limit: 1001 }, 'Вопросов в день: от 1 до 1000'],
    [{ ...good, limit: 2.5 }, 'Вопросов в день: от 1 до 1000'],
    [{ ...good, trigger: ' ' }, 'Слово вызова: одно слово без пробелов'],
    [{ ...good, trigger: 'эй бот' }, 'Слово вызова: одно слово без пробелов'],
    [{ ...good, people: ['ivanov aa'] }, 'Логин чата: латиница, цифры, точка, дефис и подчёркивание — ivanov aa'],
    [{ ...good, people: 'ivanov_aa' }, 'Нет поля people'],
    [{ ...good, model: '' }, 'Модель не указана'],
    [{ ...good, model: 'haiku --bare' }, 'Модель: латиница, цифры, точка, дефис'],
    [{ ...good, prefix: '' }, 'Пометка ответа не указана'],
    [{ ...good, prefix: 'а\nб' }, 'Пометка ответа: одна строка'],
  ];
  for (const [body, message] of cases) {
    const { options, saved } = setup();
    assert.deepEqual(await call(options, 'PUT', '/api/bot/settings', body), { status: 400, body: message }, JSON.stringify(body));
    assert.deepEqual(saved, []);
  }
});

test('без бота — 503', async () => {
  assert.equal((await call(undefined, 'GET', '/api/bot')).status, 503);
  assert.equal((await call(undefined, 'POST', '/api/bot', { on: true })).status, 503);
  assert.equal((await call(undefined, 'PUT', '/api/bot/settings', good)).status, 503);
});

test('PUT /api/bot/style: сохраняет манеру без пробелов по краям; длиннее 4000 — 400', async () => {
  const h = setup();
  const answer = await call(h.options, 'PUT', '/api/bot/style', { style: '  со строчной буквы  ' });
  assert.equal(answer.status, 200);
  assert.equal(h.style(), 'со строчной буквы');
  assert.deepEqual(await call(h.options, 'PUT', '/api/bot/style', { style: 'а'.repeat(4001) }), { status: 400, body: 'Манера ответа: не длиннее 4000 символов' });
  assert.deepEqual(await call(h.options, 'PUT', '/api/bot/style', {}), { status: 400, body: 'Нет поля style' });
  assert.equal((await call(undefined, 'PUT', '/api/bot/style', { style: '' })).status, 503);
});
