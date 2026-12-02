import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, open, rename, rm } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { ValidationError } from './store.ts';

export const SECRET_KINDS = ['cert-password', 'token'] as const;
export type SecretKind = (typeof SECRET_KINDS)[number];

export type KeychainWrite = (service: string, secret: string) => Promise<void>;

const MAX_SECRET_CHARS = 4096;
export const P12_MAX_BYTES = 64 * 1024;

function quoted(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

/** one line for `security -i`: values in double quotes, `\` and `"` escaped */
export function securityAddCommand(service: string, account: string, secret: string): string {
  return `add-generic-password -U -s ${quoted(service)} -a ${quoted(account)} -w ${quoted(secret)}\n`;
}

/** why the value cannot be stored; never quotes the value */
export function secretProblem(secret: string): string | null {
  if (secret === '') return 'пустое значение';
  if (/[\r\n]/.test(secret)) return 'в значении перевод строки';
  if (secret.length > MAX_SECRET_CHARS) return `значение длиннее ${MAX_SECRET_CHARS} символов`;
  return null;
}

/** the secret goes to `security` through stdin, never through its arguments */
export function keychainWriter(securityBin = '/usr/bin/security'): KeychainWrite {
  return (service, secret) =>
    new Promise((resolve, reject) => {
      const failed = (): void => reject(new Error(`Связка ключей не приняла значение (${service})`));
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
    });
}

/** the certificate in its place with rights 600, its folder 700; an old file is replaced only once the new one is written */
export async function saveP12(p12Path: string, bytes: Buffer): Promise<void> {
  if (bytes.length === 0) throw new ValidationError('Пустой файл сертификата');
  if (bytes.length > P12_MAX_BYTES) throw new ValidationError('Файл сертификата больше 64 КБ — это не он');
  const dir = path.dirname(p12Path);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const tmp = `${p12Path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    const handle = await open(tmp, 'w', 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await chmod(tmp, 0o600);
    await rename(tmp, p12Path);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}
