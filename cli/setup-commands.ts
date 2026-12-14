/** commands that must work while the env file is broken, so they never load server/config.ts up front */
export const SETUP_USAGES = {
  'config set': 'config set <NAME> <value>',
  doctor: 'doctor [--json]',
  where: 'where [--json]',
  'integration list': 'integration list [--json]',
  'integration set': 'integration set <terminal|editor|jira|second-agent|branch-template|branch-separator|claude-model|claude-effort|codex-model|codex-effort> <значение>',
  'integration restart': 'integration restart',
} as const;

export function isSetupCommand(command: string | undefined): boolean {
  return command === 'config' || command === 'doctor' || command === 'integration' || command === 'where';
}
