import { execFile, spawn } from 'node:child_process';
import type { SpawnOptions } from 'node:child_process';
import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Agent, AgentModel, AgentRequest, AgentRun, BranchPlace, Terminal } from '../shared/model.ts';
import { agentModelArgs, agentModelProblem, baseBranch, DIRECTIONLESS_TEMPLATES, isBranchName, TERMINAL_OPEN_LABELS } from '../shared/model.ts';
import { readdirIfExists, writeTextAtomic, errorMessage } from './fs-utils.ts';
import { HttpError, STATUS_INTERNAL_ERROR } from './http.ts';
import type { Store } from './store.ts';
import { ValidationError } from './store.ts';
import type { Platform } from './platform.ts';
import { winSystemBin } from './platform.ts';
import { cmdSafe, cmdStart } from './win-command.ts';
import { hasRef, prepareWorktree } from './worktree.ts';

const run = promisify(execFile);

export interface AgentConfig {
  /** where the prompts are kept: data/runs */
  runsDir: string;
  /** the working copy the agent's session starts in */
  codeRoot: string;
  /** the installed agents and their binaries */
  bins: Partial<Record<Agent, string>>;
  /** the agent a request without one gets */
  defaultAgent: Agent;
  /** a junction instead of a folder link on Windows */
  platform: Platform;
  /** model and effort from the settings, for a request that does not name them */
  models?: Partial<Record<Agent, AgentModel>>;
  /** where the agents keep their own settings; the user's home when missing */
  home?: string;
  terminal: Terminal;
  /** ~/.warp/tab_configs */
  warpTabDir: string;
  /** /usr/bin/open; tests put a recorder here */
  openBin: string;
  /** /usr/bin/osascript for iTerm2 and Terminal.app; tests put a recorder here */
  osascriptBin: string;
  /** the worklog CLI as a shell word, typed after the agent to close its run; tests put a recorder here */
  cliCommand: string;
  /** the folder of the session's worktree; tests put a fake here */
  prepareWorktree?: typeof prepareWorktree;
  /** Windows Terminal (null: not found), PowerShell and cmd.exe by full path */
  windows?: { wtBin: string | null; powershellBin: string; cmdBin: string };
  /** starts the Windows terminal detached; tests put a recorder here */
  spawnTerminal?: TerminalSpawn;
}

export type TerminalSpawn = (bin: string, args: readonly string[], options: SpawnOptions) => Promise<void>;

const TAB_PREFIX = 'worklog-run-';
const TAB_EXT = '.toml';
const TAB_FILE = /^worklog-run-[0-9a-z]+\.toml$/;
// Warp opens a config within a second; an older one was never opened and only clutters its «+» menu
const STALE_TAB_MS = 10 * 60_000;
const RUN_SCRIPT_EXT = '.ps1';
const RUN_SCRIPT_FILE = /^[0-9a-z]+\.ps1$/;
// Windows PowerShell 5.1 reads a script without it as ANSI and breaks Cyrillic paths
const BOM = '\uFEFF';

