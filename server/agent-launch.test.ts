import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SpawnOptions } from 'node:child_process';
import type { AgentConfig } from './agent-launch.ts';
import type { AgentRun, Terminal } from '../shared/model.ts';
import { branchPlace, launchAgent, promptFile, runScript, runScriptFile, tabConfig, tabFile, terminalCommand } from './agent-launch.ts';
import { Store } from './store.ts';
import { TEST_PROFILE } from '../shared/test-profile.ts';
import { WIN_SKIP } from './win-skip.ts';

async function tempDir(t: TestContext, prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** an `open` that records its arguments, or fails */
async function fakeOpen(dir: string, fails = false): Promise<{ bin: string; calls: string }> {
  const bin = path.join(dir, 'open');
  const calls = path.join(dir, 'calls.txt');
  await writeFile(bin, fails ? '#!/bin/sh\necho "нет Warp" >&2\nexit 1\n' : `#!/bin/sh\nprintf '%s\\n' "$@" >> '${calls}'\n`);
  await chmod(bin, 0o755);
  return { bin, calls };
}

/** an `osascript` that records its arguments one per line, or fails */
async function fakeOsascript(dir: string, fails = false, stderr = 'нет доступа'): Promise<{ bin: string; calls: string }> {
  const bin = path.join(dir, 'osascript');
  const calls = path.join(dir, 'osascript.txt');
  await writeFile(bin, fails ? `#!/bin/sh\necho '${stderr}' >&2\nexit 1\n` : `#!/bin/sh\nprintf '%s\\n' "$@" >> '${calls}'\n`);
  await chmod(bin, 0o755);
  return { bin, calls };
}

const WORKTREE = '/Users/me/Projects/app-APP-6120';

/** the worklog CLI the tab calls after the agent: records its arguments one call per line */
async function fakeCli(dir: string): Promise<{ bin: string; calls: string }> {
  const bin = path.join(dir, 'worklog');
  const calls = path.join(dir, 'cli.txt');
  await writeFile(bin, `#!/bin/sh\necho "$*" >> '${calls}'\n`);
  await chmod(bin, 0o755);
  return { bin, calls };
}

function exitTail(config: AgentConfig, id: string): string {
  return ` && ${config.cliCommand} agent exit ${id} 0 || ${config.cliCommand} agent exit ${id} 1`;
}

async function setup(t: TestContext, opts: { fails?: boolean; terminal?: Terminal; stderr?: string; worktreeFails?: boolean } = {}) {
  const worktrees: string[][] = [];
  const dataDir = await tempDir(t, 'worklog-agent-data-');
  const tools = await tempDir(t, 'worklog-agent-tools-');
  const open = await fakeOpen(tools, opts.fails);
  const osascript = await fakeOsascript(tools, opts.fails, opts.stderr);
  const cli = await fakeCli(tools);
  const config: AgentConfig = {
    runsDir: path.join(dataDir, 'runs'),
    codeRoot: '/Users/me/Projects/app',
    bins: { claude: '/usr/local/bin/claude' },
    defaultAgent: 'claude',
    platform: 'mac',
    terminal: opts.terminal ?? 'warp',
    warpTabDir: path.join(tools, 'tab_configs'),
    openBin: open.bin,
    osascriptBin: osascript.bin,
    cliCommand: cli.bin,
    prepareWorktree: async (codeRoot, branch, base, runId) => {
      worktrees.push([codeRoot, branch, base, runId]);
      if (opts.worktreeFails) throw new Error('fatal: занято');
      return WORKTREE;
    },
  };
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  const direction = await store.createDirection({ title: 'Фильтры "App"', ticketKeys: ['APP-6120'] });
  return { store, config, direction, worktrees, calls: open.calls, osascriptCalls: osascript.calls, cliCalls: cli.calls };
}

test('launchAgent records the run, prepares its worktree, writes the prompt and the tab config, and opens it in Warp', { skip: WIN_SKIP && 'подделка терминала или агента — sh-скрипт (или zsh -c), на Windows её не запустить' }, async t => {
  const { store, config, direction, worktrees, calls } = await setup(t);
  const run = await launchAgent(store, config, { template: 'execute', directionId: direction.id, include: ['tickets'], extra: '', branch: 'feature/APP-6120' });

  assert.equal(run.directionId, direction.id);
  assert.equal(run.branch, 'feature/APP-6120');
  assert.equal(run.title, 'Фильтры "App" · выполнить задачу');
  assert.deepEqual((await store.read()).runs, [run]);
  assert.match(await readFile(promptFile(config, run.id), 'utf8'), /APP-6120 \(App\)/);
  assert.deepEqual(worktrees, [[config.codeRoot, 'feature/APP-6120', 'dev', run.id]]);
  assert.equal(await readFile(tabFile(config, run.id), 'utf8'), tabConfig(config, run, WORKTREE));
  assert.match(tabConfig(config, run, WORKTREE), /directory = "\/Users\/me\/Projects\/app-APP-6120"/);
  assert.equal(await readFile(calls, 'utf8'), `warp://tab_config/worklog-run-${run.id}\n`);
});

test('tabs and integration runs stay in the code root without a worktree', { skip: WIN_SKIP && 'подделка терминала или агента — sh-скрипт (или zsh -c), на Windows её не запустить' }, async t => {
  const { store, config, worktrees } = await setup(t);
  const run = await launchAgent(store, config, { template: 'tabs', include: [], extra: '', branch: 'dev' });
  assert.deepEqual(worktrees, []);
  assert.equal(await readFile(tabFile(config, run.id), 'utf8'), tabConfig(config, run, config.codeRoot));
});

test('a failed worktree leaves no run and says why', async t => {
  const { store, config, direction, calls } = await setup(t, { worktreeFails: true });
  await assert.rejects(launchAgent(store, config, { template: 'execute', directionId: direction.id, include: [], extra: '', branch: 'dev' }), {
    message: 'Не удалось подготовить worktree (fatal: занято)',
  });
  assert.deepEqual((await store.read()).runs, []);
  assert.deepEqual(await readdir(config.runsDir).catch(() => []), []);
  assert.equal(await readFile(calls, 'utf8').catch(() => ''), '');
});

test('tabConfig runs claude in the code root with the prompt file, after removing itself', async t => {
  const { config } = await setup(t);
  const text = tabConfig({ ...config, bins: { claude: "/opt/it's/claude" } }, { id: 'abc', template: 'execute', branch: 'dev', title: 'Сео "x"', startedAt: '' }, config.codeRoot);
  assert.match(text, /^name = "✦ Сео \\"x\\""\ntitle = "✦ Сео \\"x\\""\n/);
  assert.match(text, /\[\[panes\]\]\nid = "main"\ntype = "terminal"\ndirectory = "\/Users\/me\/Projects\/app"\n/);
  const command = JSON.parse(/^commands = \[(.*)\]$/m.exec(text)?.[1] ?? '""');
  assert.equal(
    command,
    `rm -f '${path.join(config.warpTabDir, 'worklog-run-abc.toml')}'; WORKLOG_RUN_ID=abc '/opt/it'\\''s/claude' "$(cat '${path.join(config.runsDir, 'abc.md')}')"${exitTail(config, 'abc')}`,
  );
});

test('the tab command hands the prompt over unchanged and reports the agent\'s exit', { skip: WIN_SKIP && 'подделка терминала или агента — sh-скрипт (или zsh -c), на Windows её не запустить' }, async t => {
  const { config, cliCalls } = await setup(t);
  const dir = path.dirname(config.openBin);
  const fakeClaude = path.join(dir, 'claude');
  const received = path.join(dir, 'received.txt');
  await writeFile(fakeClaude, `#!/bin/sh\nprintf '%s|%s' "$WORKLOG_RUN_ID" "$1" > '${received}'\n`);
  await chmod(fakeClaude, 0o755);
  const local = { ...config, bins: { claude: fakeClaude } };
  const prompt = 'строка "в кавычках" $HOME `date` \'одинарные\'\nвторая';
  await mkdir(local.runsDir, { recursive: true });
  await writeFile(promptFile(local, 'r1'), prompt);
  const text = tabConfig(local, { id: 'r1', template: 'execute', branch: 'dev', title: 'x', startedAt: '' }, config.codeRoot);
  const command = JSON.parse(/^commands = \[(.*)\]$/m.exec(text)?.[1] ?? '""');
  execFileSync('/bin/zsh', ['-c', command]);
  assert.equal(await readFile(received, 'utf8'), `r1|${prompt}`);
  assert.equal(await readFile(cliCalls, 'utf8'), 'agent exit r1 0\n');
});

test('an agent that fails reports exit 1 after itself', { skip: WIN_SKIP && 'подделка терминала или агента — sh-скрипт (или zsh -c), на Windows её не запустить' }, async t => {
  const { config, cliCalls } = await setup(t);
  const dir = path.dirname(config.openBin);
  const failing = path.join(dir, 'claude');
  await writeFile(failing, '#!/bin/sh\nexit 3\n');
  await chmod(failing, 0o755);
  const local = { ...config, bins: { claude: failing } };
  await mkdir(local.runsDir, { recursive: true });
  await writeFile(promptFile(local, 'r2'), 'x');
  const command = JSON.parse(/^commands = \[(.*)\]$/m.exec(tabConfig(local, { id: 'r2', template: 'execute', branch: 'dev', title: 'x', startedAt: '' }, config.codeRoot))?.[1] ?? '""');
  execFileSync('/bin/zsh', ['-c', command]);
  assert.equal(await readFile(cliCalls, 'utf8'), 'agent exit r2 1\n');
});

for (const terminal of ['terminal', 'iterm'] as const) {
  test(`${terminal} gets the command as an argument, not inside the script`, { skip: WIN_SKIP && 'подделка терминала или агента — sh-скрипт (или zsh -c), на Windows её не запустить' }, async t => {
    const { store, config, direction, osascriptCalls } = await setup(t, { terminal });
    const run = await launchAgent(store, config, { template: 'question', directionId: direction.id, include: [], extra: 'Вопрос', branch: 'dev' });

    const args = (await readFile(osascriptCalls, 'utf8')).trimEnd().split('\n');
    assert.equal(args.at(-1), terminalCommand(config, run, WORKTREE));
    const script = args.slice(0, -1);
    assert.ok(script.length > 0 && script.every((arg, i) => (i % 2 === 0 ? arg === '-e' : !arg.includes(config.runsDir))), script.join('\n'));
    assert.match(script.join('\n'), terminal === 'iterm' ? /application "iTerm"/ : /application "Terminal"/);
    assert.equal(await readFile(promptFile(config, run.id), 'utf8').then(text => text.length > 0), true);
  });
}

test('terminal command keeps a code root with a quote and a space as one word', async t => {
  const { config } = await setup(t, { terminal: 'terminal' });
  assert.equal(
    terminalCommand(config, { id: 'r1', template: 'execute', branch: 'dev', title: 'x', startedAt: '' }, "/tmp/it's dir"),
    `cd '/tmp/it'\\''s dir' && WORKLOG_RUN_ID=r1 '/usr/local/bin/claude' "$(cat '${path.join(config.runsDir, 'r1.md')}')"${exitTail(config, 'r1')}`,
  );
});

test('a failed osascript leaves no run and says which terminal', { skip: WIN_SKIP && 'подделка терминала или агента — sh-скрипт (или zsh -c), на Windows её не запустить' }, async t => {
  const { store, config, direction } = await setup(t, { fails: true, terminal: 'terminal' });
  await assert.rejects(
    launchAgent(store, config, { template: 'execute', directionId: direction.id, include: [], extra: '', branch: 'dev' }),
    /Не удалось открыть: новое окно Терминала \(.*нет доступа.*\)/s,
  );
  assert.deepEqual((await store.read()).runs, []);
  assert.deepEqual(await readdir(config.runsDir).catch(() => []), []);
});

test('a failed osascript shows its own words, not the command', { skip: WIN_SKIP && 'подделка терминала или агента — sh-скрипт (или zsh -c), на Windows её не запустить' }, async t => {
  const { store, config, direction } = await setup(t, { fails: true, terminal: 'terminal', stderr: '0:42: execution error: что-то сломалось (-1)' });
  await assert.rejects(launchAgent(store, config, { template: 'execute', directionId: direction.id, include: [], extra: '', branch: 'dev' }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'Не удалось открыть: новое окно Терминала (0:42: execution error: что-то сломалось (-1))');
    return true;
  });
});

