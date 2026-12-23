import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import path from 'node:path';
import type { AgentModelView, IntegrationLine, IntegrationState, IntegrationsView } from '../shared/model.ts';
import { AGENT_APP_LABELS, AGENT_LABELS, agentModelText } from '../shared/model.ts';
import type { IntegrationsEnv } from '../server/integrations.ts';
import type { CliResult } from './commands.ts';
import { SETUP_USAGES } from './setup-commands.ts';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const EXIT_USAGE = 2;
const RESTARTING = 'Worklog перезапускается, окно переподключится само';
const STATE_LABELS: Record<IntegrationState, string> = { on: 'подключена', none: 'не подключена', off: 'отключена', error: 'ошибка' };
const EDITOR_LABELS = { jetbrains: 'JetBrains', vscode: 'VS Code', cursor: 'Cursor' } as const;
const TERMINAL_LABELS = { warp: 'Warp', iterm: 'iTerm2', terminal: 'Терминал', 'windows-terminal': 'Windows Terminal', powershell: 'PowerShell' } as const;

async function integrationsEnv(): Promise<IntegrationsEnv> {
  const config = await import('../server/config.ts');
  const { loadProfile } = await import('../server/profile.ts');
  const { defaultMachine, doctorProbes } = await import('../server/doctor.ts');
  const { findBin } = await import('../server/integrations.ts');
  const { SECURITY_BIN, secretStore } = await import('../server/secrets.ts');
  const { companyTls, createJenkins } = await import('../server/jenkins.ts');
  const { profile, error } = await loadProfile(config.PROFILE_PATH);
  if (error !== null) throw new Error(error);
  const secrets = secretStore(config.PLATFORM, { securityBin: SECURITY_BIN, secretsBin: config.SECRETS_BIN });
  const readSecret = (service: string): Promise<string | null> => secrets.read(service);
  return {
    profile,
    profilePath: config.PROFILE_PATH,
    gitlabUser: config.GITLAB_USER,
    envFile: config.ENV_FILE,
    jiraOn: config.JIRA_ON,
    jiraFiles: config.JIRA_FILES,
    transcribe: config.TRANSCRIBE,
    agents: config.AGENT_SETUP,
    terminal: config.TERMINAL,
    editor: config.EDITOR,
    platform: config.PLATFORM,
    talkOrigin: config.TALK_ORIGIN,
    talkService: config.TALK_SERVICE,
    chatOrigin: config.CHAT_ORIGIN,
    chatUser: config.CHAT_USER,
    chatService: config.CHAT_SERVICE,
    branch: config.PERSONAL_BRANCH,
    models: config.AGENT_MODELS,
    home: homedir(),
    jenkins: createJenkins({ readPassword: readSecret, tls: companyTls(config.JIRA_FILES, readSecret) }),
    terminalApps: defaultMachine(ROOT_DIR, config.ENV_FILE, config.PLATFORM, config.WT_BIN).apps.terminals,
    probes: { ...doctorProbes(config.PLATFORM, secrets), findBin },
  };
}

function lineText(name: string, line: IntegrationLine): string[] {
  const head = `${name}: ${STATE_LABELS[line.state]} — ${line.detail}`;
  return line.state === 'error' && line.fix !== undefined ? [head, `    → ${line.fix}`] : [head];
}

function branchText(branch: NonNullable<IntegrationsView['branch']>): string {
  const own = `${branch.template ?? `${branch.profile.prefix}{keys}`}, «${branch.separator ?? branch.profile.separator}»`;
  const fromProfile = `${branch.profile.prefix}{keys}, «${branch.profile.separator}»`;
  return branch.template === null && branch.separator === null ? `Шаблон ветки: ${fromProfile} (из профиля)` : `Шаблон ветки: ${own} (из профиля: ${fromProfile})`;
}

function modelText({ agent, chosen, own }: AgentModelView): string {
  const app = AGENT_APP_LABELS[agent];
  if (chosen.model === undefined && chosen.effort === undefined) return `Модель ${AGENT_LABELS[agent]}: ${agentModelText(own)} (как в ${app})`;
  return `Модель ${AGENT_LABELS[agent]}: ${agentModelText({ ...own, ...chosen })} (в Worklog; у ${app}: ${agentModelText(own)})`;
}

