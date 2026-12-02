import type { IntegrationsView } from '../shared/model.ts';
import { HttpError } from './http.ts';
import type { Route, RouteContext } from './http.ts';
import { isRecord } from './guards.ts';
import type { IntegrationsEnv, IntegrationSetting } from './integrations.ts';
import { applyIntegrationSetting, INTEGRATION_SETTINGS, readIntegrations } from './integrations.ts';
import type { KeychainWrite, SecretKind } from './integration-secrets.ts';
import { saveP12, SECRET_KINDS, secretProblem } from './integration-secrets.ts';

const OK = 200;
const ACCEPTED = 202;
const BAD_REQUEST = 400;
const CONFLICT = 409;
const FAILED = 500;
const UNAVAILABLE = 503;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export interface IntegrationRoutesOptions {
  env: IntegrationsEnv;
  writeSecret: KeychainWrite;
  /** the server reads settings only on start */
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
export function createIntegrationRoutes(options: IntegrationRoutesOptions | undefined, busy: () => Promise<string | null>): Route[] {
  const ready = (): IntegrationRoutesOptions => {
    if (options === undefined) throw new HttpError(UNAVAILABLE, 'Интеграции недоступны');
    return options;
  };
  const jiraView = async (env: IntegrationsEnv): Promise<IntegrationsView['jira']> => (await readIntegrations(env)).jira;
  const withJira = (env: IntegrationsEnv): void => {
    if (env.profile?.jira === undefined) throw new HttpError(CONFLICT, 'В профиле нет Jira');
  };
  // a poller holds the secrets it started with
  const restartIfJiraOn = (opts: IntegrationRoutesOptions): void => {
    if (opts.env.jiraOn) opts.restart();
  };
  return [
    { method: 'GET', pattern: /^\/api\/integrations$/, handler: async () => ({ status: OK, body: await readIntegrations(ready().env) }) },
    {
      method: 'PUT',
      pattern: /^\/api\/integrations\/jira\/cert$/,
      handler: async ctx => {
        const opts = ready();
        withJira(opts.env);
        const p12 = stringField(await body(ctx), 'p12');
        if (!BASE64.test(p12)) throw new HttpError(BAD_REQUEST, 'Сертификат должен прийти в base64');
        await saveP12(opts.env.jiraFiles.p12Path, Buffer.from(p12, 'base64'));
        restartIfJiraOn(opts);
        return { status: OK, body: await jiraView(opts.env) };
      },
    },
    {
      method: 'PUT',
      pattern: /^\/api\/integrations\/jira\/secret$/,
      handler: async ctx => {
        const opts = ready();
        withJira(opts.env);
        const raw = await body(ctx);
        const kind = kindOf(stringField(raw, 'kind'));
        const value = stringField(raw, 'value');
        const problem = secretProblem(value);
        if (problem !== null) throw new HttpError(BAD_REQUEST, `Не сохранено: ${problem}`);
        const service = kind === 'token' ? opts.env.jiraFiles.tokenService : opts.env.jiraFiles.keychainService;
        try {
          await opts.writeSecret(service, value);
        } catch {
          // the writer's own message may be anything: only ours reaches the window
          throw new HttpError(FAILED, `Связка ключей не приняла значение (${service})`);
        }
        restartIfJiraOn(opts);
        return { status: OK, body: await jiraView(opts.env) };
      },
    },
    {
      method: 'PUT',
      pattern: /^\/api\/integrations\/([a-z-]+)$/,
      handler: async ctx => {
        const opts = ready();
        const setting = settingOf(ctx.params[0]);
        const value = stringField(await body(ctx), 'value');
        const reason = await busy();
        if (reason !== null) throw new HttpError(CONFLICT, reason);
        await applyIntegrationSetting(opts.env, setting, value);
        opts.restart();
        return { status: ACCEPTED, body: { restarting: true } };
      },
    },
  ];
}