test('a refused Automation permission says where to allow it', { skip: WIN_SKIP && 'подделка терминала или агента — sh-скрипт (или zsh -c), на Windows её не запустить' }, async t => {
  const { store, config, direction } = await setup(t, { fails: true, terminal: 'terminal', stderr: '0:57: execution error: Not authorized to send Apple events to Terminal. (-1743)' });
  await assert.rejects(
    launchAgent(store, config, { template: 'execute', directionId: direction.id, include: [], extra: '', branch: 'dev' }),
    { message: 'Не удалось открыть: новое окно Терминала (нет разрешения управлять им: Системные настройки → Конфиденциальность и безопасность → Автоматизация)' },
  );
});

test('a failed open leaves no run, prompt or tab config', { skip: WIN_SKIP && 'подделка терминала или агента — sh-скрипт (или zsh -c), на Windows её не запустить' }, async t => {
  const { store, config, direction } = await setup(t, { fails: true });
  await assert.rejects(
    launchAgent(store, config, { template: 'execute', directionId: direction.id, include: [], extra: '', branch: 'dev' }),
    /Не удалось открыть: новая вкладка Warp \(.*нет Warp.*\)/s,
  );
  assert.deepEqual((await store.read()).runs, []);
  assert.deepEqual(await readdir(config.runsDir).catch(() => []), []);
  assert.deepEqual(await readdir(config.warpTabDir).catch(() => []), []);
});

