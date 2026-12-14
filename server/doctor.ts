import { execFile } from 'node:child_process';
import { access, constants, lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import http from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import type { Agent, Profile, ProfileJira, Terminal } from '../shared/model.ts';
import { INTEGRATION_TASK_PHRASES, TERMINALS_BY_PLATFORM } from '../shared/model.ts';
import type { EditorCommand } from './code-files.ts';
import { EDITOR_BINS } from './code-files.ts';
import type { AgentSetup } from './agents.ts';
import { installedAgents } from './agents.ts';
import { appBundlePath, appBundleState, launcherSourceHash } from './app-bundle.ts';
import { dataRepoState } from './data-git.ts';
import type { SnapshotPlace } from './data-snapshot.ts';
import { listSnapshots } from './data-snapshot.ts';
import type { LinksBrowser, SettingName } from './env-file.ts';
import { isSettingName, parseEnvFile } from './env-file.ts';
import { errorMessage, isErrorCode } from './fs-utils.ts';
import { isRecord } from './guards.ts';
import type { JiraErrorKind, JiraFiles, JiraRequest, ReadPassword } from './jira.ts';
import { JiraError, httpsRequest, jiraConfig, jiraUser } from './jira.ts';
import type { Platform } from './platform.ts';
import { platformOf, SECRET_STORE_LABEL, winSystemBin } from './platform.ts';
import type { SecretStore } from './secrets.ts';
import { loadProfile } from './profile.ts';
import { Store } from './store.ts';
import type { TranscribeConfig } from './transcribe.ts';

export const CHECK_IDS = ['macos', 'node', 'git', 'chrome', 'agents', 'env', 'code-root', 'profile', 'web', 'swiftc', 'app', 'p12', 'token', 'jira', 'port', 'skills', 'codex-data', 'cli', 'terminal', 'editor', 'transcribe', 'data'] as const;
export type CheckId = (typeof CHECK_IDS)[number];
export const CHECK_STATUSES = ['ok', 'warn', 'fail', 'skip'] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];
const JIRA_CHECKS = ['p12', 'token', 'jira'] as const satisfies readonly CheckId[];

export interface Check {
  id: CheckId;
  status: CheckStatus;
  detail: string;
  fix?: string;
}

export interface DoctorMachine {
  platform: string;
  nodeVersion: string;
  execPath: string;
  rootDir: string;
  envFile: string;
  /** where each agent looks for skills */
  skillsDirs: Record<Agent, string>;
  /** ~/.codex/config.toml */
  codexConfig: string;
  binDir: string;
  /** ~/Applications/Worklog.app */
  appDir: string;
  apps: { chrome: string[]; terminals: Partial<Record<Terminal, string>> };
}

/** how snapshots of the data are kept: git (the default) or, in the program, copies in `snapshotsDir`; the program's command and skills lead into `programHome` */
export type DoctorConfig = DoctorFields & (SnapshotPlace & { installMode: 'program'; programHome: string } | SnapshotPlace & { installMode?: 'clone'; programHome?: undefined });

interface DoctorFields {
  dataDir: string;
  codeRoot: string | undefined;
  chromeDir: string;
  /** where links open; Chrome is needed only for 'chrome' in the program */
  linksBrowser: LinksBrowser;
  agents: AgentSetup;
  /** null: the colleague has no editor of ours */
  editor: EditorCommand | null;
  terminal: Terminal;
  port: number;
  profilePath: string;
  profileSource: string | undefined;
  /** false: Jira is put off until WORKLOG_JIRA=on */
  jiraOn: boolean;
  jiraFiles: JiraFiles;
  transcribe: TranscribeConfig;
}

export type Health = 'free' | 'worklog' | 'other';

export interface DoctorProbes {
  run(bin: string, args: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }>;
  readPassword: ReadPassword;
  /** where readPassword looks: the texts about a missing secret name it */
  secretsPlatform: Platform;
  jiraRequest: JiraRequest;
  health(port: number): Promise<Health>;
}