/** the shell sees the text as one word, nothing in it expands */
function shellQuoted(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

// a JSON string is a valid TOML basic string: the same escapes, control characters escaped
function tomlString(text: string): string {
  return JSON.stringify(text);
}

export function promptFile(config: AgentConfig, runId: string): string {
  return path.join(config.runsDir, `${runId}.md`);
}

export function tabFile(config: AgentConfig, runId: string): string {
  return path.join(config.warpTabDir, `${TAB_PREFIX}${runId}${TAB_EXT}`);
}

/** Windows: the PowerShell script of the session, next to the prompt */
export function runScriptFile(config: AgentConfig, runId: string): string {
  return path.join(config.runsDir, `${runId}${RUN_SCRIPT_EXT}`);
}

/** a PowerShell string nothing in which expands; PowerShell takes the typographic single quotes for quotes too */
function psQuoted(text: string): string {
  return `'${text.replace(/['\u2018-\u201B]/g, '$&$&')}'`;
}

function modelFlags(run: AgentRun): string[] {
  return agentModelArgs(run.agent ?? 'claude', { ...(run.model === undefined ? {} : { model: run.model }), ...(run.effort === undefined ? {} : { effort: run.effort }) });
}

function agentBin(config: AgentConfig, run: AgentRun): string {
  const agent = run.agent ?? 'claude';
  return config.bins[agent] ?? agent;
}

/** runs the agent with one fixed line naming the prompt file (the task itself never reaches argv: a .cmd agent goes through cmd.exe), closes the run, removes itself */
export function runScript(config: AgentConfig, run: AgentRun, folder: string): string {
  const root = run.agent === 'codex' ? ` -C ${psQuoted(folder)}` : '';
  const exit = (code: number) => `& ${psQuoted(config.cliCommand)} agent exit ${run.id} ${code}`;
  return [
    // the user's $PROFILE may have moved the session elsewhere
    `Set-Location -LiteralPath ${psQuoted(folder)}`,
    `$env:WORKLOG_RUN_ID = ${psQuoted(run.id)}`,
    `$task = ${psQuoted(`Прочитай задание в файле ${promptFile(config, run.id)} и выполни его.`)}`,
    // a missing agent leaves the code of the profile's last program; global, or the script would read its own copy
    '$global:LASTEXITCODE = 1',
    `& ${psQuoted(agentBin(config, run))}${root}${modelFlags(run)
      .map(flag => ` ${psQuoted(flag)}`)
      .join('')} $task`,
    `if ($LASTEXITCODE -eq 0) { ${exit(0)} } else { ${exit(1)} }`,
    `Remove-Item -LiteralPath ${psQuoted(runScriptFile(config, run.id))} -Force -ErrorAction SilentlyContinue`,
    '',
  ].join('\r\n');
}

/** an interactive session of the run's agent with the prompt from the file, then its run closed */
function agentCommand(config: AgentConfig, run: AgentRun, folder: string): string {
  const agent = run.agent ?? 'claude';
  const bin = shellQuoted(config.bins[agent] ?? agent);
  const prompt = `"$(cat ${shellQuoted(promptFile(config, run.id))})"`;
  const root = agent === 'codex' ? ` -C ${shellQuoted(folder)}` : '';
  const flags = modelFlags(run)
    .map(flag => ` ${shellQuoted(flag)}`)
    .join('');
  // && and || rather than $?, which fish does not know
  const exit = (code: number) => `${config.cliCommand} agent exit ${run.id} ${code}`;
  return `WORKLOG_RUN_ID=${run.id} ${bin}${root}${flags} ${prompt} && ${exit(0)} || ${exit(1)}`;
}

/** what iTerm2 and Terminal.app type into the new session */
export function terminalCommand(config: AgentConfig, run: AgentRun, folder: string): string {
  return `cd ${shellQuoted(folder)} && ${agentCommand(config, run, folder)}`;
}

// the command arrives as the script's argument: nothing of it is parsed as AppleScript
const TERMINAL_SCRIPTS: Record<'iterm' | 'terminal', string[]> = {
  terminal: ['on run argv', 'tell application "Terminal"', 'do script (item 1 of argv)', 'activate', 'end tell', 'end run'],
  iterm: [
    'on run argv',
    'tell application "iTerm"',
    'activate',
    'if (count of windows) = 0 then',
    'create window with default profile',
    'else',
    'tell current window to create tab with default profile',
    'end if',
    'tell current session of current window to write text (item 1 of argv)',
    'end tell',
    'end run',
  ],
};

export function terminalScript(terminal: 'iterm' | 'terminal'): string[] {
  return TERMINAL_SCRIPTS[terminal];
}

/** the tab removes its own config first, then runs the agent with the prompt from the file */
export function tabConfig(config: AgentConfig, run: AgentRun, folder: string): string {
  const command = [`rm -f ${shellQuoted(tabFile(config, run.id))};`, agentCommand(config, run, folder)].join(' ');
  const title = tomlString(`✦ ${run.title}`);
  return [
    `name = ${title}`,
    `title = ${title}`,
    '',
    '[[panes]]',
    'id = "main"',
    'type = "terminal"',
    `directory = ${tomlString(folder)}`,
    `commands = [${tomlString(command)}]`,
    '',
  ].join('\n');
}

async function removeStale(dir: string, pattern: RegExp, now: number): Promise<void> {
  // an unreadable folder fails the launch here, not silently: the new file goes there next
  const names = await readdirIfExists(dir);
  await Promise.all(
    names
      .filter(name => pattern.test(name))
      .map(async name => {
        const file = path.join(dir, name);
        const info = await stat(file).catch(() => null);
        if (info !== null && now - info.mtimeMs > STALE_TAB_MS) await rm(file, { force: true });
      }),
  );
}

async function openWarp(config: AgentConfig, started: AgentRun, folder: string, now: Date): Promise<void> {
  await removeStale(config.warpTabDir, TAB_FILE, now.getTime());
  await writeTextAtomic(tabFile(config, started.id), tabConfig(config, started, folder));
  await run(config.openBin, [`warp://tab_config/${TAB_PREFIX}${started.id}`]);
}

/** detached, in its own visible console; resolves once the process has started */
const spawnDetached: TerminalSpawn = (bin, args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn(bin, args, options);
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });

const DETACHED: SpawnOptions = { detached: true, windowsHide: false, stdio: 'ignore' };