test('a launch removes tab configs Warp never opened, and only those of Worklog', { skip: WIN_SKIP && 'подделка терминала или агента — sh-скрипт (или zsh -c), на Windows её не запустить' }, async t => {
  const { store, config, direction } = await setup(t);
  await mkdir(config.warpTabDir, { recursive: true });
  const old = path.join(config.warpTabDir, 'worklog-run-old1.toml');
  const fresh = path.join(config.warpTabDir, 'worklog-run-new1.toml');
  const own = path.join(config.warpTabDir, 'startup_config.toml');
  for (const file of [old, fresh, own]) await writeFile(file, '');
  const hourAgo = new Date(Date.now() - 3_600_000);
  await utimes(old, hourAgo, hourAgo);
  await utimes(own, hourAgo, hourAgo);

  const run = await launchAgent(store, config, { template: 'execute', directionId: direction.id, include: [], extra: '', branch: 'dev' });
  assert.deepEqual((await readdir(config.warpTabDir)).sort(), ['startup_config.toml', `worklog-run-${run.id}.toml`, 'worklog-run-new1.toml'].sort());
});

test('startRun refuses a bad branch, an empty question and a missing target; finishRun marks once', async t => {
  const { store, direction } = await setup(t);
  const base = { template: 'execute' as const, directionId: direction.id, include: [], extra: '', branch: 'dev' };
  await assert.rejects(store.startRun({ ...base, branch: 'a b' }), /Некорректное имя ветки/);
  await assert.rejects(store.startRun({ ...base, template: 'question', extra: '  ' }), /Для «Вопрос» нужен дополнительный контекст/);
  await assert.rejects(store.startRun({ ...base, directionId: undefined }), /о направлении или деле/);
  await assert.rejects(store.startRun({ ...base, directionId: 'nope' }), /Направление не найдено/);
  await assert.rejects(store.startRun({ ...base, todoId: 'nope' }), /Дело не найдено/);

  const todo = await store.addTodo({ text: 'Обёртки', directionId: direction.id });
  const { run } = await store.startRun({ ...base, directionId: undefined, todoId: todo.id, branch: ' dev ' });
  assert.deepEqual([run.todoId, run.directionId, run.branch], [todo.id, direction.id, 'dev']);

  const finished = await store.finishRun(run.id, new Date('2026-11-05T12:00:00Z'));
  assert.equal(finished.finishedAt, '2026-11-05T12:00:00.000Z');
  assert.equal((await store.finishRun(run.id)).finishedAt, '2026-11-05T12:00:00.000Z');
  await assert.rejects(store.finishRun('nope'), /Запуск агента не найден/);

  const other = (await store.startRun(base)).run;
  const failed = await store.finishRun(other.id, new Date('2026-11-05T12:00:00Z'), 'нет пароля');
  assert.equal(failed.failure, 'нет пароля');
  const again = await store.finishRun(other.id, new Date('2026-11-06T12:00:00Z'), 'другое');
  assert.deepEqual([again.finishedAt, again.failure], ['2026-11-05T12:00:00.000Z', 'нет пароля']);
});

