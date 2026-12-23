import { access, constants, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Agent, AgentModel, Editor, IntegrationLine, IntegrationSetting, IntegrationsView, JenkinsLine, JiraSteps, PersonalBranch, Profile, ProfileJira, Terminal } from '../shared/model.ts';
import { AGENT_LABELS, AGENTS, buildHosts, EDITORS, INTEGRATION_TASK_PHRASES, jiraIntegrationState, jiraStepsDone, jiraTokenPageUrl, profileSummary, TERMINAL_OPEN_LABELS, TERMINALS_BY_PLATFORM } from '../shared/model.ts';
import type { AgentSetup } from './agents.ts';
import { installedAgents } from './agents.ts';
import { agentModelViews } from './agent-models.ts';
import type { EditorCommand } from './code-files.ts';
import { EDITOR_BINS } from './code-files.ts';
import type { Check, DoctorProbes } from './doctor.ts';
import { binProblem, jiraCheck, p12Check, p12Opens, tokenCheck, transcribeCheck } from './doctor.ts';
import type { SettingName } from './env-file.ts';
import { AGENT_MODEL_SETTINGS, NO_EDITOR, setEnvValue, settingProblem } from './env-file.ts';
import { errorMessage } from './fs-utils.ts';
import type { JiraFiles } from './jira.ts';
import { ValidationError } from './store.ts';
import type { TranscribeConfig } from './transcribe.ts';
import { secretProblem } from './integration-secrets.ts';
import type { Platform } from './platform.ts';
import { platformFrom, SECRET_STORE_LABEL } from './platform.ts';
import { loadProfile } from './profile.ts';
import { findProgram } from './win-command.ts';
import type { SecretWrite } from './secrets.ts';
import { secretWriteError } from './secrets.ts';
import { talkOrigin } from './talk.ts';
import { chatOrigin } from './chat.ts';
import type { Jenkins } from './jenkins.ts';
import { jenkinsLogin, jenkinsService, jenkinsTokenPage } from './jenkins.ts';

export interface IntegrationsEnv {
  profile: Profile | null;
  profilePath: string;
  /** fills the profile's links; a link that needs it is skipped without it */
  gitlabUser?: string;
  envFile: string;
  jiraOn: boolean;
  jiraFiles: JiraFiles;
  transcribe: TranscribeConfig;
  agents: AgentSetup;
  terminal: Terminal;
  editor: EditorCommand | null;
  platform: Platform;
  talkOrigin: string | null;
  talkService: string;
  chatOrigin: string | null;
  chatUser: string | null;
  chatService: string;
  /** the personal branch template and separator; empty — the profile's */
  branch: PersonalBranch;
  /** model and effort for each agent's launches */
  models: Partial<Record<Agent, AgentModel>>;
  /** where the agents keep their own settings */
  home: string;
  /** the client that checks the saved Jenkins tokens; none, they are not checked */
  jenkins?: Jenkins;
  /** where each terminal is installed; one without a place is not offered */
  terminalApps: Partial<Record<Terminal, string>>;
  probes: DoctorProbes & { findBin(name: string): Promise<string | null> };
}


const AGENT_BIN_SETTINGS: Record<Agent, SettingName> = { claude: 'WORKLOG_CLAUDE_BIN', codex: 'WORKLOG_CODEX_BIN' };
const AGENT_MODEL_INTEGRATION_SETTINGS: Partial<Record<IntegrationSetting, SettingName>> = {
  'claude-model': AGENT_MODEL_SETTINGS.claude.model,
  'claude-effort': AGENT_MODEL_SETTINGS.claude.effort,
  'codex-model': AGENT_MODEL_SETTINGS.codex.model,
  'codex-effort': AGENT_MODEL_SETTINGS.codex.effort,
};
/** JetBrains: WebStorm first, IntelliJ IDEA otherwise */
export function editorCommands(platform: Platform): Record<Editor, readonly string[]> {
  const bins = EDITOR_BINS[platform];
  // Toolbox puts only its .cmd scripts on PATH
  const jetbrains = platform === 'win' ? [bins.jetbrains, 'webstorm.cmd', 'idea64.exe', 'idea.cmd'] : [bins.jetbrains, 'idea'];
  return { jetbrains, vscode: [bins.vscode], cursor: [bins.cursor] };
}
const JIRA_STEP_NAMES = ['cert', 'password', 'token'] as const satisfies readonly (keyof JiraSteps)[];
const STEP_LABELS: Record<keyof JiraSteps, string> = { cert: 'сертификат', password: 'пароль сертификата', token: 'токен' };

