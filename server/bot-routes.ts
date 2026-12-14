import type { BotEntry, BotSettings, BotView } from '../shared/model.ts';
import { BOT_STYLE_MAX } from '../shared/model.ts';
import type { Bot } from './bot.ts';
import type { SettingName } from './env-file.ts';
import { settingProblem } from './env-file.ts';
import { isRecord, isString } from './guards.ts';
import { HttpError } from './http.ts';
import type { Route, RouteContext } from './http.ts';

const OK = 200;
const BAD_REQUEST = 400;
const UNAVAILABLE = 503;
export const BOT_VIEW_ENTRIES = 50;
const LIMIT_MAX = 1000;
const LOGIN = /^[A-Za-z0-9._-]+$/;
const MODEL = /^[A-Za-z0-9.-]+$/;

export interface BotRoutesOptions {
  bot: Bot;
  /** as the env file holds them now */
  settings: () => BotSettings;
  ready: () => Promise<BotView['ready']>;
  log: () => Promise<BotEntry[]>;
  style: () => Promise<string>;
  saveStyle: (text: string) => Promise<void>;
  saveSetting: (name: SettingName, value: string) => Promise<void>;
}

const bad = (message: string): HttpError => new HttpError(BAD_REQUEST, message);

async function body(ctx: RouteContext): Promise<Record<string, unknown>> {
  const raw = await ctx.readBody();
  if (!isRecord(raw)) throw bad('Тело запроса должно быть объектом');
  return raw;
}

function settingsOf(raw: Record<string, unknown>): [SettingName, string][] {
  const { people, trigger, model, effort, limit, prefix } = raw;
  if (!Array.isArray(people)) throw bad('Нет поля people');
  const logins = people.map(login => (isString(login) ? login.trim() : ''));
  for (const login of logins) if (!LOGIN.test(login)) throw bad(`Логин чата: латиница, цифры, точка, дефис и подчёркивание — ${login}`);
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > LIMIT_MAX) throw bad(`Вопросов в день: от 1 до ${LIMIT_MAX}`);
  const word = isString(trigger) ? trigger.trim() : '';
  if (word === '' || /\s/.test(word)) throw bad('Слово вызова: одно слово без пробелов');
  const modelName = isString(model) ? model.trim() : '';
  if (modelName === '') throw bad('Модель не указана');
  if (!MODEL.test(modelName)) throw bad('Модель: латиница, цифры, точка, дефис');
  const level = isString(effort) ? effort.trim() : '';
  const effortProblem = level === '' ? null : settingProblem('WORKLOG_BOT_EFFORT', level);
  if (effortProblem !== null) throw bad(effortProblem);
  const mark = isString(prefix) ? prefix.trim() : '';
  if (mark === '') throw bad('Пометка ответа не указана');
  if (/[\r\n]/.test(mark)) throw bad('Пометка ответа: одна строка');
  return [
    ['WORKLOG_BOT_PEOPLE', logins.join(',')],
    ['WORKLOG_BOT_TRIGGER', word],
    ['WORKLOG_BOT_MODEL', modelName],
    ['WORKLOG_BOT_EFFORT', level],
    ['WORKLOG_BOT_LIMIT', String(limit)],
    ['WORKLOG_BOT_PREFIX', mark],
  ];
}

/** outside the undo history: the bot's settings are the machine's, not the user's data */
export function createBotRoutes(options: BotRoutesOptions | undefined): Route[] {
  const ready = (): BotRoutesOptions => {
    if (options === undefined) throw new HttpError(UNAVAILABLE, 'Бот недоступен');
    return options;
  };
  const view = async (opts: BotRoutesOptions): Promise<{ status: number; body: BotView }> => ({
    status: OK,
    body: { settings: opts.settings(), style: await opts.style(), state: opts.bot.state(), entries: (await opts.log()).slice(0, BOT_VIEW_ENTRIES), ready: await opts.ready() },
  });
  return [
    { method: 'GET', pattern: /^\/api\/bot$/, handler: async () => view(ready()) },
    {
      method: 'POST',
      pattern: /^\/api\/bot$/,
      handler: async ctx => {
        const opts = ready();
        const { on } = await body(ctx);
        if (typeof on !== 'boolean') throw bad('Нет поля on');
        if (on && opts.settings().people.length === 0) throw bad('Добавьте хотя бы одного собеседника');
        await opts.saveSetting('WORKLOG_BOT', on ? 'on' : 'off');
        await opts.bot.sync();
        return view(opts);
      },
    },
    {
      method: 'PUT',
      pattern: /^\/api\/bot\/settings$/,
      handler: async ctx => {
        const opts = ready();
        for (const [name, value] of settingsOf(await body(ctx))) await opts.saveSetting(name, value);
        await opts.bot.sync();
        return view(opts);
      },
    },
    {
      method: 'PUT',
      pattern: /^\/api\/bot\/style$/,
      handler: async ctx => {
        const opts = ready();
        const { style } = await body(ctx);
        if (!isString(style)) throw bad('Нет поля style');
        if (style.trim().length > BOT_STYLE_MAX) throw bad(`Манера ответа: не длиннее ${BOT_STYLE_MAX} символов`);
        await opts.saveStyle(style.trim());
        return view(opts);
      },
    },
  ];
}