test('branchPlace finds a local branch, a branch only in origin, or none', async t => {
  const repo = await tempDir(t, 'worklog-agent-git-');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'dev');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x');
  git('branch', 'feature/APP-1');
  git('update-ref', 'refs/remotes/origin/feature/APP-2', 'HEAD');

  assert.equal(await branchPlace(repo, 'feature/APP-1'), 'local');
  assert.equal(await branchPlace(repo, 'feature/APP-2'), 'remote');
  assert.equal(await branchPlace(repo, 'feature/APP-3'), 'none');
  await assert.rejects(branchPlace(repo, '$(rm)'), /Некорректное имя ветки/);
});

test('terminal command starts codex in the given folder with the prompt', async t => {
  const { config } = await setup(t, { terminal: 'terminal' });
  const both = { ...config, bins: { claude: '/usr/local/bin/claude', codex: '/opt/bin/codex' } };
  assert.equal(
    terminalCommand(both, { id: 'r1', agent: 'codex', template: 'execute', branch: 'dev', title: 'x', startedAt: '' }, WORKTREE),
    `cd '${WORKTREE}' && WORKLOG_RUN_ID=r1 '/opt/bin/codex' -C '${WORKTREE}' "$(cat '${path.join(config.runsDir, 'r1.md')}')"${exitTail(config, 'r1')}`,
  );
});