/** WORKLOG_BIN_PATH (folders through `:`, `;` on Windows) — look only there, not the way the user's shell does: the demo and tests */
export function binFinder(searchPath: string | undefined, platform: Platform): (name: string) => Promise<string | null> {
  if (searchPath === undefined || searchPath === '') return name => findProgram(platform, name);
  const dirs = searchPath.split(platform === 'win' ? ';' : ':').filter(dir => dir !== '');
  return async name => {
    for (const dir of dirs) {
      const file = path.join(dir, name);
      try {
        await access(file, constants.X_OK);
        if ((await stat(file)).isFile()) return await realpath(file);
      } catch {
        // not here
      }
    }
    return null;
  };
}

// not through setting(): it is needed before the env file is read
export const findBin = (name: string): Promise<string | null> => binFinder(process.env.WORKLOG_BIN_PATH, platformFrom(process.env.WORKLOG_PLATFORM, process.platform))(name);

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function lineOf(item: Check): IntegrationLine {
  const state = item.status === 'ok' ? 'on' : item.status === 'fail' ? 'error' : 'none';
  return item.fix === undefined ? { state, detail: item.detail } : { state, detail: item.detail, fix: item.fix };
}

async function jiraSteps(jira: ProfileJira, env: IntegrationsEnv): Promise<JiraSteps> {
  const token = (await env.probes.readPassword(env.jiraFiles.tokenService))?.trim() ? 'done' : 'todo';
  if (!jira.clientCert) return { cert: 'skip', password: 'skip', token };
  const pfx = await readFile(env.jiraFiles.p12Path).catch(() => null);
  const passphrase = await env.probes.readPassword(env.jiraFiles.keychainService);
  if (pfx === null) return { cert: 'todo', password: passphrase === null ? 'todo' : 'done', token };
  if (passphrase === null) return { cert: 'done', password: 'todo', token };
  const opened = p12Opens(pfx, passphrase);
  return { cert: opened === 'legacy' ? 'legacy' : 'done', password: opened === 'wrong-password' ? 'todo' : 'done', token };
}

/** a secret that cannot be read makes the line an error with the reason, not the whole page */
async function jiraLine(jira: ProfileJira, env: IntegrationsEnv): Promise<NonNullable<IntegrationsView['jira']>> {
  try {
    return await jiraLineOf(jira, env);
  } catch (error) {
    const step = jira.clientCert ? 'todo' : 'skip';
    return { state: 'error', detail: errorMessage(error), steps: { cert: step, password: step, token: 'todo' }, tokenPageUrl: jiraTokenPageUrl(jira.url) };
  }
}

async function jiraLineOf(jira: ProfileJira, env: IntegrationsEnv): Promise<NonNullable<IntegrationsView['jira']>> {
  const steps = await jiraSteps(jira, env);
  const tokenPageUrl = jiraTokenPageUrl(jira.url);
  if (!env.jiraOn) {
    const state = jiraIntegrationState(false, steps, null);
    return { state, detail: state === 'off' ? 'отключена; сертификат и токен сохранены' : 'не подключена', steps, tokenPageUrl };
  }
  const p12 = await p12Check(jira, env.jiraFiles, env.probes);
  const token = await tokenCheck(jira, env.jiraFiles, env.probes);
  const answer = await jiraCheck(jira, env.jiraFiles, env.probes, p12, token);
  const failed = [p12, token, answer].find(item => item.status === 'fail');
  const state = jiraIntegrationState(true, steps, failed === undefined ? 'ok' : 'fail');
  const shown = failed ?? answer;
  return { ...lineOf(shown), state, steps, tokenPageUrl };
}