const MIN_NODE = 24;
const HEALTH_TIMEOUT_MS = 2000;
const TERMINAL_LABELS: Record<Terminal, string> = { warp: 'Warp', iterm: 'iTerm2', terminal: 'Terminal', 'windows-terminal': 'Windows Terminal', powershell: 'PowerShell' };
const JIRA_FIXES: Record<JiraErrorKind, string> = {
  token: 'создай новый токен: INSTALL.md, раздел про токен Jira',
  cert: 'сертификат не тот, истёк или не открывается: INSTALL.md, раздел про сертификат Jira',
  'server-cert': 'Node не доверяет сертификату сервера Jira: положи корневой сертификат компании в файл из WORKLOG_JIRA_CA (~/.config/worklog/jira-ca.crt)',
  network: 'нет связи с Jira: включи VPN и повтори',
  other: 'повтори позже; не проходит — посмотри server.log в папке logs',
};
export const INTEGRATIONS_PAGE = 'страница «Интеграции» в окне Worklog';
const AUTOMATION_NOTE = 'при первом запуске агента macOS спросит, можно ли управлять терминалом («Автоматизация») — нажать «Разрешить»';

function check(id: CheckId, status: CheckStatus, detail: string, fix?: string): Check {
  return fix === undefined ? { id, status, detail } : { id, status, detail, fix };
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function isExecutable(file: string): Promise<boolean> {
  if (!path.isAbsolute(file)) return false;
  try {
    await access(file, constants.X_OK);
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/** `platform` and `wtBin` from the settings: Windows Terminal is offered only where PATH finds its wt.exe */
export function defaultMachine(rootDir: string, envFile: string, platform: Platform = platformOf(process.platform), wtBin: string | null = null): DoctorMachine {
  const home = homedir();
  return {
    platform: process.platform,
    nodeVersion: process.versions.node,
    execPath: process.execPath,
    rootDir,
    envFile,
    skillsDirs: { claude: process.env.CLAUDE_SKILLS_DIR || path.join(home, '.claude', 'skills'), codex: process.env.CODEX_SKILLS_DIR || path.join(home, '.agents', 'skills') },
    codexConfig: path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'),
    binDir: process.env.WORKLOG_BIN_DIR || path.join(home, '.local', 'bin'),
    appDir: appBundlePath(),
    apps: {
      chrome: ['/Applications/Google Chrome.app', path.join(home, 'Applications', 'Google Chrome.app')],
      terminals:
        platform === 'win'
          ? { ...(wtBin === null ? {} : { 'windows-terminal': wtBin }), powershell: winSystemBin(process.env, 'powershell') }
          : { warp: '/Applications/Warp.app', iterm: '/Applications/iTerm.app', terminal: '/System/Applications/Utilities/Terminal.app' },
    },
  };
}

export function doctorProbes(secretsPlatform: Platform, secrets: SecretStore): DoctorProbes {
  return {
    run: (bin, args, cwd) =>
      new Promise(resolve => {
        execFile(bin, args, { cwd, timeout: 10_000 }, (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
          resolve({ code, stdout, stderr });
        });
      }),
    readPassword: service => secrets.read(service),
    secretsPlatform,
    jiraRequest: httpsRequest,
    health: worklogHealth,
  };
}

/** who answers on the port: nobody, Worklog, or some other program */
export function worklogHealth(port: number): Promise<Health> {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: HEALTH_TIMEOUT_MS }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve(isWorklogHealth(body) ? 'worklog' : 'other'));
      res.on('error', () => resolve('other'));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', error => resolve(isErrorCode(error, 'ECONNREFUSED') ? 'free' : 'other'));
  });
}

function isWorklogHealth(body: string): boolean {
  try {
    const value: unknown = JSON.parse(body);
    return isRecord(value) && value.ok === true && typeof value.clients === 'number';
  } catch {
    return false;
  }
}