test('Warp tab config runs codex', async t => {
  const { config } = await setup(t);
  const text = tabConfig({ ...config, bins: { codex: '/opt/bin/codex' } }, { id: 'abc', agent: 'codex', template: 'execute', branch: 'dev', title: 'x', startedAt: '' }, WORKTREE);
  const command = JSON.parse(/^commands = \[(.*)\]$/m.exec(text)?.[1] ?? '""');
  assert.match(command, /WORKLOG_RUN_ID=abc '\/opt\/bin\/codex' -C '/);
});

test('launchAgent records the agent and refuses one that is not installed', { skip: WIN_SKIP && 'подделка терминала или агента — sh-скрипт (или zsh -c), на Windows её не запустить' }, async t => {
  const { store, config, direction } = await setup(t, { terminal: 'terminal' });
  const both = { ...config, bins: { claude: '/usr/local/bin/claude', codex: '/opt/bin/codex' }, defaultAgent: 'codex' as const };
  const run = await launchAgent(store, both, { template: 'question', directionId: direction.id, include: [], extra: 'Вопрос', branch: 'dev' });
  assert.equal(run.agent, 'codex');
  await assert.rejects(launchAgent(store, config, { agent: 'codex', template: 'question', directionId: direction.id, include: [], extra: 'Вопрос', branch: 'dev' }), /Агент не установлен: codex/);
});

const WIN_HOME = "C:\\Users\\Тест Тестов";
const WIN_FOLDER = `${WIN_HOME}\\Projects\\it's app-APP-6120`;
const WT_BIN = `${WIN_HOME}\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe`;
const POWERSHELL_BIN = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const CMD_BIN = 'C:\\Windows\\System32\\cmd.exe';
const BOM = '\uFEFF';

/** Windows: the terminal is started by a recorder instead of a real process */
async function winSetup(t: TestContext, opts: { terminal: Terminal; wtBin?: string | null; spawnFails?: boolean; codeRoot?: string }) {
  const base = await setup(t);
  const spawns: { bin: string; args: string[]; options: SpawnOptions }[] = [];
  const config: AgentConfig = {
    ...base.config,
    platform: 'win',
    terminal: opts.terminal,
    codeRoot: opts.codeRoot ?? `${WIN_HOME}\\Projects\\app`,
    bins: { claude: `${WIN_HOME}\\AppData\\Roaming\\npm\\claude.cmd`, codex: `${WIN_HOME}\\AppData\\Roaming\\npm\\codex.cmd` },
    cliCommand: 'worklog',
    windows: { wtBin: opts.wtBin === undefined ? WT_BIN : opts.wtBin, powershellBin: POWERSHELL_BIN, cmdBin: CMD_BIN },
    spawnTerminal: async (bin, args, options) => {
      spawns.push({ bin, args: [...args], options });
      if (opts.spawnFails) throw new Error('spawn UNKNOWN');
    },
    prepareWorktree: async () => opts.codeRoot ?? WIN_FOLDER,
  };
  return { ...base, config, spawns };
}

const winRun = (id: string, agent?: AgentRun['agent']): AgentRun => ({ id, ...(agent === undefined ? {} : { agent }), template: 'execute', branch: 'dev', title: 'x', startedAt: '' });

test('Windows Terminal: новая вкладка в папке, PowerShell со скриптом запуска, без промпта в аргументах', async t => {
  const { store, config, direction, spawns } = await winSetup(t, { terminal: 'windows-terminal' });
  const run = await launchAgent(store, config, { template: 'execute', directionId: direction.id, include: [], extra: 'секрет "в кавычках" 100% & <ещё>', branch: 'dev' });

  const script = runScriptFile(config, run.id);
  assert.equal(path.dirname(script), path.dirname(promptFile(config, run.id)));
  assert.deepEqual(spawns, [
    {
      bin: WT_BIN,
      args: ['-w', '0', 'new-tab', '-d', WIN_FOLDER, POWERSHELL_BIN, '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', script],
      options: { detached: true, windowsHide: false, stdio: 'ignore' },
    },
  ]);
  const prompt = await readFile(promptFile(config, run.id), 'utf8');
  assert.match(prompt, /100% & <ещё>/);
  assert.ok(spawns[0].args.every(arg => !arg.includes('100%')));
  const bytes = await readFile(script);
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const text = bytes.toString('utf8');
  assert.equal(text, BOM + runScript(config, run, WIN_FOLDER));
  assert.ok(!text.includes('100%'));
  assert.ok(!text.includes(prompt.trim().slice(0, 40)));
  assert.doesNotMatch(text, /Get-Content/);
});

test('окно PowerShell: start через cmd открывает видимую консоль в папке, каждая часть в кавычках', async t => {
  const { store, config, direction, spawns } = await winSetup(t, { terminal: 'powershell' });
  const run = await launchAgent(store, config, { template: 'execute', directionId: direction.id, include: [], extra: '', branch: 'dev' });
  const script = runScriptFile(config, run.id);
  assert.deepEqual(spawns, [
    {
      bin: CMD_BIN,
      args: ['/d', '/s', '/c', `"start "" /D "${WIN_FOLDER}" "${POWERSHELL_BIN}" "-NoExit" "-ExecutionPolicy" "Bypass" "-File" "${script}""`],
      options: { windowsVerbatimArguments: true, shell: false, windowsHide: true, stdio: 'ignore' },
    },
  ]);
  assert.equal(await readFile(runScriptFile(config, run.id), 'utf8'), BOM + runScript(config, run, WIN_FOLDER));
});

test('скрипт запуска: пути в одинарных кавычках с удвоенной кавычкой, агенту — строка с путём к файлу промпта, код выхода агенту worklog', async t => {
  const { config } = await winSetup(t, { terminal: 'powershell' });
  const local: AgentConfig = { ...config, runsDir: `${WIN_HOME}\\Worklog’s data\\runs`, bins: { claude: `${WIN_HOME}\\it's\\claude.cmd` } };
  const prompt = promptFile(local, 'abc');
  const script = runScriptFile(local, 'abc');
  assert.ok(prompt.includes('Worklog’s data') && script.endsWith('abc.ps1'));
  const quoted = (text: string) => `'${text.replaceAll("'", "''").replaceAll('’', '’’')}'`;
  assert.equal(
    runScript(local, winRun('abc'), WIN_FOLDER),
    [
      "Set-Location -LiteralPath 'C:\\Users\\Тест Тестов\\Projects\\it''s app-APP-6120'",
      "$env:WORKLOG_RUN_ID = 'abc'",
      `$task = ${quoted(`Прочитай задание в файле ${prompt} и выполни его.`)}`,
      '$global:LASTEXITCODE = 1',
      "& 'C:\\Users\\Тест Тестов\\it''s\\claude.cmd' $task",
      "if ($LASTEXITCODE -eq 0) { & 'worklog' agent exit abc 0 } else { & 'worklog' agent exit abc 1 }",
      `Remove-Item -LiteralPath ${quoted(script)} -Force -ErrorAction SilentlyContinue`,
      '',
    ].join('\r\n'),
  );
  assert.ok(quoted(prompt).includes('Worklog’’s data'));
});

test('скрипт запуска: типографские апострофы в пути удвоены, сессия сначала встаёт в папку', async t => {
  const { config } = await winSetup(t, { terminal: 'powershell' });
  const folder = `${WIN_HOME}\\Projects\\D’Angelo ‘x’ ‚‛`;
  const text = runScript(config, winRun('r1'), folder);
  assert.equal(text.split('\r\n')[0], `Set-Location -LiteralPath '${WIN_HOME}\\Projects\\D’’Angelo ‘‘x’’ ‚‚‛‛'`);
  assert.match(runScript(config, winRun('r2', 'codex'), folder), /-C '.*D’’Angelo/);
});

test('скрипт запуска: без агента код выхода не остаётся успешным от профиля', async t => {
  const { config } = await winSetup(t, { terminal: 'powershell' });
  const lines = runScript(config, winRun('r1'), WIN_FOLDER).split('\r\n');
  const call = lines.findIndex(line => line.startsWith('& '));
  assert.equal(lines[call - 1], '$global:LASTEXITCODE = 1');
  assert.match(lines[call + 1], /^if \(\$LASTEXITCODE -eq 0\)/);
});

test('скрипт запуска: запуск закрывает полный путь к worklog.exe программы, в одинарных кавычках через &', async t => {
  const { config } = await winSetup(t, { terminal: 'powershell' });
  const cli = `${WIN_HOME}\\AppData\\Local\\Worklog\\bin\\worklog.exe`;
  const text = runScript({ ...config, cliCommand: cli }, winRun('r1'), WIN_FOLDER);
  assert.ok(text.includes(`{ & '${cli}' agent exit r1 0 } else { & '${cli}' agent exit r1 1 }`));
});

test('скрипт запуска: модель и effort запуска — флагами агенту', async t => {
  const { config } = await winSetup(t, { terminal: 'powershell' });
  assert.match(runScript(config, { ...winRun('r1'), model: 'opus', effort: 'high' }, WIN_FOLDER), /^& '[^']*claude\.cmd' '--model' 'opus' '--effort' 'high' \$task$/m);
  assert.match(runScript(config, { ...winRun('r2', 'codex'), effort: 'low' }, WIN_FOLDER), /codex\.cmd' -C '[^\n]*' '-c' 'model_reasoning_effort=low' \$task$/m);
});

test('скрипт запуска: codex получает папку через -C', async t => {
  const { config } = await winSetup(t, { terminal: 'powershell' });
  assert.match(runScript(config, winRun('r1', 'codex'), WIN_FOLDER), /^& 'C:\\Users\\Тест Тестов\\AppData\\Roaming\\npm\\codex\.cmd' -C 'C:\\Users\\Тест Тестов\\Projects\\it''s app-APP-6120' \$task$/m);
});

test('Windows: терминал не запустился — ни запуска, ни промпта, ни скрипта, и сказано, какой', async t => {
  const { store, config, direction } = await winSetup(t, { terminal: 'windows-terminal', spawnFails: true });
  await assert.rejects(launchAgent(store, config, { template: 'execute', directionId: direction.id, include: [], extra: '', branch: 'dev' }), {
    message: 'Не удалось открыть: новая вкладка Windows Terminal (spawn UNKNOWN)',
  });
  assert.deepEqual((await store.read()).runs, []);
  assert.deepEqual(await readdir(config.runsDir).catch(() => []), []);
});

test('Windows Terminal не найден — понятная ошибка без запуска', async t => {
  const { store, config, direction, spawns } = await winSetup(t, { terminal: 'windows-terminal', wtBin: null });
  await assert.rejects(launchAgent(store, config, { template: 'execute', directionId: direction.id, include: [], extra: '', branch: 'dev' }), {
    message: 'Не удалось открыть: новая вкладка Windows Terminal (не найден wt.exe)',
  });
  assert.deepEqual(spawns, []);
  assert.deepEqual(await readdir(config.runsDir).catch(() => []), []);
});

test('Windows Terminal: путь с «;» не уходит в wt, он делит по нему команды', async t => {
  const { store, config, spawns } = await winSetup(t, { terminal: 'windows-terminal', codeRoot: `${WIN_HOME}\\a;b` });
  await assert.rejects(launchAgent(store, config, { template: 'tabs', include: [], extra: '', branch: 'dev' }), /Не удалось открыть: новая вкладка Windows Terminal \(.*«;».*\)/);
  assert.deepEqual(spawns, []);
});

test('Windows: запуск убирает старые скрипты запуска, свежие и чужие файлы остаются', async t => {
  const { store, config, direction } = await winSetup(t, { terminal: 'powershell' });
  await mkdir(config.runsDir, { recursive: true });
  const old = path.join(config.runsDir, 'old1.ps1');
  const fresh = path.join(config.runsDir, 'new1.ps1');
  const prompt = path.join(config.runsDir, 'old1.md');
  for (const file of [old, fresh, prompt]) await writeFile(file, '');
  const hourAgo = new Date(Date.now() - 3_600_000);
  for (const file of [old, prompt]) await utimes(file, hourAgo, hourAgo);

  const run = await launchAgent(store, config, { template: 'execute', directionId: direction.id, include: [], extra: '', branch: 'dev' });
  const names = (await readdir(config.runsDir)).filter(name => !name.endsWith('.json')).sort();
  assert.deepEqual(names, [`${run.id}.md`, `${run.id}.ps1`, 'new1.ps1', 'old1.md'].sort());
});

for (const [what, change] of [
  ['папка', (config: AgentConfig) => ({ ...config, codeRoot: `${WIN_HOME}\\100%\\app` })],
  ['агент', (config: AgentConfig) => ({ ...config, bins: { claude: `${WIN_HOME}\\a&b\\claude.cmd` } })],
  ['файл промпта', (config: AgentConfig) => ({ ...config, runsDir: path.join(config.runsDir, 'a!b') })],
  ['PowerShell', (config: AgentConfig) => ({ ...config, windows: { wtBin: null, powershellBin: 'C:\\W^n\\powershell.exe', cmdBin: CMD_BIN } })],
  ['команда worklog', (config: AgentConfig) => ({ ...config, cliCommand: `${WIN_HOME}\\100%\\Worklog\\bin\\worklog.exe` })],
] as const) {
  test(`Windows: ${what} с символом, который не пройдёт через cmd, — отказ без запуска и без файлов`, async t => {
    const { store, config, spawns } = await winSetup(t, { terminal: 'powershell' });
    const local = change(config);
    await assert.rejects(launchAgent(store, { ...local, prepareWorktree: async () => local.codeRoot }, { template: 'tabs', include: [], extra: '', branch: 'dev' }), {
      message: /^Не удалось открыть: новое окно PowerShell \(Путь содержит символ, который не пройдёт через cmd: .+\)$/,
    });
    assert.deepEqual(spawns, []);
    assert.deepEqual((await store.read()).runs, []);
    assert.deepEqual((await readdir(local.runsDir).catch(() => [])).filter(name => !name.endsWith('.json')), []);
  });
}

test('модель и effort из «Настроек» уходят агенту флагами и записываются в запуск', { skip: WIN_SKIP && 'подделка терминала или агента — sh-скрипт (или zsh -c), на Windows её не запустить' }, async t => {
  const { store, config, direction } = await setup(t);
  const local = { ...config, models: { claude: { model: 'opus', effort: 'high' } } };
  const run = await launchAgent(store, local, { template: 'question', directionId: direction.id, include: [], extra: 'Вопрос', branch: 'dev' });

  assert.equal(run.model, 'opus');
  assert.equal(run.effort, 'high');
  const command = JSON.parse(/^commands = \[(.*)\]$/m.exec(await readFile(tabFile(config, run.id), 'utf8'))?.[1] ?? '""');
  assert.match(command, /WORKLOG_RUN_ID=\w+ '\/usr\/local\/bin\/claude' '--model' 'opus' '--effort' 'high' "\$\(cat /);
});

test('окно поручения меняет модель на один запуск; пустое значение — как в самом агенте', { skip: WIN_SKIP && 'подделка терминала или агента — sh-скрипт (или zsh -c), на Windows её не запустить' }, async t => {
  const { store, config, direction } = await setup(t);
  const local = { ...config, models: { claude: { model: 'opus', effort: 'high' } } };
  const run = await launchAgent(store, local, { template: 'question', directionId: direction.id, include: [], extra: 'Вопрос', branch: 'dev', model: 'sonnet', effort: '' });

  assert.equal(run.model, 'sonnet');
  assert.equal(run.effort, undefined);
  const command = JSON.parse(/^commands = \[(.*)\]$/m.exec(tabConfig(local, run, config.codeRoot))?.[1] ?? '""');
  assert.match(command, /claude' '--model' 'sonnet' "\$\(cat /);
});

test('неизвестная модель или effort не запускает агента и не оставляет запуска', async t => {
  const { store, config, direction } = await setup(t);
  await assert.rejects(
    launchAgent(store, config, { template: 'question', directionId: direction.id, include: [], extra: 'Вопрос', branch: 'dev', effort: 'minimal' }),
    (error: unknown) => error instanceof Error && /Effort Claude: low, medium, high, xhigh, max/.test(error.message),
  );
  assert.deepEqual((await store.read()).runs, []);
});
