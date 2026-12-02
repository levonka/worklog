import { parseArgs } from 'node:util';
import path from 'node:path';
import type { IntegrationLine, IntegrationState, IntegrationsView } from '../shared/model.ts';
import { AGENT_LABELS, TERMINAL_OPEN_LABELS } from '../shared/model.ts';
import type { IntegrationsEnv } from '../server/integrations.ts';
import type { CliResult } from './commands.ts';
import { SETUP_USAGES } from './setup-commands.ts';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const EXIT_USAGE = 2;
const STATE_LABELS: Record<IntegrationState, string> = { on: 'подключена', none: 'не подключена', off: 'отключена', error: 'ошибка' };
const EDITOR_LABELS = { jetbrains: 'JetBrains', vscode: 'VS Code', cursor: 'Cursor' } as const;

async function integrationsEnv(): Promise<IntegrationsEnv> {
  const config = await import('../server/config.ts');
  const { loadProfile } = await import('../server/profile.ts');
  const { defaultMachine, defaultProbes } = await import('../server/doctor.ts');
  const { findBin } = await import('../server/integrations.ts');
  const { profile, error } = await loadProfile(config.PROFILE_PATH);
  if (error !== null) throw new Error(error);
  return {
    profile,
    envFile: config.ENV_FILE,
    jiraOn: config.JIRA_ON,
    jiraFiles: config.JIRA_FILES,
    transcribe: config.TRANSCRIBE,
    agents: config.AGENT_SETUP,
    terminal: config.TERMINAL,
    editor: config.EDITOR,
    terminalApps: defaultMachine(ROOT_DIR, config.ENV_FILE).apps.terminals,
    probes: { ...defaultProbes, findBin },
  };
}

function lineText(name: string, line: IntegrationLine): string[] {
  const head = `${name}: ${STATE_LABELS[line.state]} — ${line.detail}`;
  return line.state === 'error' && line.fix !== undefined ? [head, `    → ${line.fix}`] : [head];
}

export function formatIntegrations(view: IntegrationsView): string {
  const lines = [
    ...(view.jira === null ? [] : lineText('Jira', view.jira)),
    ...lineText('Расшифровка созвонов', view.transcribe),
    ...(view.secondAgent === null ? [] : lineText(`Второй агент (${AGENT_LABELS[view.secondAgent.agent]})`, view.secondAgent)),
    `Терминал: ${TERMINAL_OPEN_LABELS[view.terminal.value]} (установлены: ${view.terminal.installed.map(name => TERMINAL_OPEN_LABELS[name]).join(', ') || 'нет'})`,
    `Редактор: ${view.editor.value === null ? 'нет' : EDITOR_LABELS[view.editor.value]} (установлены: ${view.editor.installed.map(name => EDITOR_LABELS[name]).join(', ') || 'нет'})`,
  ];
  return lines.join('\n');
}

/** `integration list [--json]`, `integration set <setting> <value>`; a running Worklog restarts to take the setting */
export async function runIntegration(args: string[]): Promise<CliResult> {
  const [sub, ...rest] = args;
  const { readIntegrations, applyIntegrationSetting, INTEGRATION_SETTINGS } = await import('../server/integrations.ts');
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
    await applyIntegrationSetting(await integrationsEnv(), setting, positionals[1]);
    const { PORT } = await import('../server/config.ts');
    const { worklogHealth } = await import('../server/doctor.ts');
    if ((await worklogHealth(PORT)) !== 'worklog') return { code: 0, stdout: `${setting}: ${positionals[1]}\n`, stderr: '' };
    const { launchRestart } = await import('../server/server-process.ts');
    launchRestart(ROOT_DIR);
    return { code: 0, stdout: `${setting}: ${positionals[1]}\nWorklog перезапускается, окно переподключится само\n`, stderr: '' };
  }
  return usage();
}

function usage(): CliResult {
  return { code: EXIT_USAGE, stdout: '', stderr: `Использование: worklog ${SETUP_USAGES['integration list']}\n       worklog ${SETUP_USAGES['integration set']}\n` };
}