export async function runDoctor(machine: DoctorMachine, config: DoctorConfig | string, probes: DoctorProbes): Promise<Check[]> {
  const checks: Check[] = [
    machine.platform === 'darwin' ? check('macos', 'ok', 'macOS') : check('macos', 'fail', `нужна macOS, а это ${machine.platform}`),
    nodeCheck(machine),
    await gitCheck(probes),
  ];
  if (typeof config === 'string') {
    checks.push(check('env', 'fail', config, 'worklog config set <ИМЯ> <значение>'));
    const later = CHECK_IDS.filter(id => !checks.some(done => done.id === id));
    return [...checks, ...later.map(id => check(id, 'skip', 'сначала исправь настройки'))];
  }
  const { profile, error: profileError } = await loadProfile(config.profilePath);
  // the certificate, token and Jira checks would each read the same secrets
  const passwords = new Map<string, Promise<string | null>>();
  const readOnce: ReadPassword = service => {
    const known = passwords.get(service);
    if (known !== undefined) return known;
    const reading = probes.readPassword(service);
    passwords.set(service, reading);
    return reading;
  };
  const once: DoctorProbes = { ...probes, readPassword: readOnce };
  const jiraChecks = (async (): Promise<Check[]> => {
    if (profileError !== null) return JIRA_CHECKS.map(id => check(id, 'skip', 'профиль не прочитан — см. строку profile'));
    if (profile?.jira !== undefined && !config.jiraOn) return JIRA_CHECKS.map(id => check(id, 'skip', `Jira не подключена — ${INTEGRATIONS_PAGE}`));
    const p12 = await p12Check(profile?.jira, config.jiraFiles, once);
    const token = await tokenCheck(profile?.jira, config.jiraFiles, once);
    return [p12, token, await jiraCheck(profile?.jira, config.jiraFiles, once, p12, token)];
  })();
  const web = exists(path.join(machine.rootDir, 'web', 'dist', 'web', 'browser', 'index.html')).then(built =>
    built ? check('web', 'ok', 'фронт собран') : check('web', 'fail', 'фронт не собран', `в ${machine.rootDir}: npm ci && npm ci --prefix web && npm run build`),
  );
  // the program is itself the app: nothing to build, so no swiftc and no Worklog.app checks
  const program = config.installMode === 'program';
  const [chrome, agents, env, codeRoot, webCheck, swiftc, app, jira, port, skills, codexData, cli, terminal, editor, transcribe, data] = await Promise.all([
    chromeCheck(machine, config),
    agentsCheck(config.agents),
    envCheck(machine),
    codeRootCheck(config, probes),
    web,
    program ? null : swiftcCheck(probes),
    program ? null : appCheck(machine, probes),
    jiraChecks,
    portCheck(config.port, machine.rootDir, probes),
    skillsCheck(machine, config),
    codexDataCheck(machine, config),
    cliCheck(machine, config),
    terminalCheck(machine, config.terminal, probes.secretsPlatform),
    editorCheck(config.editor, probes.secretsPlatform),
    transcribeCheck(config.transcribe, probes),
    dataCheck(config),
  ]);
  checks.push(chrome, agents, env, codeRoot, profileCheck(config, profile, profileError), webCheck, ...(swiftc === null ? [] : [swiftc]), ...(app === null ? [] : [app]), ...jira, port, skills, codexData, cli, terminal, editor, transcribe, data);
  return checks;
}

function nodeCheck(machine: DoctorMachine): Check {
  const major = Number(machine.nodeVersion.split('.')[0]);
  const detail = `${machine.nodeVersion} (${machine.execPath})`;
  return major >= MIN_NODE ? check('node', 'ok', detail) : check('node', 'fail', `${detail}, нужен ${MIN_NODE}+`, `поставь Node ${MIN_NODE}+ и укажи его: worklog config set WORKLOG_NODE <полный путь к node>`);
}

async function swiftcCheck(probes: DoctorProbes): Promise<Check> {
  const result = await probes.run('swiftc', ['--version']);
  if (result.code !== 0) return check('swiftc', 'warn', 'swiftc не найден: без него нет приложения Worklog, только окно Chrome', 'xcode-select --install');
  return check('swiftc', 'ok', `${result.stdout}${result.stderr}`.split('\n').find(line => line.trim() !== '')?.trim() ?? 'swiftc');
}

