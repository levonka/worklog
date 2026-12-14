import { generateKeyPairSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SECRET_NAME = 'WORKLOG_RELEASE_KEY';
const KEYCHAIN_SERVICE = 'worklog-release-key';
const PUBLIC_FILE = fileURLToPath(new URL('../shared/release-key.ts', import.meta.url));

export interface ReleaseKeyDeps {
  setSecret(privatePem: string): void;
  saveBackup(privatePem: string): void;
  /** what the keychain holds now, for comparing with `backupValue`; null when nothing is stored */
  readBackup(): string | null;
  writePublic(publicPem: string): void;
  backupExists(): boolean;
  ghAuthorized(): boolean;
  out(text: string): void;
  err(text: string): void;
}

/** the PEM as one line of base64: what the keychain item holds */
export function backupValue(privatePem: string): string {
  return Buffer.from(privatePem).toString('base64');
}

export function publicKeyModule(publicPem: string): string {
  return `export const RELEASE_PUBLIC_KEY = '${publicPem.replaceAll('\n', '\\n')}';\n`;
}

function repoOfOrigin(): string {
  const url = spawnSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).stdout.trim();
  const match = /github\.com[:/]([^/]+\/[^/]+?)(\.git)?$/.exec(url);
  if (match?.[1] === undefined) throw new Error('origin не на GitHub');
  return match[1];
}

function backupExists(): boolean {
  return spawnSync('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE], { stdio: 'ignore' }).status === 0;
}

const defaults: ReleaseKeyDeps = {
  // the key goes through stdin, never an argument; gh's own stderr cannot hold it
  setSecret(privatePem) {
    const run = spawnSync('gh', ['secret', 'set', SECRET_NAME, '--repo', repoOfOrigin()], {
      input: privatePem,
      stdio: ['pipe', 'ignore', 'inherit'],
    });
    if (run.status !== 0) throw new Error('gh secret set');
  },
  // `security -w` without a value asks on the terminal, so the command goes to `security -i` through stdin;
  // the PEM is stored as one line of base64 (`base64 -d` gives the PEM back)
  saveBackup(privatePem) {
    const line = `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a worklog -w ${backupValue(privatePem)}\n`;
    spawnSync('security', ['-i'], { input: line, stdio: ['pipe', 'ignore', 'ignore'] });
  },
  // read back in memory only: `security -i` exits 0 even when the command failed, and with -U the old item would survive
  readBackup() {
    const run = spawnSync('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return run.status === 0 ? run.stdout.trim() : null;
  },
  writePublic(publicPem) {
    writeFileSync(PUBLIC_FILE, publicKeyModule(publicPem));
  },
  backupExists,
  ghAuthorized: () => spawnSync('gh', ['auth', 'status'], { stdio: 'ignore' }).status === 0,
  out: text => process.stdout.write(`${text}\n`),
  err: text => process.stderr.write(`${text}\n`),
};

/** the exit code; the private key lives only in memory and goes to setSecret and saveBackup */
export async function createReleaseKey(args: string[], given: Partial<ReleaseKeyDeps> = {}): Promise<number> {
  const deps = { ...defaults, ...given };
  if (!args.includes('--replace') && deps.backupExists()) {
    deps.err('Ключ выпусков уже создан (связка ключей: worklog-release-key). Новый ключ сломает обновления у всех установленных программ; если так и нужно, запустите с --replace.');
    return 1;
  }
  if (!deps.ghAuthorized()) {
    deps.err('gh не авторизован: выполните gh auth login.');
    return 1;
  }
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  try {
    deps.setSecret(privatePem);
  } catch {
    deps.err(`Не удалось сохранить секрет ${SECRET_NAME} в GitHub; ничего не изменено.`);
    return 1;
  }
  const backupFailed = `Секрет ${SECRET_NAME} в GitHub уже заменён, а копию в связку ключей сохранить не удалось: запустите снова с --replace.`;
  try {
    deps.saveBackup(privatePem);
    if (deps.readBackup() !== backupValue(privatePem)) throw new Error('копия не совпала');
  } catch {
    deps.err(backupFailed);
    return 1;
  }
  try {
    deps.writePublic(publicPem);
  } catch {
    deps.err('Ключ сохранён в GitHub и в связке ключей, но файл shared/release-key.ts записать не удалось: открытый ключ восстанавливается из копии в связке ключей.');
    return 1;
  }
  deps.out('секрет сохранён');
  return 0;
}

if (import.meta.main) process.exitCode = await createReleaseKey(process.argv.slice(2));
