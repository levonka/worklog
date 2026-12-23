import { HttpError } from './http.ts';
import type { Route, RouteContext, RouteResult } from './http.ts';
import { errorMessage } from './fs-utils.ts';
import { isRecord } from './guards.ts';
import type { IntegrationSetting, SecretKind } from '../shared/model.ts';
import { INTEGRATION_SETTINGS, ProfileError, SECRET_KINDS } from '../shared/model.ts';
import type { IntegrationsEnv } from './integrations.ts';
import { applyIntegrationSetting, readIntegrations, saveChat, saveJenkins, saveTalk } from './integrations.ts';
import { saveP12, secretProblem } from './integration-secrets.ts';
import type { ProfileUploadOptions } from './profile-upload.ts';
import { saveUploadedProfile } from './profile-upload.ts';
import type { SecretWrite } from './secrets.ts';
import { secretWriteError } from './secrets.ts';
import { ValidationError } from './store.ts';

const OK = 200;
const ACCEPTED = 202;
const BAD_REQUEST = 400;
const CONFLICT = 409;
const FAILED = 500;
const UNAVAILABLE = 503;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export interface IntegrationRoutesOptions {
  /** the settings as the env file holds them now: an agent may have changed them since the start */
  env: () => IntegrationsEnv;
  writeSecret: SecretWrite;
  /** the server reads settings only on start; called once the answer is ready */
  restart: () => void;
}

async function body(ctx: RouteContext): Promise<Record<string, unknown>> {
  const raw = await ctx.readBody();
  if (!isRecord(raw)) throw new HttpError(BAD_REQUEST, 'Тело запроса должно быть объектом');
  return raw;
}

function stringField(raw: Record<string, unknown>, name: string): string {
  const value = raw[name];
  if (typeof value !== 'string') throw new HttpError(BAD_REQUEST, `Нет поля ${name}`);
  return value;
}

function settingOf(name: string): IntegrationSetting {
  const setting = INTEGRATION_SETTINGS.find(known => known === name);
  if (setting === undefined) throw new HttpError(BAD_REQUEST, `Неизвестная настройка: ${name}`);
  return setting;
}

function kindOf(name: string): SecretKind {
  const kind = SECRET_KINDS.find(known => known === name);
  if (kind === undefined) throw new HttpError(BAD_REQUEST, 'Неизвестный секрет');
  return kind;
}