async function appCheck(machine: DoctorMachine, probes: DoctorProbes): Promise<Check> {
  const rootDir = await realpath(machine.rootDir).catch(() => machine.rootDir);
  const state = await appBundleState(machine.appDir, rootDir, {
    readPlist: async (app, key) => {
      const result = await probes.run('plutil', ['-extract', key, 'raw', '-o', '-', path.join(app, 'Contents', 'Info.plist')]);
      return result.code === 0 ? result.stdout.trimEnd() : null;
    },
    exists,
    hasSwiftc: async () => (await probes.run('swiftc', ['--version'])).code === 0,
  });
  if (state === 'ours') {
    const built = (await probes.run('plutil', ['-extract', 'WorklogSourceHash', 'raw', '-o', '-', path.join(machine.appDir, 'Contents', 'Info.plist')])).stdout.trimEnd();
    const current = await launcherSourceHash(rootDir).catch(() => built);
    if (built !== current) return check('app', 'warn', 'приложение Worklog собрано из старой версии', `в ${machine.rootDir}: npm run launcher`);
    return check('app', 'ok', machine.appDir);
  }
  if (state === 'other') return check('app', 'warn', 'Worklog.app собрано из другой папки или чужое', `убери или переименуй ${machine.appDir}, затем в ${machine.rootDir}: npm run launcher`);
  return check('app', 'warn', 'приложение Worklog не собрано', `в ${machine.rootDir}: npm run launcher`);
}

async function gitCheck(probes: DoctorProbes): Promise<Check> {
  const result = await probes.run('git', ['--version']);
  return result.code === 0 ? check('git', 'ok', result.stdout.trim()) : check('git', 'fail', 'git не найден', 'xcode-select --install');
}

async function chromeCheck(machine: DoctorMachine, config: DoctorConfig): Promise<Check> {
  const apps = await Promise.all(machine.apps.chrome.map(exists));
  // links open in the default browser in the program unless WORKLOG_LINKS_BROWSER=chrome; then a missing Chrome is a warning, not an error
  const program = config.installMode === 'program';
  const problem = program ? 'warn' : 'fail';
  if (program && config.linksBrowser !== 'chrome') return check('chrome', 'skip', 'ссылки открываются в браузере по умолчанию');
  if (!apps.some(Boolean)) return check('chrome', problem, 'Google Chrome не установлен', 'поставь Google Chrome');
  if (!(await exists(config.chromeDir))) return check('chrome', problem, `нет папки профиля Chrome ${config.chromeDir}`, 'открой Chrome хотя бы раз или укажи папку: worklog config set WORKLOG_CHROME_DIR <папка>');
  return check('chrome', 'ok', config.chromeDir);
}

/** why the program cannot run, or null */
export async function binProblem(bin: string, name: string): Promise<string | null> {
  if (await isExecutable(bin)) return null;
  return path.isAbsolute(bin) ? `${bin} не найден или не запускается` : `нужен полный путь к ${name}, а записано «${bin}»`;
}

async function editorCheck(editor: EditorCommand | null, platform: Platform): Promise<Check> {
  if (editor === null) return check('editor', 'skip', `редактор не выбран — ${INTEGRATIONS_PAGE}`);
  const name = EDITOR_BINS[platform][editor.name];
  const problem = await binProblem(editor.bin, name);
  return problem === null ? check('editor', 'ok', editor.bin) : check('editor', 'fail', problem, `worklog config set WORKLOG_EDITOR_BIN "$(command -v ${name})"`);
}

const AGENT_BIN_SETTINGS: Record<Agent, SettingName> = { claude: 'WORKLOG_CLAUDE_BIN', codex: 'WORKLOG_CODEX_BIN' };

