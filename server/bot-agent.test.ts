import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BotSpawn } from './bot-agent.ts';
import { BOT_AGENT_TIMEOUT_MS, BOT_ROUTE_TIMEOUT_MS, botAgentArgs, botRouteArgs, runBotAgent } from './bot-agent.ts';

const pairAt = (args: readonly string[], flag: string): string | undefined => args[args.indexOf(flag) + 1];

test('botAgentArgs: только чтение и поиск, без настроек, MCP и скиллов; разница — через --add-dir', () => {
  const args = botAgentArgs({ model: 'haiku', effort: null, diffDir: '/d', session: { id: 's1', resume: false } });
  assert.equal(args[0], '-p');
  assert.equal(pairAt(args, '--model'), 'haiku');
  assert.equal(pairAt(args, '--output-format'), 'json');
  assert.equal(pairAt(args, '--tools'), 'Read,Grep,Glob');
  assert.equal(pairAt(args, '--permission-mode'), 'dontAsk');
  assert.equal(pairAt(args, '--setting-sources'), '');
  for (const flag of ['--restricted', '--strict-mcp-config', '--disable-slash-commands']) assert.ok(args.includes(flag), flag);
  assert.equal(pairAt(args, '--add-dir'), '/d');
  assert.equal(args.at(-2), '--add-dir');
  for (const flag of ['--allowedTools', '--allowed-tools', '--dangerously-skip-permissions', '--bare', '--no-session-persistence']) assert.ok(!args.includes(flag), flag);
  assert.ok(!botAgentArgs({ model: 'haiku', effort: null, diffDir: null, session: { id: 's1', resume: false } }).includes('--add-dir'));
});

test('botAgentArgs: новая сессия треда — --session-id, продолжение — --resume', () => {
  const fresh = botAgentArgs({ model: 'haiku', effort: null, diffDir: null, session: { id: 's1', resume: false } });
  assert.equal(pairAt(fresh, '--session-id'), 's1');
  assert.ok(!fresh.includes('--resume'));
  const resumed = botAgentArgs({ model: 'haiku', effort: null, diffDir: null, session: { id: 's1', resume: true } });
  assert.equal(pairAt(resumed, '--resume'), 's1');
  assert.ok(!resumed.includes('--session-id'));
});

test('runBotAgent: сессии нет — failed с пометкой lost', async () => {
  assert.deepEqual(await run(spawnOf({ code: 1, stdout: 'No conversation found with session ID: s1\n' })), { ok: false, failure: 'failed', lost: true });
});