async function secondAgentLine(env: IntegrationsEnv): Promise<IntegrationsView['secondAgent']> {
  const agent = AGENTS.find(other => other !== env.agents.main);
  if (agent === undefined) return null;
  const bin = env.agents.bins[agent];
  if (bin !== undefined) {
    const problem = await binProblem(bin, agent);
    return problem === null ? { agent, state: 'on', detail: bin } : { agent, state: 'error', detail: problem, fix: INTEGRATION_TASK_PHRASES['second-agent-fix'] };
  }
  const found = await env.probes.findBin(agent);
  return found === null ? null : { agent, state: 'none', detail: `${AGENT_LABELS[agent]} найден: ${found}` };
}

async function terminalInstalled(env: IntegrationsEnv, terminal: Terminal): Promise<boolean> {
  const app = env.terminalApps[terminal];
  return app !== undefined && (await exists(app));
}

/** only the terminals of the platform: the other system's are never offered */
async function installedTerminals(env: IntegrationsEnv): Promise<Terminal[]> {
  const own = TERMINALS_BY_PLATFORM[env.platform];
  const present = await Promise.all(own.map(terminal => terminalInstalled(env, terminal)));
  return own.filter((_, i) => present[i]);
}

async function editorBin(env: IntegrationsEnv, editor: Editor): Promise<string | null> {
  for (const command of editorCommands(env.platform)[editor]) {
    const found = await env.probes.findBin(command);
    if (found !== null) return found;
  }
  return null;
}

async function installedEditors(env: IntegrationsEnv): Promise<Editor[]> {
  const found = await Promise.all(EDITORS.map(editor => editorBin(env, editor)));
  return EDITORS.filter((_, i) => found[i] !== null);
}

async function talkLine(env: IntegrationsEnv): Promise<IntegrationsView['talk']> {
  const url = env.talkOrigin;
  let key: boolean;
  try {
    key = ((await env.probes.readPassword(env.talkService)) ?? '').trim() !== '';
  } catch (error) {
    return { state: 'error', detail: errorMessage(error), url };
  }
  if (url !== null && key) return { state: 'on', detail: `ключ в ${SECRET_STORE_LABEL[env.probes.secretsPlatform]}`, url };
  const missing = url === null && !key ? 'нет адреса пространства и ключа' : url === null ? 'нет адреса пространства' : 'нет ключа';
  return { state: 'none', detail: missing, url };
}

/** saves the space's address in the env file and the key, when given, in the secret store; a key is needed once */
export async function saveTalk(env: IntegrationsEnv, url: string, key: string, writeSecret: SecretWrite): Promise<void> {
  const origin = talkOrigin(url);
  if (origin === null) throw new ValidationError('Адрес пространства Толка — https-ссылка, например https://<пространство>.example.com');
  if (key === '' && ((await env.probes.readPassword(env.talkService)) ?? '').trim() === '') throw new ValidationError('Нужен персональный ключ: Толк → аватар → Настройки → API ключи');
  if (key !== '') {
    const problem = secretProblem(key);
    if (problem !== null) throw new ValidationError(`Ключ не сохранён: ${problem}`);
    try {
      await writeSecret(env.talkService, key);
    } catch (error) {
      throw secretWriteError(env.probes.secretsPlatform, env.talkService, error);
    }
  }
  await setEnvValue(env.envFile, 'WORKLOG_TALK_URL', origin);
}

const CHAT_USER_ID = /^[A-Za-z0-9]+$/;

async function chatLine(env: IntegrationsEnv): Promise<IntegrationsView['chat']> {
  const { chatOrigin: url, chatUser: userId } = env;
  let token: boolean;
  try {
    token = ((await env.probes.readPassword(env.chatService)) ?? '').trim() !== '';
  } catch (error) {
    return { state: 'error', detail: errorMessage(error), url, userId };
  }
  if (url !== null && userId !== null && token) return { state: 'on', detail: `токен в ${SECRET_STORE_LABEL[env.probes.secretsPlatform]}`, url, userId };
  const missing = [url === null ? 'нет адреса' : null, userId === null ? 'нет user id' : null, token ? null : 'нет токена'].filter(item => item !== null);
  return { state: 'none', detail: missing.join(', '), url, userId };
}

