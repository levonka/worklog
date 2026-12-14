import { randomBytes } from 'node:crypto';
import { chmod, mkdir, open, rm } from 'node:fs/promises';
import path from 'node:path';
import { renameWithRetry } from './fs-utils.ts';
import { ValidationError } from './store.ts';

const MAX_SECRET_CHARS = 4096;
export const P12_MAX_BYTES = 64 * 1024;

/** why the value cannot be stored; never quotes the value */
export function secretProblem(secret: string): string | null {
  if (secret === '') return 'пустое значение';
  if (/[\r\n]/.test(secret)) return 'в значении перевод строки';
  if (secret.length > MAX_SECRET_CHARS) return `значение длиннее ${MAX_SECRET_CHARS} символов`;
  return null;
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
    await renameWithRetry(tmp, p12Path);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}