function spawnOf(result: { code?: number | null; timedOut?: boolean; stdout?: string; stderr?: string }, seen: { bin: string; args: readonly string[]; cwd: string; input: string; timeoutMs: number }[] = []): BotSpawn {
  return async (bin, args, opts) => {
    seen.push({ bin, args, cwd: opts.cwd, input: opts.input, timeoutMs: opts.timeoutMs });
    return { code: result.code ?? 0, timedOut: result.timedOut ?? false, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  };
}

const run = (spawn: BotSpawn) => runBotAgent({ platform: 'mac', bin: '/bin/claude', args: ['-p'], prompt: 'P', cwd: '/copy', signal: new AbortController().signal, spawn });
const json = (value: unknown): string => JSON.stringify(value);

test('runBotAgent: ответ из result; промпт через stdin; таймаут 5 минут', async () => {
  const seen: { bin: string; args: readonly string[]; cwd: string; input: string; timeoutMs: number }[] = [];
  assert.deepEqual(await run(spawnOf({ stdout: json({ type: 'result', is_error: false, result: 'ответ' }) }, seen)), { ok: true, text: 'ответ' });
  assert.deepEqual(seen, [{ bin: '/bin/claude', args: ['-p'], cwd: '/copy', input: 'P', timeoutMs: BOT_AGENT_TIMEOUT_MS }]);
  assert.equal(BOT_AGENT_TIMEOUT_MS, 300_000);
});

test('runBotAgent: пустой ответ и непонятный вывод — failed; таймаут — timeout', async () => {
  assert.deepEqual(await run(spawnOf({ stdout: json({ type: 'result', is_error: false, result: '  ' }) })), { ok: false, failure: 'failed' });
  assert.deepEqual(await run(spawnOf({ stdout: 'не json' })), { ok: false, failure: 'failed' });
  assert.deepEqual(await run(spawnOf({ timedOut: true, code: null })), { ok: false, failure: 'timeout' });
});

test('runBotAgent: лимит, вход, авторизация — unavailable; другая ошибка — failed', async () => {
  assert.deepEqual(await run(spawnOf({ stdout: json({ type: 'result', is_error: true, result: 'Usage limit reached' }) })), { ok: false, failure: 'unavailable' });
  assert.deepEqual(await run(spawnOf({ code: 1, stderr: 'Invalid API key · Please run /login' })), { ok: false, failure: 'unavailable' });
  assert.deepEqual(await run(spawnOf({ code: 1, stderr: 'API Error: 401' })), { ok: false, failure: 'unavailable' });
  assert.deepEqual(await run(spawnOf({ code: 1, stderr: 'Authentication failed' })), { ok: false, failure: 'unavailable' });
  assert.deepEqual(await run(spawnOf({ code: 1, stderr: 'something broke' })), { ok: false, failure: 'failed' });
  assert.deepEqual(await run(spawnOf({ stdout: json({ type: 'result', is_error: true, result: 'tool crashed' }) })), { ok: false, failure: 'failed' });
});

test('runBotAgent: настоящий процесс — stdin, cwd, отмена убивает', async () => {
  const echo = await runBotAgent({ platform: 'mac', bin: process.execPath, args: ['-e', 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify({type:"result",is_error:false,result:s+" "+process.cwd()})))'], prompt: 'вопрос', cwd: '/tmp', signal: new AbortController().signal });
  assert.equal(echo.ok, true);
  assert.ok(echo.ok && echo.text.startsWith('вопрос '));
  const controller = new AbortController();
  const started = Date.now();
  const pending = runBotAgent({ platform: 'mac', bin: process.execPath, args: ['-e', 'setTimeout(()=>{}, 60000)'], prompt: '', cwd: '/tmp', signal: controller.signal });
  setTimeout(() => controller.abort(), 50);
  assert.deepEqual(await pending, { ok: false, failure: 'failed' });
  assert.ok(Date.now() - started < 10_000);
});

test('runBotAgent: промпт с кавычками, %, & и переводами строк доходит через stdin без искажений и не попадает в аргументы', async () => {
  const prompt = 'вопрос "в кавычках" 100% & calc | more <a> ^b !c!\r\nвторая строка';
  const echo = await runBotAgent({ platform: 'mac', bin: process.execPath, args: ['-e', 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify({type:"result",is_error:false,result:JSON.stringify({s,argv:process.argv.slice(1)})})))'], prompt, cwd: '/tmp', signal: new AbortController().signal });
  assert.ok(echo.ok);
  assert.deepEqual(JSON.parse(echo.text), { s: prompt, argv: [] });
});

test('runBotAgent: cmd отверг аргумент — обычный failed с причиной, без исключения и без запуска', async () => {
  const result = await runBotAgent({ platform: 'win', bin: 'C:\\Users\\Тест Тестов\\npm\\claude.cmd', args: ['--add-dir', 'C:\\Тест & calc'], prompt: 'P', cwd: '/tmp', signal: new AbortController().signal });
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.failure === 'failed');
  assert.match(!result.ok && result.reason !== undefined ? result.reason : '', /Недопустимый символ в аргументе для cmd/);
});

test('runBotAgent: бота уже выключили — процесс не запускается', async () => {
  const controller = new AbortController();
  controller.abort();
  let spawned = 0;
  const result = await runBotAgent({ platform: 'mac', bin: '/bin/claude', args: [], prompt: '', cwd: '/tmp', signal: controller.signal, spawn: async () => {
    spawned += 1;
    return { code: 0, timedOut: false, stdout: '{"result":"ответ"}', stderr: '' };
  } });
  assert.equal(spawned, 0);
  assert.deepEqual(result, { ok: false, failure: 'failed' });
});

test('botRouteArgs: без инструментов, настроек, MCP и сохранения сессии', () => {
  const args = botRouteArgs({ model: 'haiku', effort: null });
  assert.equal(args[0], '-p');
  assert.equal(pairAt(args, '--model'), 'haiku');
  assert.equal(pairAt(args, '--tools'), '');
  assert.equal(pairAt(args, '--setting-sources'), '');
  for (const flag of ['--restricted', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']) assert.ok(args.includes(flag), flag);
  for (const flag of ['--add-dir', '--resume', '--session-id']) assert.ok(!args.includes(flag), flag);
});

test('runBotAgent: свой таймаут для разбора', async () => {
  const seen: { bin: string; args: readonly string[]; cwd: string; input: string; timeoutMs: number }[] = [];
  await runBotAgent({ platform: 'mac', bin: '/bin/claude', args: ['-p'], prompt: 'P', cwd: '/tmp', signal: new AbortController().signal, timeoutMs: BOT_ROUTE_TIMEOUT_MS, spawn: spawnOf({ stdout: JSON.stringify({ result: '{}' }) }, seen) });
  assert.equal(seen[0]?.timeoutMs, 60_000);
});

test('botAgentArgs и botRouteArgs передают effort, когда он задан', () => {
  const session = { id: 's1', resume: false };
  assert.deepEqual(botAgentArgs({ model: 'haiku', effort: 'low', diffDir: null, session }).slice(0, 5), ['-p', '--model', 'haiku', '--effort', 'low']);
  assert.ok(!botAgentArgs({ model: 'haiku', effort: null, diffDir: null, session }).includes('--effort'));
  assert.deepEqual(botRouteArgs({ model: 'haiku', effort: 'medium' }).slice(0, 5), ['-p', '--model', 'haiku', '--effort', 'medium']);
});