/** outside the undo history: settings and secrets are not the user's data */
export function createIntegrationRoutes(options: IntegrationRoutesOptions | undefined, busy: () => Promise<string | null>, importLinks: ProfileUploadOptions['importLinks']): Route[] {
  const ready = (): { opts: IntegrationRoutesOptions; env: IntegrationsEnv } => {
    if (options === undefined) throw new HttpError(UNAVAILABLE, 'Интеграции недоступны');
    return { opts: options, env: options.env() };
  };
  const notBusy = async (): Promise<void> => {
    const reason = await busy();
    if (reason !== null) throw new HttpError(CONFLICT, reason);
  };
  /** a running poller holds the secrets it started with: it restarts, and nothing is written while it cannot */
  const jiraChange = async (ctx: RouteContext, write: (env: IntegrationsEnv, raw: Record<string, unknown>, opts: IntegrationRoutesOptions) => Promise<void>): Promise<RouteResult> => {
    const { opts, env } = ready();
    if (env.profile?.jira === undefined) throw new HttpError(CONFLICT, 'В профиле нет Jira');
    const raw = await body(ctx);
    if (env.jiraOn) await notBusy();
    await write(env, raw, opts);
    const view = (await readIntegrations(env)).jira;
    if (env.jiraOn) opts.restart();
    return { status: OK, body: view };
  };
  return [
    { method: 'GET', pattern: /^\/api\/integrations$/, handler: async () => ({ status: OK, body: await readIntegrations(ready().env) }) },
    {
      method: 'PUT',
      pattern: /^\/api\/profile$/,
      handler: async ctx => {
        const { opts, env } = ready();
        const text = stringField(await body(ctx), 'text');
        await notBusy();
        try {
          const saved = await saveUploadedProfile(text, { profilePath: env.profilePath, envFile: env.envFile, gitlabUser: env.gitlabUser, importLinks });
          opts.restart();
          return { status: ACCEPTED, body: saved };
        } catch (error) {
          if (error instanceof ProfileError) throw new HttpError(BAD_REQUEST, error.message);
          throw new HttpError(FAILED, `Профиль не сохранён: ${errorMessage(error)}. Попробуйте ещё раз`);
        }
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/integrations\/restart$/,
      handler: async () => {
        const { opts } = ready();
        await notBusy();
        opts.restart();
        return { status: ACCEPTED, body: { restarting: true } };
      },
    },
    {
      method: 'PUT',
      pattern: /^\/api\/integrations\/jira\/cert$/,
      handler: ctx =>
        jiraChange(ctx, async (env, raw) => {
          const p12 = stringField(raw, 'p12');
          if (!BASE64.test(p12)) throw new HttpError(BAD_REQUEST, 'Сертификат должен прийти в base64');
          await saveP12(env.jiraFiles.p12Path, Buffer.from(p12, 'base64'));
        }),
    },
    {
      method: 'PUT',
      pattern: /^\/api\/integrations\/jira\/secret$/,
      handler: ctx =>
        jiraChange(ctx, async (env, raw, opts) => {
          const kind = kindOf(stringField(raw, 'kind'));
          const value = stringField(raw, 'value');
          const problem = secretProblem(value);
          if (problem !== null) throw new HttpError(BAD_REQUEST, `Не сохранено: ${problem}`);
          const service = kind === 'token' ? env.jiraFiles.tokenService : env.jiraFiles.keychainService;
          try {
            await opts.writeSecret(service, value);
          } catch (error) {
            // the writer's own message may be anything: only ours reaches the window
            throw new HttpError(FAILED, secretWriteError(env.probes.secretsPlatform, service, error).message);
          }
        }),
    },
    {
      method: 'PUT',
      pattern: /^\/api\/integrations\/talk$/,
      handler: async ctx => {
        const { opts, env } = ready();
        const raw = await body(ctx);
        const key = raw.key === undefined ? '' : stringField(raw, 'key');
        try {
          await saveTalk(env, stringField(raw, 'url'), key, opts.writeSecret);
        } catch (error) {
          if (error instanceof ValidationError) throw new HttpError(BAD_REQUEST, error.message);
          throw new HttpError(FAILED, error instanceof Error ? error.message : 'Не сохранено');
        }
        return { status: OK, body: (await readIntegrations(opts.env())).talk };
      },
    },
    {
      method: 'PUT',
      pattern: /^\/api\/integrations\/chat$/,
      handler: async ctx => {
        const { opts, env } = ready();
        const raw = await body(ctx);
        const token = raw.token === undefined ? '' : stringField(raw, 'token');
        try {
          await saveChat(env, stringField(raw, 'url'), stringField(raw, 'userId'), token, opts.writeSecret);
        } catch (error) {
          if (error instanceof ValidationError) throw new HttpError(BAD_REQUEST, error.message);
          throw new HttpError(FAILED, error instanceof Error ? error.message : 'Не сохранено');
        }
        return { status: OK, body: (await readIntegrations(opts.env())).chat };
      },
    },
    {
      method: 'PUT',
      pattern: /^\/api\/integrations\/jenkins$/,
      handler: async ctx => {
        const { opts, env } = ready();
        const raw = await body(ctx);
        try {
          await saveJenkins(env, stringField(raw, 'host'), stringField(raw, 'user').trim(), stringField(raw, 'token').trim(), opts.writeSecret);
        } catch (error) {
          if (error instanceof ValidationError) throw new HttpError(BAD_REQUEST, error.message);
          throw new HttpError(FAILED, error instanceof Error ? error.message : 'Не сохранено');
        }
        return { status: OK, body: (await readIntegrations(opts.env())).jenkins };
      },
    },
    {
      method: 'PUT',
      pattern: /^\/api\/integrations\/([a-z-]+)$/,
      handler: async ctx => {
        const { opts, env } = ready();
        const setting = settingOf(ctx.params[0]);
        const value = stringField(await body(ctx), 'value');
        await notBusy();
        await applyIntegrationSetting(env, setting, value);
        opts.restart();
        return { status: ACCEPTED, body: { restarting: true } };
      },
    },
  ];
}
