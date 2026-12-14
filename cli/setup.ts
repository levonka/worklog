import { parseArgs } from 'node:util';
import { homedir } from 'node:os';
import path from 'node:path';
import type { SettingName } from '../server/env-file.ts';
import { SETTINGS, isSettingName, readEnvFile, setEnvValue, settingIn, settingProblem } from '../server/env-file.ts';
import type { DoctorConfig, DoctorProbes } from '../server/doctor.ts';
import { errorMessage } from '../server/fs-utils.ts';
import { installPlaces } from '../server/install-mode.ts';
import { platformFrom } from '../server/platform.ts';
import type { CliResult } from './commands.ts';
import { SETUP_USAGES } from './setup-commands.ts';

export interface SetupEnv {
  envFile: string;
}

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const EXIT_ERROR = 1;
const EXIT_USAGE = 2;

export async function runSetup(argv: string[], env: SetupEnv): Promise<CliResult> {
  const [command, ...rest] = argv;
  try {
    if (command === 'config' && rest[0] === 'set') return ok(await configSet(rest.slice(1), env));
    if (command === 'doctor') return await doctor(rest, env);
    if (command === 'where') return where(rest, env);
    if (command === 'integration') return await (await import('./integration.ts')).runIntegration(rest);
    return { code: EXIT_USAGE, stdout: '', stderr: `Использование: worklog ${SETUP_USAGES['config set']}\n` };
  } catch (error) {
    return { code: EXIT_ERROR, stdout: '', stderr: `${errorMessage(error)}\n` };
  }
}

function ok(stdout: string): CliResult {
  return { code: 0, stdout: `${stdout}\n`, stderr: '' };
}

async function configSet(args: string[], env: SetupEnv): Promise<string> {
  const { positionals } = parseArgs({ args, allowPositionals: true, strict: true });
  if (positionals.length !== 2) throw new Error(`Использование: worklog ${SETUP_USAGES['config set']}`);
  const [name, value] = positionals;
  if (!isSettingName(name)) throw new Error(`Неизвестная настройка ${name} (известные: ${SETTINGS.join(', ')})`);
  const problem = value === '' ? null : settingProblem(name, value);
  if (problem !== null) throw new Error(`Некорректное значение ${name}: ${value} (${problem})`);
  await setEnvValue(env.envFile, name, value);
  return value === '' ? `${name} убрана из ${env.envFile}` : `${name}=${value} → ${env.envFile}`;
}

/** the settings as the server would take them, or why they cannot be read */
async function doctorConfig(): Promise<DoctorConfig | string> {
  try {
    const config = await import('../server/config.ts');
    return {
      dataDir: config.DATA_DIR,
      ...(config.SNAPSHOT_PLACE.installMode === 'program' ? { ...config.SNAPSHOT_PLACE, programHome: config.PROGRAM_HOME } : config.SNAPSHOT_PLACE),
      codeRoot: config.CODE_ROOT,
      chromeDir: config.CHROME_DIR,
      linksBrowser: config.LINKS_BROWSER,
      agents: config.AGENT_SETUP,
      editor: config.EDITOR,
      terminal: config.TERMINAL,
      port: config.PORT,
      profilePath: config.PROFILE_PATH,
      profileSource: config.PROFILE_SOURCE,
      jiraOn: config.JIRA_ON,
      jiraFiles: config.JIRA_FILES,
      transcribe: config.TRANSCRIBE,
    };
  } catch (error) {
    return errorMessage(error);
  }
}

/** the probes with the secret store of the settings; broken settings skip every check that reads a secret */
async function probesOf(): Promise<DoctorProbes> {
  const { doctorProbes } = await import('../server/doctor.ts');
  const { SECURITY_BIN, secretStore } = await import('../server/secrets.ts');
  const { platformOf } = await import('../server/platform.ts');
  try {
    const config = await import('../server/config.ts');
    return doctorProbes(config.PLATFORM, secretStore(config.PLATFORM, { securityBin: SECURITY_BIN, secretsBin: config.SECRETS_BIN }));
  } catch {
    const platform = platformOf(process.platform);
    return doctorProbes(platform, secretStore(platform, { securityBin: SECURITY_BIN, secretsBin: '' }));
  }
}

async function doctor(args: string[], env: SetupEnv): Promise<CliResult> {
  const { values, positionals } = parseArgs({ args, options: { json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  if (positionals.length > 0) return { code: EXIT_USAGE, stdout: '', stderr: `Использование: worklog ${SETUP_USAGES.doctor}\n` };
  const { defaultMachine, formatChecks, runDoctor } = await import('../server/doctor.ts');
  const settings = await import('../server/config.ts').catch(() => null);
  const checks = await runDoctor(defaultMachine(ROOT_DIR, env.envFile, settings?.PLATFORM, settings?.WT_BIN), await doctorConfig(), await probesOf());
  const failed = checks.some(item => item.status === 'fail');
  const stdout = values.json === true ? JSON.stringify({ ok: !failed, checks }, null, 2) : formatChecks(checks);
  return { code: failed ? EXIT_ERROR : 0, stdout: `${stdout}\n`, stderr: '' };
}

/** the mode and folders of this Worklog: a broken env file or setting is a warning, not a failure */
function where(args: string[], env: SetupEnv): CliResult {
  const { values, positionals } = parseArgs({ args, options: { json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  if (positionals.length > 0) return { code: EXIT_USAGE, stdout: '', stderr: `Использование: worklog ${SETUP_USAGES.where}\n` };
  const warnings: string[] = [];
  let file: Record<string, string> = {};
  try {
    file = readEnvFile(env.envFile);
  } catch (error) {
    warnings.push(errorMessage(error));
  }
  const get = (name: SettingName): string | undefined => {
    try {
      return settingIn(file, name);
    } catch (error) {
      warnings.push(errorMessage(error));
      return undefined;
    }
  };
  const settings = { installMode: get('WORKLOG_INSTALL_MODE'), home: get('WORKLOG_HOME'), dataDir: get('WORKLOG_DATA_DIR') };
  const places = installPlaces(platformFrom(process.env.WORKLOG_PLATFORM, process.platform), ROOT_DIR, settings, process.env, homedir());
  // agent shells often merge stderr into stdout: with --json the warnings stay inside the JSON
  if (values.json === true) return { code: 0, stdout: `${JSON.stringify({ ...places, warnings }, null, 2)}\n`, stderr: '' };
  const lines = Object.entries(places).map(([key, value]) => `${key}: ${value ?? 'null'}`);
  return { code: 0, stdout: `${lines.join('\n')}\n`, stderr: warnings.map(line => `${line}\n`).join('') };
}