/** saves the address and the user id in the env file and the token, when given, in the secret store; a token is needed once */
export async function saveChat(env: IntegrationsEnv, url: string, userId: string, token: string, writeSecret: SecretWrite): Promise<void> {
  const origin = chatOrigin(url);
  if (origin === null) throw new ValidationError('Адрес чата — https-ссылка, например https://chat.example.com');
  if (!CHAT_USER_ID.test(userId)) throw new ValidationError('User id — из Учетная запись → Токены для личного доступа, показывается вместе с токеном');
  if (token === '' && ((await env.probes.readPassword(env.chatService)) ?? '').trim() === '') throw new ValidationError('Нужен персональный токен: аватар → Учетная запись → Токены для личного доступа');
  if (token !== '') {
    const problem = secretProblem(token);
    if (problem !== null) throw new ValidationError(`Токен не сохранён: ${problem}`);
    try {
      await writeSecret(env.chatService, token);
    } catch (error) {
      throw secretWriteError(env.probes.secretsPlatform, env.chatService, error);
    }
  }
  await setEnvValue(env.envFile, 'WORKLOG_CHAT_URL', origin);
  await setEnvValue(env.envFile, 'WORKLOG_CHAT_USER', userId);
}

async function jenkinsLines(env: IntegrationsEnv): Promise<JenkinsLine[]> {
  return Promise.all(
    buildHosts(env.profile).map(async (host): Promise<JenkinsLine> => {
      let secret: string | null;
      try {
        secret = await env.probes.readPassword(jenkinsService(host));
      } catch (error) {
        return { host, user: null, tokenPageUrl: jenkinsTokenPage(host), state: 'error', detail: errorMessage(error) };
      }
      const user = jenkinsLogin((secret ?? '').trim());
      const base = { host, user, tokenPageUrl: jenkinsTokenPage(host) };
      if (user === null) return { ...base, state: 'none', detail: 'нет токена' };
      if (env.jenkins === undefined) return { ...base, state: 'on', detail: `токен ${user} в ${SECRET_STORE_LABEL[env.probes.secretsPlatform]}` };
      try {
        const name = await env.jenkins.whoAmI(host);
        return { ...base, state: 'on', detail: `вход как ${name}` };
      } catch (error) {
        return { ...base, state: 'error', detail: error instanceof Error ? error.message : 'не проверить токен' };
      }
    }),
  );
}

/** `<login>:<token>` for one Jenkins of the profile, in the secret store; the token is sent only to that host */
export async function saveJenkins(env: IntegrationsEnv, host: string, user: string, token: string, writeSecret: SecretWrite): Promise<void> {
  if (!buildHosts(env.profile).includes(host)) throw new ValidationError(`В профиле нет сборок на ${host}`);
  if (user === '' || user.includes(':') || /\s/.test(user)) throw new ValidationError('Логин Jenkins — тот, под которым входите, без пробелов и двоеточий');
  const problem = secretProblem(token);
  if (problem !== null) throw new ValidationError(`Токен не сохранён: ${problem}`);
  try {
    await writeSecret(jenkinsService(host), `${user}:${token}`);
  } catch (error) {
    throw secretWriteError(env.probes.secretsPlatform, jenkinsService(host), error);
  }
}

export async function readIntegrations(env: IntegrationsEnv): Promise<IntegrationsView> {
  const jira = env.profile?.jira;
  const [profile, jiraView, transcribe, secondAgent, terminals, editors, talk, chat, jenkins] = await Promise.all([
    profileLine(env),
    jira === undefined ? Promise.resolve(null) : jiraLine(jira, env),
    transcribeCheck(env.transcribe, env.probes).then(lineOf),
    secondAgentLine(env),
    installedTerminals(env),
    installedEditors(env),
    talkLine(env),
    chatLine(env),
    jenkinsLines(env),
  ]);
  return {
    profile,
    jira: jiraView,
    transcribe,
    secondAgent,
    terminal: { value: env.terminal, installed: terminals },
    editor: { value: env.editor?.name ?? null, installed: editors },
    talk,
    chat,
    jenkins,
    platform: env.platform,
    branch: branchLine(env),
    models: await agentModelViews(installedAgents(env.agents.bins), env.models, env.home),
  };
}