/** the main agent first, then the other one if it is set; each needs a full path to a program that runs */
async function agentsCheck(setup: AgentSetup): Promise<Check> {
  const order = [setup.main, ...installedAgents(setup.bins).filter(agent => agent !== setup.main)];
  const labels: string[] = [];
  for (const agent of order) {
    const bin = setup.bins[agent];
    const problem = bin === undefined ? `нет пути к ${agent}` : await binProblem(bin, agent);
    if (bin === undefined || problem !== null) return check('agents', 'fail', problem ?? '', `worklog config set ${AGENT_BIN_SETTINGS[agent]} "$(command -v ${agent})"`);
    // fnm puts every shell's PATH into a folder that disappears with the shell
    if (bin.includes('/fnm_multishells/')) {
      return check('agents', 'fail', `путь ${bin} пропадёт вместе с оболочкой`, `worklog config set ${AGENT_BIN_SETTINGS[agent]} "$(realpath "$(command -v ${agent})")"`);
    }
    labels.push(agent === setup.main ? `${agent} (основной)` : agent);
  }
  return check('agents', 'ok', labels.join(', '));
}

async function envCheck(machine: DoctorMachine): Promise<Check> {
  let text: string;
  try {
    text = await readFile(machine.envFile, 'utf8');
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) return check('env', 'warn', `нет файла настроек ${machine.envFile}`, 'worklog config set WORKLOG_CODE_ROOT <папка проекта>');
    return check('env', 'fail', `${machine.envFile}: ${errorMessage(error)}`);
  }
  const unknown = Object.keys(parseEnvFile(text)).filter(name => !isSettingName(name));
  if (unknown.length > 0) return check('env', 'warn', `неизвестные настройки: ${unknown.join(', ')}`, `исправь или удали эти строки в ${machine.envFile}`);
  return check('env', 'ok', machine.envFile);
}

async function codeRootCheck(config: DoctorConfig, probes: DoctorProbes): Promise<Check> {
  const fix = 'worklog config set WORKLOG_CODE_ROOT <полный путь к папке рабочего проекта>';
  if (config.codeRoot === undefined) return check('code-root', 'fail', 'папка проекта не задана', fix);
  const result = await probes.run('git', ['-C', config.codeRoot, 'rev-parse', '--is-inside-work-tree']);
  if (result.code !== 0) return check('code-root', 'fail', `${config.codeRoot} — не git-репозиторий`, fix);
  return check('code-root', 'ok', config.codeRoot);
}

function profileCheck(config: DoctorConfig, profile: Profile | null, error: string | null): Check {
  if (error !== null) return check('profile', 'fail', error, 'worklog profile update или worklog profile fetch <ссылка>');
  if (profile === null) return check('profile', 'warn', `нет профиля ${config.profilePath}: Worklog работает без Jira, веток и стендов`, 'worklog profile fetch <ссылка на профиль компании>');
  if (config.profileSource === undefined) return check('profile', 'warn', `версия ${profile.version}, источник не записан — «обнови профиль» не сработает`, 'worklog profile fetch <ссылка на профиль компании>');
  return check('profile', 'ok', `версия ${profile.version}, источник ${config.profileSource}`);
}

export async function p12Check(jira: ProfileJira | undefined, files: JiraFiles, probes: DoctorProbes): Promise<Check> {
  if (jira === undefined) return check('p12', 'skip', 'в профиле нет Jira');
  if (!jira.clientCert) return check('p12', 'skip', 'Jira пускает без сертификата');
  const fix = 'INSTALL.md, раздел про сертификат Jira';
  let pfx: Buffer;
  try {
    pfx = await readFile(files.p12Path);
  } catch {
    return check('p12', 'fail', `нет сертификата ${files.p12Path}`, fix);
  }
  const mode = (await stat(files.p12Path)).mode & 0o777;
  if ((mode & 0o077) !== 0) return check('p12', 'fail', `сертификат доступен другим (права ${mode.toString(8)})`, `chmod 600 '${files.p12Path}'`);
  let passphrase: string | null;
  try {
    passphrase = await probes.readPassword(files.keychainService);
  } catch (error) {
    return check('p12', 'fail', errorMessage(error), fix);
  }
  if (passphrase === null) return check('p12', 'fail', `нет пароля от сертификата в ${SECRET_STORE_LABEL[probes.secretsPlatform]} (${files.keychainService})`, fix);
  const opened = p12Opens(pfx, passphrase);
  if (opened === 'legacy') return check('p12', 'fail', 'Node не открывает сертификат старого формата (RC2)', `перепакуй: ${fix}`);
  if (opened === 'wrong-password') return check('p12', 'fail', 'сертификат не открывается этим паролем', fix);
  return check('p12', 'ok', files.p12Path);
}