async function openWindows(config: AgentConfig, terminal: 'windows-terminal' | 'powershell', started: AgentRun, folder: string, now: Date): Promise<void> {
  const windows = config.windows ?? { wtBin: null, powershellBin: winSystemBin(process.env, 'powershell'), cmdBin: winSystemBin(process.env, 'cmd') };
  const script = runScriptFile(config, started.id);
  const powershell = [windows.powershellBin, '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', script];
  const start = config.spawnTerminal ?? spawnDetached;
  const unsafe = [promptFile(config, started.id), folder, agentBin(config, started), script, windows.powershellBin, config.cliCommand].find(part => !cmdSafe(part));
  if (unsafe !== undefined) throw new Error(`Путь содержит символ, который не пройдёт через cmd: ${unsafe}`);
  if (terminal === 'windows-terminal') {
    if (windows.wtBin === null) throw new Error('не найден wt.exe');
    // wt splits its command line into commands at every «;», quoted or not
    const withSemicolon = [folder, ...powershell].find(arg => arg.includes(';'));
    if (withSemicolon !== undefined) throw new Error(`Windows Terminal не принимает «;» в пути: ${withSemicolon}; выбери окно PowerShell`);
  }
  await removeStale(config.runsDir, RUN_SCRIPT_FILE, now.getTime());
  await writeTextAtomic(script, BOM + runScript(config, started, folder));
  if (terminal === 'windows-terminal' && windows.wtBin !== null) await start(windows.wtBin, ['-w', '0', 'new-tab', '-d', folder, ...powershell], DETACHED);
  else {
    // a detached console with ignored stdio gets NUL handles: `start` gives PowerShell a real one
    const command = cmdStart(windows.cmdBin, folder, windows.powershellBin, powershell.slice(1));
    await start(command.file, command.args, { ...command.options, windowsHide: true, stdio: 'ignore' });
  }
}

const NOT_ALLOWED = '(-1743)';

/** what the program said, not the whole command line execFile puts into the message */
function launchFailure(error: unknown): string {
  const stderr = error instanceof Error && 'stderr' in error && typeof error.stderr === 'string' ? error.stderr.trim() : '';
  if (stderr.includes(NOT_ALLOWED)) return 'нет разрешения управлять им: Системные настройки → Конфиденциальность и безопасность → Автоматизация';
  if (stderr !== '') return stderr;
  return errorMessage(error).trim();
}

/** records the run, then opens the chosen terminal with its session; on failure nothing of it stays */
export async function launchAgent(store: Store, config: AgentConfig, request: AgentRequest, now: Date = new Date()): Promise<AgentRun> {
  const agent = request.agent ?? config.defaultAgent;
  if (config.bins[agent] === undefined) throw new ValidationError(`Агент не установлен: ${agent}`);
  const saved = config.models?.[agent] ?? {};
  const model = request.model ?? saved.model ?? '';
  const effort = request.effort ?? saved.effort ?? '';
  const problem = agentModelProblem(agent, { ...(model === '' ? {} : { model }), ...(effort === '' ? {} : { effort }) });
  if (problem !== null) throw new ValidationError(problem);
  const { run: started, prompt } = await store.startRun({ ...request, agent, model, effort }, now);
  const terminal = config.terminal;
  const discard = () =>
    Promise.all([
      rm(promptFile(config, started.id), { force: true }),
      rm(tabFile(config, started.id), { force: true }),
      rm(runScriptFile(config, started.id), { force: true }),
      store.discardRun(started.id),
    ]).catch(() => undefined);
  let folder = config.codeRoot;
  try {
    if (!DIRECTIONLESS_TEMPLATES.includes(started.template)) {
      folder = await (config.prepareWorktree ?? prepareWorktree)(config.codeRoot, started.branch, baseBranch(store.profile), started.id, config.platform);
    }
  } catch (error) {
    await discard();
    throw new HttpError(STATUS_INTERNAL_ERROR, `Не удалось подготовить worktree (${launchFailure(error)})`);
  }
  try {
    await writeTextAtomic(promptFile(config, started.id), prompt);
    if (terminal === 'warp') await openWarp(config, started, folder, now);
    else if (terminal === 'windows-terminal' || terminal === 'powershell') await openWindows(config, terminal, started, folder, now);
    else await run(config.osascriptBin, [...terminalScript(terminal).flatMap(line => ['-e', line]), terminalCommand(config, started, folder)]);
  } catch (error) {
    await discard();
    // the reason must reach the window, not the generic «internal error»
    throw new HttpError(STATUS_INTERNAL_ERROR, `Не удалось открыть: ${TERMINAL_OPEN_LABELS[terminal]} (${launchFailure(error)})`);
  }
  return started;
}

/** where the branch already is; `none`: its worktree creates it from origin/base */
export async function branchPlace(codeRoot: string, name: string): Promise<BranchPlace> {
  if (!isBranchName(name)) throw new ValidationError(`Некорректное имя ветки: ${name}`);
  if (await hasRef(codeRoot, `refs/heads/${name}`)) return 'local';
  if (await hasRef(codeRoot, `refs/remotes/origin/${name}`)) return 'remote';
  return 'none';
}