async function profileLine(env: IntegrationsEnv): Promise<IntegrationLine> {
  const { profile, error } = await loadProfile(env.profilePath);
  if (error !== null) return { state: 'error', detail: error };
  return profile === null ? { state: 'none', detail: 'не загружен' } : { state: 'on', detail: profileSummary(profile) };
}

function branchLine(env: IntegrationsEnv): IntegrationsView['branch'] {
  const branch = env.profile?.branch;
  if (branch === undefined) return null;
  return { template: env.branch.template ?? null, separator: env.branch.separator ?? null, profile: { prefix: branch.prefix, separator: branch.separator } };
}

/** validates, writes the env file; the caller restarts the server */
export async function applyIntegrationSetting(env: IntegrationsEnv, setting: IntegrationSetting, value: string): Promise<void> {
  if (setting === 'terminal') {
    const own = TERMINALS_BY_PLATFORM[env.platform];
    const terminal = own.find(name => name === value);
    if (terminal === undefined) throw new ValidationError(`Неизвестный терминал: ${value} (${own.join(', ')})`);
    if (!(await terminalInstalled(env, terminal))) throw new ValidationError(`Не установлен: ${TERMINAL_OPEN_LABELS[terminal]}`);
    await setEnvValue(env.envFile, 'WORKLOG_TERMINAL', terminal);
    return;
  }
  if (setting === 'editor') {
    if (value === NO_EDITOR) {
      await setEnvValue(env.envFile, 'WORKLOG_EDITOR', NO_EDITOR);
      await setEnvValue(env.envFile, 'WORKLOG_EDITOR_BIN', '');
      return;
    }
    const editor = EDITORS.find(name => name === value);
    if (editor === undefined) throw new ValidationError(`Неизвестный редактор: ${value} (${[...EDITORS, NO_EDITOR].join(', ')})`);
    const bin = await editorBin(env, editor);
    if (bin === null) throw new ValidationError(`Не найдена команда ${editorCommands(env.platform)[editor].join(' или ')}`);
    await setEnvValue(env.envFile, 'WORKLOG_EDITOR', editor);
    await setEnvValue(env.envFile, 'WORKLOG_EDITOR_BIN', bin);
    return;
  }
  if (setting === 'branch-template' || setting === 'branch-separator') {
    const name = setting === 'branch-template' ? 'WORKLOG_BRANCH_TEMPLATE' : 'WORKLOG_BRANCH_SEPARATOR';
    const problem = value === '' ? null : settingProblem(name, value);
    if (problem !== null) throw new ValidationError(problem);
    return setEnvValue(env.envFile, name, value);
  }
  const modelSetting = AGENT_MODEL_INTEGRATION_SETTINGS[setting];
  if (modelSetting !== undefined) {
    const problem = value === '' ? null : settingProblem(modelSetting, value);
    if (problem !== null) throw new ValidationError(problem);
    return setEnvValue(env.envFile, modelSetting, value);
  }
  if (setting === 'jira') {
    const jira = env.profile?.jira;
    if (jira === undefined) throw new ValidationError('В профиле нет Jira');
    if (value === 'off') return setEnvValue(env.envFile, 'WORKLOG_JIRA', 'off');
    if (value !== 'on') throw new ValidationError(`Jira: on или off, а не ${value}`);
    const steps = await jiraSteps(jira, env);
    if (!jiraStepsDone(steps)) {
      const missing = JIRA_STEP_NAMES.filter(step => steps[step] !== 'done' && steps[step] !== 'skip');
      throw new ValidationError(`Сначала: ${missing.map(step => STEP_LABELS[step]).join(', ')}`);
    }
    return setEnvValue(env.envFile, 'WORKLOG_JIRA', 'on');
  }
  if (value === 'on') throw new ValidationError(`Подключает агент: «${INTEGRATION_TASK_PHRASES['second-agent-connect']}»`);
  if (value !== 'off') throw new ValidationError(`Второй агент: off, а не ${value}`);
  const agent = AGENTS.find(other => other !== env.agents.main);
  if (agent !== undefined) await setEnvValue(env.envFile, AGENT_BIN_SETTINGS[agent], '');
}