export function formatIntegrations(view: IntegrationsView): string {
  const lines = [
    ...(view.jira === null ? [] : lineText('Jira', view.jira)),
    ...lineText('Расшифровка созвонов', view.transcribe),
    ...lineText('Толк', view.talk),
    ...lineText('Rocket.Chat', view.chat),
    ...view.jenkins.flatMap(line => lineText(`Jenkins ${line.host}`, line)),
    ...(view.secondAgent === null ? [] : lineText(`Второй агент (${AGENT_LABELS[view.secondAgent.agent]})`, view.secondAgent)),
    `Терминал: ${TERMINAL_LABELS[view.terminal.value]} (установлены: ${view.terminal.installed.map(name => TERMINAL_LABELS[name]).join(', ') || 'нет'})`,
    `Редактор: ${view.editor.value === null ? 'нет' : EDITOR_LABELS[view.editor.value]} (установлены: ${view.editor.installed.map(name => EDITOR_LABELS[name]).join(', ') || 'нет'})`,
    ...(view.branch === null ? [] : [branchText(view.branch)]),
    ...view.models.map(modelText),
  ];
  return lines.join('\n');
}

/** `integration list [--json]`, `integration set <setting> <value>`; a running Worklog restarts to take the setting */
export async function runIntegration(args: string[]): Promise<CliResult> {
  const [sub, ...rest] = args;
  const { readIntegrations, applyIntegrationSetting } = await import('../server/integrations.ts');
  const { INTEGRATION_SETTINGS } = await import('../shared/model.ts');
  if (sub === 'list') {
    const { values, positionals } = parseArgs({ args: rest, options: { json: { type: 'boolean' } }, allowPositionals: true, strict: true });
    if (positionals.length > 0) return usage();
    const view = await readIntegrations(await integrationsEnv());
    return { code: 0, stdout: `${values.json === true ? JSON.stringify(view, null, 2) : formatIntegrations(view)}\n`, stderr: '' };
  }
  if (sub === 'set') {
    const { positionals } = parseArgs({ args: rest, allowPositionals: true, strict: true });
    const setting = INTEGRATION_SETTINGS.find(name => name === positionals[0]);
    if (positionals.length !== 2 || setting === undefined) return usage();
    const value = positionals[1];
    // a running Worklog writes it itself: it refuses while busy and restarts in its own environment, not the agent's
    const port = await runningPort();
    if (port === null) {
      await applyIntegrationSetting(await integrationsEnv(), setting, value);
      return { code: 0, stdout: `${setting}: ${value}\n`, stderr: '' };
    }
    await ask(port, 'PUT', `/api/integrations/${setting}`, { value });
    return { code: 0, stdout: `${setting}: ${value}\n${RESTARTING}\n`, stderr: '' };
  }
  if (sub === 'restart') {
    if (rest.length > 0) return usage();
    const port = await runningPort();
    if (port === null) return { code: 0, stdout: 'Worklog не запущен — новые настройки он возьмёт при запуске\n', stderr: '' };
    await ask(port, 'POST', '/api/integrations/restart');
    return { code: 0, stdout: `${RESTARTING}\n`, stderr: '' };
  }
  return usage();
}

async function runningPort(): Promise<number | null> {
  const { PORT } = await import('../server/config.ts');
  const { worklogHealth } = await import('../server/doctor.ts');
  return (await worklogHealth(PORT)) === 'worklog' ? PORT : null;
}

/** the server's refusal becomes the command's error */
async function ask(port: number, method: string, route: string, body?: unknown): Promise<void> {
  const answer = await fetch(`http://127.0.0.1:${port}${route}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (answer.ok) return;
  const raw: unknown = await answer.json().catch(() => null);
  const message = typeof raw === 'object' && raw !== null && 'error' in raw && typeof raw.error === 'string' ? raw.error : `Worklog ответил ${answer.status}`;
  throw new Error(message);
}

function usage(): CliResult {
  return { code: EXIT_USAGE, stdout: '', stderr: `Использование: worklog ${SETUP_USAGES['integration list']}\n       worklog ${SETUP_USAGES['integration set']}\n       worklog ${SETUP_USAGES['integration restart']}\n` };
}