/** whether Node opens the certificate with the password: an old RC2 file needs repacking, not another password */
export function p12Opens(pfx: Buffer, passphrase: string): 'ok' | 'legacy' | 'wrong-password' {
  try {
    tls.createSecureContext({ pfx, passphrase });
    return 'ok';
  } catch (error) {
    return /unsupported/i.test(errorMessage(error)) ? 'legacy' : 'wrong-password';
  }
}

export async function tokenCheck(jira: ProfileJira | undefined, files: JiraFiles, probes: DoctorProbes): Promise<Check> {
  if (jira === undefined) return check('token', 'skip', 'в профиле нет Jira');
  let token: string;
  try {
    token = (await probes.readPassword(files.tokenService))?.trim() ?? '';
  } catch (error) {
    return check('token', 'fail', errorMessage(error), 'INSTALL.md, раздел про токен Jira');
  }
  if (token === '') return check('token', 'fail', `нет токена в ${SECRET_STORE_LABEL[probes.secretsPlatform]} (${files.tokenService})`, 'INSTALL.md, раздел про токен Jira');
  return check('token', 'ok', `в ${SECRET_STORE_LABEL[probes.secretsPlatform]} (${files.tokenService})`);
}

export async function jiraCheck(jira: ProfileJira | undefined, files: JiraFiles, probes: DoctorProbes, p12: Check, token: Check): Promise<Check> {
  if (jira === undefined) return check('jira', 'skip', 'в профиле нет Jira');
  if (p12.status === 'fail' || token.status === 'fail') return check('jira', 'skip', 'сначала сертификат и токен');
  try {
    return check('jira', 'ok', `отвечает, пользователь ${await jiraUser(jiraConfig(jira, files, probes.secretsPlatform), probes.readPassword, probes.jiraRequest)}`);
  } catch (error) {
    if (error instanceof JiraError) return check('jira', 'fail', `Jira: ${error.message}`, JIRA_FIXES[error.kind]);
    return check('jira', 'fail', `Jira: ${errorMessage(error)}`, JIRA_FIXES.other);
  }
}

/** off while neither whisper nor its model is set; half set is a failure, not «not connected» */
export async function transcribeCheck(config: TranscribeConfig, probes: DoctorProbes): Promise<Check> {
  const fix = INTEGRATION_TASK_PHRASES['transcribe-fix'];
  if (config.whisperBin === undefined && config.model === undefined) return check('transcribe', 'skip', `расшифровка не подключена — ${INTEGRATIONS_PAGE}`);
  if (config.whisperBin === undefined || config.model === undefined) {
    return check('transcribe', 'fail', `расшифровка настроена не до конца: нет ${config.whisperBin === undefined ? 'WORKLOG_WHISPER_BIN' : 'WORKLOG_WHISPER_MODEL'}`, fix);
  }
  const whisper = await binProblem(config.whisperBin, 'whisper-cli');
  if (whisper !== null) return check('transcribe', 'fail', whisper, fix);
  if (!(await exists(config.model))) return check('transcribe', 'fail', `нет модели ${config.model}`, fix);
  const ffmpeg = path.isAbsolute(config.ffmpegBin) ? await binProblem(config.ffmpegBin, 'ffmpeg') : (await probes.run(config.ffmpegBin, ['-version'])).code === 0 ? null : `${config.ffmpegBin} не найден`;
  if (ffmpeg !== null) return check('transcribe', 'fail', ffmpeg, fix);
  return check('transcribe', 'ok', `whisper, модель ${path.basename(config.model)}`);
}

