import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { chatAppLink } from '../shared/model.ts';
import { HttpError } from './http.ts';
import type { Route } from './http.ts';
import { isRecord } from './guards.ts';

const OK = 200;
const NO_CONTENT = 204;
const BAD_REQUEST = 400;
const CONFLICT = 409;
const UNAVAILABLE = 503;

const APP_NAME = 'Rocket.Chat.app';
export const ROCKET_CHAT_APP_PATHS: readonly string[] = [path.join('/Applications', APP_NAME), path.join(homedir(), 'Applications', APP_NAME)];

export interface ChatAppOptions {
  /** the chat's origin from the settings as they are now: saving the address needs no restart */
  origin: () => string | null;
  /** the Rocket.Chat desktop app is installed */
  installed: () => Promise<boolean>;
  /** hands a `rocketchat://` link to the system */
  open: (link: string) => Promise<void>;
}

export function rocketChatInstalled(paths: readonly string[]): () => Promise<boolean> {
  return async () => {
    for (const app of paths) {
      try {
        await access(app);
        return true;
      } catch {
        // not here
      }
    }
    return false;
  };
}

/** the window opens links to the chat's conversations in its desktop app */
export function createChatAppRoutes(options: ChatAppOptions | undefined): Route[] {
  return [
    {
      method: 'GET',
      pattern: /^\/api\/chat-app$/,
      handler: async () => ({ status: OK, body: options === undefined ? { origin: null, app: false } : { origin: options.origin(), app: await options.installed() } }),
    },
    {
      method: 'POST',
      pattern: /^\/api\/chat-app\/open$/,
      handler: async ctx => {
        if (options === undefined) throw new HttpError(UNAVAILABLE, 'Открытие в приложении чата не настроено');
        const raw = await ctx.readBody();
        if (!isRecord(raw) || typeof raw.url !== 'string') throw new HttpError(BAD_REQUEST, 'Нет поля url');
        const origin = options.origin();
        if (origin === null) throw new HttpError(CONFLICT, 'Адрес чата не задан на странице «Интеграции»');
        const link = chatAppLink(raw.url, origin);
        if (link === null) throw new HttpError(BAD_REQUEST, 'Не ссылка на переписку в чате');
        if (!(await options.installed())) throw new HttpError(CONFLICT, 'Приложение Rocket.Chat не установлено');
        await options.open(link);
        return { status: NO_CONTENT };
      },
    },
  ];
}
