import { execFile, spawn } from 'node:child_process';
import { userInfo } from 'node:os';
import { promisify } from 'node:util';
import { errorMessage, isErrorCode } from './fs-utils.ts';
import type { Platform } from './platform.ts';
import { secretRefused } from './platform.ts';

const run = promisify(execFile);

export const SECURITY_BIN = '/usr/bin/security';
export const NO_SECRETS_BIN = 'Не найдена программа секретов Worklog (WORKLOG_SECRETS_BIN)';
const HELPER_TIMEOUT_MS = 30_000;

/** no secrets program on Windows: WORKLOG_SECRETS_BIN is unset or names nothing */
export class SecretsUnavailable extends Error {
  constructor() {
    super(NO_SECRETS_BIN);
  }
}

/** the keychain on the Mac, the Windows Credential Manager through worklog-secrets.exe; the secret never goes into arguments */
export interface SecretStore {
  /** null when there is no such entry */
  read(service: string): Promise<string | null>;
  write(service: string, secret: string): Promise<void>;
}

export type SecretWrite = SecretStore['write'];

export interface SecretStoreOptions {
  securityBin: string;
  /** the Windows helper; empty when it is not known */
  secretsBin: string;
  /** how long the Windows helper may take */
  timeoutMs?: number;
}

export function secretStore(platform: Platform, opts: SecretStoreOptions): SecretStore {
  return platform === 'win' ? helperStore(opts.secretsBin, opts.timeoutMs ?? HELPER_TIMEOUT_MS) : keychainStore(opts.securityBin);
}

function quoted(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

/** one line for `security -i`: values in double quotes, `\` and `"` escaped */
export function securityAddCommand(service: string, account: string, secret: string): string {
  return `add-generic-password -U -s ${quoted(service)} -a ${quoted(account)} -w ${quoted(secret)}\n`;
}

function keychainStore(securityBin: string): SecretStore {
  return {
    read: async service => {
      try {
        const { stdout } = await run(securityBin, ['find-generic-password', '-s', service, '-w'], { windowsHide: true });
        return stdout.replace(/\n$/, '');
      } catch {
        return null;
      }
    },
    write: (service, secret) =>
      new Promise((resolve, reject) => {
        const failed = (): void => reject(new Error(secretRefused('mac', service)));
        const child = spawn(securityBin, ['-i'], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
        let stderr = '';
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        child.on('error', failed);
        child.on('close', code => (code === 0 && stderr.trim() === '' ? resolve() : failed()));
        child.stdin.on('error', () => undefined);
        // security -i stops at the end of its input; `quit` is no command of it and fails the run
        child.stdin.end(securityAddCommand(service, userInfo().username, secret));
      }),
  };
}

interface HelperRun {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

/**
 * The contract of worklog-secrets.exe: `get <service>` prints the secret to stdout as UTF-8 without a trailing newline,
 * exit 1 when there is no entry; `set <service>` takes the secret on stdin, exit 0 when saved; any other exit is a failure
 * explained on stderr. The entry name is the only argument; the helper never prints the value to stderr.
 */
function runHelper(bin: string, command: 'get' | 'set', service: string, input: string | null, timeoutMs: number): Promise<HelperRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [command, service], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Программа секретов Worklog не ответила за ${timeoutMs / 1000} с (${service})`));
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', error => {
      clearTimeout(timer);
      reject(isErrorCode(error, 'ENOENT') ? new SecretsUnavailable() : error);
    });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString('utf8') });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(input === null ? undefined : Buffer.from(input, 'utf8'));
  });
}

function helperFailed(service: string, result: HelperRun, secret: string | null): Error {
  // a helper that breaks its contract still must not put the value into a log; masked before the trim, which would cut a secret's edge spaces
  const said = (secret === null || secret === '' ? result.stderr : result.stderr.replaceAll(secret, '…')).trim();
  return new Error(`Программа секретов Worklog не справилась (${service}): ${said || `код ${result.code}`}`);
}

function helperStore(secretsBin: string, timeoutMs: number): SecretStore {
  return {
    read: async service => {
      if (secretsBin === '') throw new SecretsUnavailable();
      const result = await runHelper(secretsBin, 'get', service, null, timeoutMs);
      if (result.code === 0) return result.stdout.toString('utf8');
      if (result.code === 1) return null;
      throw helperFailed(service, result, null);
    },
    write: async (service, secret) => {
      if (secretsBin === '') throw new SecretsUnavailable();
      const result = await runHelper(secretsBin, 'set', service, secret, timeoutMs);
      if (result.code !== 0) throw helperFailed(service, result, secret);
    },
  };
}

/** what the window shows when a write fails: a missing helper as it is, anything else as the store's refusal; the helper's own words go only to the log */
export function secretWriteError(platform: Platform, service: string, error: unknown, log: (line: string) => void = line => console.error(line)): Error {
  if (error instanceof SecretsUnavailable) return error;
  const refused = secretRefused(platform, service);
  if (platform === 'win') log(`${refused}: ${errorMessage(error)}`);
  return new Error(refused);
}
