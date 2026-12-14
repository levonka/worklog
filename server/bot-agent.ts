import type { ChildProcess } from 'node:child_process';
import type { Platform } from './platform.ts';
import { CmdArgumentError, killCommand, spawnCommand } from './win-command.ts';

export const BOT_AGENT_TIMEOUT_MS = 300_000;
export const BOT_ROUTE_TIMEOUT_MS = 60_000;
/** what in an error means the agent cannot work now: limits, sign-in */
const UNAVAILABLE = /limit|login|auth|401/i;
/** what Claude Code says when the session to resume is not there */
const LOST_SESSION = /No conversation found/i;

function effortArgs(effort: string | null): string[] {
  return effort === null ? [] : ['--effort', effort];
}

/** Claude Code for one answer: read and search only, no settings, MCP servers or skills; one session per thread, its id new or resumed; the prompt goes on stdin */
export function botAgentArgs(input: { model: string; effort: string | null; diffDir: string | null; session: { id: string; resume: boolean } }): string[] {
  return [
    '-p',
    '--model',
    input.model,
    ...effortArgs(input.effort),
    '--output-format',
    'json',
    '--tools',
    'Read,Grep,Glob',
    '--permission-mode',
    'dontAsk',
    '--setting-sources',
    '',
    '--restricted',
    '--strict-mcp-config',
    '--disable-slash-commands',
    input.session.resume ? '--resume' : '--session-id',
    input.session.id,
    ...(input.diffDir === null ? [] : ['--add-dir', input.diffDir]),
  ];
}

/** lost — the thread's session is gone: start a new one */
/** Claude Code for the first look at a question: no tools at all, no settings, nothing saved */
export function botRouteArgs(input: { model: string; effort: string | null }): string[] {
  return ['-p', '--model', input.model, ...effortArgs(input.effort), '--output-format', 'json', '--tools', '', '--permission-mode', 'dontAsk', '--setting-sources', '', '--restricted', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence'];
}

/** reason — why the agent was not started (an argument cmd.exe could misread), for the server log */
export type BotAgentResult = { ok: true; text: string } | { ok: false; failure: 'timeout' | 'failed' | 'unavailable'; lost?: true; reason?: string };

export type BotSpawn = (bin: string, args: readonly string[], opts: { cwd: string; input: string; timeoutMs: number; signal: AbortSignal }) => Promise<{ code: number | null; timedOut: boolean; stdout: string; stderr: string; refused?: string }>;

/** the agent's .cmd goes through cmd.exe on Windows, so only flags in the arguments: the prompt stays on stdin */
const processSpawn = (platform: Platform): BotSpawn => (bin, args, opts) =>
  new Promise(resolve => {
    let child: ChildProcess;
    try {
      child = spawnCommand(platform, bin, args, { cwd: opts.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      if (!(error instanceof CmdArgumentError)) throw error;
      resolve({ code: null, timedOut: false, stdout: '', stderr: '', refused: error.message });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const kill = (): void => {
      killCommand(platform, child);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, opts.timeoutMs);
    opts.signal.addEventListener('abort', kill, { once: true });
    child.stdout?.on('data', chunk => (stdout += String(chunk)));
    child.stderr?.on('data', chunk => (stderr += String(chunk)));
    child.stdin?.on('error', () => {});
    child.stdin?.end(opts.input);
    const finish = (code: number | null): void => {
      clearTimeout(timer);
      opts.signal.removeEventListener('abort', kill);
      resolve({ code, timedOut, stdout, stderr });
    };
    child.on('error', error => {
      stderr += error.message;
      finish(null);
    });
    child.on('close', finish);
  });

function resultOf(stdout: string): { isError: boolean; text: string } | null {
  try {
    const parsed: unknown = JSON.parse(stdout.trim());
    if (typeof parsed !== 'object' || parsed === null || !('result' in parsed)) return null;
    const text = typeof parsed.result === 'string' ? parsed.result : '';
    return { isError: 'is_error' in parsed && parsed.is_error === true, text };
  } catch {
    return null;
  }
}

/** one run of the agent; what went wrong comes back as a kind, never as its text */
export async function runBotAgent(input: { platform: Platform; bin: string; args: string[]; prompt: string; cwd: string; signal: AbortSignal; timeoutMs?: number; spawn?: BotSpawn }): Promise<BotAgentResult> {
  if (input.signal.aborted) return { ok: false, failure: 'failed' };
  const done = await (input.spawn ?? processSpawn(input.platform))(input.bin, input.args, { cwd: input.cwd, input: input.prompt, timeoutMs: input.timeoutMs ?? BOT_AGENT_TIMEOUT_MS, signal: input.signal });
  if (done.refused !== undefined) return { ok: false, failure: 'failed', reason: done.refused };
  if (done.timedOut) return { ok: false, failure: 'timeout' };
  const result = resultOf(done.stdout);
  if (done.code === 0 && result !== null && !result.isError) return result.text.trim() === '' ? { ok: false, failure: 'failed' } : { ok: true, text: result.text.trim() };
  if (LOST_SESSION.test(`${done.stdout}\n${done.stderr}`)) return { ok: false, failure: 'failed', lost: true };
  return UNAVAILABLE.test(`${result?.text ?? ''}\n${done.stderr}`) ? { ok: false, failure: 'unavailable' } : { ok: false, failure: 'failed' };
}