async function portCheck(port: number, rootDir: string, probes: DoctorProbes): Promise<Check> {
  const health = await probes.health(port);
  if (health === 'free') return check('port', 'ok', `${port} свободен`);
  if (health === 'worklog') return check('port', 'ok', `${port}: работает Worklog`);
  const pid = await hungWorklog(port, rootDir, probes);
  if (pid !== null) return check('port', 'fail', `на порту ${port} завис Worklog`, `kill ${pid}`);
  return check('port', 'fail', `порт ${port} занят другой программой`, `посмотри, кто его держит: lsof -nP -iTCP:${port} -sTCP:LISTEN`);
}

/** the pid on the port when it is this clone's server, started by a full path or from the clone folder */
async function hungWorklog(port: number, rootDir: string, probes: DoctorProbes): Promise<string | null> {
  const pid = (await probes.run('lsof', ['-t', `-iTCP:${port}`, '-sTCP:LISTEN'])).stdout.split('\n')[0].trim();
  if (!/^\d+$/.test(pid)) return null;
  const command = (await probes.run('ps', ['-o', 'command=', '-p', pid])).stdout.trim();
  if (command.endsWith(` ${path.join(rootDir, 'server', 'main.ts')}`)) return pid;
  if (!command.endsWith(' server/main.ts')) return null;
  const cwd = await probes.run('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn']);
  return cwd.stdout.split('\n').includes(`n${rootDir}`) ? pid : null;
}

/** where the link points, null when there is no link; a plain file or folder reads as '' */
async function linkTarget(file: string): Promise<string | null> {
  try {
    return (await lstat(file)).isSymbolicLink() ? await readlink(file) : '';
  } catch {
    return null;
  }
}

const PROGRAM_LINKS_FIX = 'открой программу Worklog: она ставит команду и навыки при каждом запуске';

/** where the links of the command and the skills lead, what to call a foreign one, and how to put them back */
function linksPlace(machine: DoctorMachine, config: DoctorConfig): { root: string; foreign: string; fix: string } {
  if (config.installMode === 'program') return { root: config.programHome, foreign: 'не из этой программы', fix: PROGRAM_LINKS_FIX };
  return { root: machine.rootDir, foreign: 'не из этого клона', fix: `в ${machine.rootDir}: npm run skills` };
}

async function skillsCheck(machine: DoctorMachine, config: DoctorConfig): Promise<Check> {
  const place = linksPlace(machine, config);
  const entries = await readdir(path.join(machine.rootDir, 'skills'), { withFileTypes: true });
  const names = entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
  const missing: string[] = [];
  const foreign: string[] = [];
  for (const agent of installedAgents(config.agents.bins)) {
    const dir = machine.skillsDirs[agent];
    for (const name of names) {
      const target = await linkTarget(path.join(dir, name));
      if (target === null) missing.push(path.join(dir, name));
      else if (target !== path.join(place.root, 'skills', name)) foreign.push(path.join(dir, name));
    }
  }
  if (foreign.length > 0) return check('skills', 'fail', `${place.foreign}: ${foreign.join(', ')}`, 'спроси коллегу, что делать с этими скиллами; без его ответа не трогать');
  if (missing.length > 0) return check('skills', 'fail', `не установлены: ${missing.join(', ')}`, place.fix);
  return check('skills', 'ok', installedAgents(config.agents.bins).map(agent => machine.skillsDirs[agent]).join(', '));
}

