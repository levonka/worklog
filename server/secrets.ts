import { execFile, spawn } from 'node:child_process';
import { userInfo } from 'node:os';
import { promisify } from 'node:util';
import type { Platform } from './platform.ts';
import { secretRefused } from './platform.ts';

const run = promisify(execFile);

export const SECURITY_BIN = '/usr/bin/security';
export const NO_SECRETS_BIN = 'Не найдена программа секретов Worklog (WORKLOG_SECRETS_BIN)';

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
}

export function secretStore(platform: Platform, opts: SecretStoreOptions): SecretStore {
  return platform === 'win' ? helperStore(opts.secretsBin) : keychainStore(opts.securityBin);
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
        const { stdout } = await run(securityBin, ['find-generic-password', '-s', service, '-w']);
        return stdout.replace(/\n$/, '');
      } catch {
        return null;
      }
    },
    write: (service, secret) =>
      new Promise((resolve, reject) => {
        const failed = (): void => reject(new Error(secretRefused('mac', service)));
        const child = spawn(securityBin, ['-i'], { stdio: ['pipe', 'ignore', 'pipe'] });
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

/** `worklog-secrets <command> <service>`: the secret only on stdin or stdout */
function runHelper(bin: string, command: 'get' | 'set', service: string, input: string | null): Promise<HelperRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [command, service], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString('utf8').trim() }));
    child.stdin.on('error', () => undefined);
    child.stdin.end(input === null ? undefined : Buffer.from(input, 'utf8'));
  });
}

function helperFailed(service: string, result: HelperRun, secret: string | null): Error {
  // the helper's own words, never the value it was given
  const said = secret === null || secret === '' ? result.stderr : result.stderr.replaceAll(secret, '…');
  return new Error(`Программа секретов Worklog не справилась (${service}): ${said || `код ${result.code}`}`);
}

function helperStore(secretsBin: string): SecretStore {
  return {
    read: async service => {
      if (secretsBin === '') return null;
      const result = await runHelper(secretsBin, 'get', service, null);
      if (result.code === 0) return result.stdout.toString('utf8');
      if (result.code === 1) return null;
      throw helperFailed(service, result, null);
    },
    write: async (service, secret) => {
      if (secretsBin === '') throw new Error(NO_SECRETS_BIN);
      const result = await runHelper(secretsBin, 'set', service, secret);
      if (result.code !== 0) throw helperFailed(service, result, secret);
    },
  };
}