/** Codex keeps the CLI in its sandbox: without the data folder among its writable roots it asks before every record */
async function codexDataCheck(machine: DoctorMachine, config: DoctorConfig): Promise<Check> {
  if (config.agents.bins.codex === undefined) return check('codex-data', 'skip', 'Codex не установлен');
  const text = await readFile(machine.codexConfig, 'utf8').catch(() => '');
  const listed = text.includes('writable_roots') && (text.includes(JSON.stringify(config.dataDir)) || text.includes(`'${config.dataDir}'`));
  if (listed) return check('codex-data', 'ok', `Codex пишет в ${config.dataDir} без вопросов`);
  return check('codex-data', 'warn', 'Codex будет спрашивать разрешение на каждую запись в данные Worklog', `INSTALL.md, шаг 7: ${config.dataDir} в writable_roots в ${machine.codexConfig}`);
}

async function cliCheck(machine: DoctorMachine, config: DoctorConfig): Promise<Check> {
  const place = linksPlace(machine, config);
  const link = path.join(machine.binDir, 'worklog');
  const target = await linkTarget(link);
  if (target === null) return check('cli', 'fail', `нет ${link}`, place.fix);
  if (target !== path.join(place.root, 'bin', 'worklog')) return check('cli', 'fail', `${link} ${place.foreign}`, 'спроси коллегу, что это за файл; без его ответа не трогать');
  return check('cli', 'ok', link);
}

async function terminalCheck(machine: DoctorMachine, terminal: Terminal, platform: Platform): Promise<Check> {
  const app = machine.apps.terminals[terminal];
  const choices = TERMINALS_BY_PLATFORM[platform].join('|');
  if (app === undefined || !(await exists(app))) return check('terminal', 'fail', `${TERMINAL_LABELS[terminal]} не установлен${app === undefined ? '' : ` (${app})`}`, `worklog config set WORKLOG_TERMINAL ${choices} — из установленных`);
  // only iTerm2 and Terminal.app are driven through Automation
  return check('terminal', 'ok', terminal === 'iterm' || terminal === 'terminal' ? `${TERMINAL_LABELS[terminal]}; ${AUTOMATION_NOTE}` : TERMINAL_LABELS[terminal]);
}

async function dataCheck(config: DoctorConfig): Promise<Check> {
  const { dataDir } = config;
  if (!(await exists(dataDir))) return check('data', 'fail', `нет папки данных ${dataDir}`, 'worklog data init');
  try {
    await new Store(dataDir).read();
  } catch (error) {
    return check('data', 'fail', `данные не читаются: ${errorMessage(error)}`);
  }
  if (config.installMode === 'program') return snapshotsCheck(dataDir, config.snapshotsDir);
  const state = await dataRepoState(dataDir);
  if (state === 'own') return check('data', 'ok', dataDir);
  if (state === 'shared') return check('data', 'warn', `${dataDir} лежит в git кода, а не в своём`);
  return check('data', 'fail', `у ${dataDir} нет своего git`, 'worklog data init');
}

async function snapshotsCheck(dataDir: string, snapshotsDir: string): Promise<Check> {
  let names: string[];
  try {
    names = await listSnapshots(snapshotsDir);
  } catch (error) {
    return check('data', 'fail', `${dataDir}: снимки данных не читаются: ${errorMessage(error)}`);
  }
  const last = names.at(-1);
  if (last === undefined) return check('data', 'warn', `${dataDir}: снимков данных ещё нет`);
  const [day, time] = last.split('T');
  return check('data', 'ok', `${dataDir}; снимков: ${names.length}, последний ${day} ${time.slice(0, 5).replace('-', ':')}`);
}

export function formatChecks(checks: readonly Check[]): string {
  const marks: Record<CheckStatus, string> = { ok: '✓', warn: '!', fail: '✗', skip: '–' };
  const lines = checks.flatMap(item => {
    const line = `${marks[item.status]} ${item.id}: ${item.detail}`;
    return item.fix !== undefined && (item.status === 'fail' || item.status === 'warn') ? [line, `    → ${item.fix}`] : [line];
  });
  const fails = checks.filter(item => item.status === 'fail').length;
  const warns = checks.filter(item => item.status === 'warn').length;
  lines.push(fails > 0 ? `Ошибок: ${fails}` : warns > 0 ? `Ошибок нет, предупреждений: ${warns}` : 'Всё в порядке');
  return lines.join('\n');
}
