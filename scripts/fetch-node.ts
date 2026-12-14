import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DIST = 'https://nodejs.org/dist';
const MIN_VERSION = [24, 2] as const;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

export type NodePlatform = 'darwin' | 'win';
export type NodeArch = 'arm64' | 'x64';

export interface FetchNodeOptions {
  version: string;
  platform: NodePlatform;
  arch: NodeArch;
  outDir: string;
  /** the archive's SHA-256 pinned in the repo; SHASUMS256.txt has to agree with it */
  expectedSha256?: string;
  fetchBytes(url: string): Promise<Buffer>;
}

export async function httpBytes(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url}: ответ ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

function assertVersion(version: string): void {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  const [major, minor] = [Number(match?.[1]), Number(match?.[2])];
  if (match === null || major < MIN_VERSION[0] || (major === MIN_VERSION[0] && minor < MIN_VERSION[1])) {
    throw new Error(`Версия Node «${version}» не подходит: нужна ${MIN_VERSION.join('.')}.x или новее`);
  }
}

function expectedSum(shasums: string, file: string): string {
  for (const line of shasums.split('\n')) {
    const [sum = '', name = ''] = line.trim().split(/\s+/);
    if (name === file && /^[0-9a-f]{64}$/i.test(sum)) return sum.toLowerCase();
  }
  throw new Error(`Файла ${file} нет в SHASUMS256.txt`);
}

/** tar that reads .zip too: bsdtar on macOS, and on Windows the one in System32, not a GNU tar earlier in PATH */
export function tarCommand(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  return platform === 'win32' ? win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
}

/** unpacks only the given members into `into`; tar for both .tar.gz and .zip */
export function unpackCommand(archive: string, members: string[], into: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): { command: string; args: string[] } {
  const mode = archive.endsWith('.zip') ? '-xf' : '-xzf';
  return { command: tarCommand(platform, env), args: [mode, archive, '-C', into, ...members] };
}

function unpack(archive: string, members: string[], into: string): void {
  const { command, args } = unpackCommand(archive, members, into);
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(`${command} не распаковал архив: ${result.error?.message ?? result.stderr.trim()}`);
  }
}

/** downloads the official Node, checks it against SHASUMS256.txt and keeps the binary and LICENSE in `<outDir>/node-<platform>-<arch>/`; returns the binary */
export async function fetchNode(opts: FetchNodeOptions): Promise<string> {
  const { version, platform, arch, outDir, expectedSha256, fetchBytes } = opts;
  assertVersion(version);
  const base = `${DIST}/v${version}`;
  const root = `node-v${version}-${platform}-${arch}`;
  const file = `${root}.${platform === 'win' ? 'zip' : 'tar.gz'}`;
  const sum = expectedSum((await fetchBytes(`${base}/SHASUMS256.txt`)).toString('utf8'), file);
  if (expectedSha256 !== undefined && expectedSha256.toLowerCase() !== sum) {
    throw new Error(`SHA-256: сумма не сошлась для ${file}: закреплена ${expectedSha256}, в SHASUMS256.txt ${sum}`);
  }
  const archive = await fetchBytes(`${base}/${file}`);
  const actual = createHash('sha256').update(archive).digest('hex');
  if (actual !== sum) throw new Error(`SHA-256: сумма не сошлась для ${file}: ожидалась ${sum}, получена ${actual}`);

  const binaryPath = platform === 'win' ? ['node.exe'] : ['bin', 'node'];
  mkdirSync(outDir, { recursive: true });
  const staging = mkdtempSync(join(outDir, '.node-fetch.tmp-'));
  try {
    const archivePath = join(staging, file);
    writeFileSync(archivePath, archive);
    const raw = join(staging, 'raw');
    mkdirSync(raw);
    unpack(archivePath, [[root, ...binaryPath].join('/'), `${root}/LICENSE`], raw);
    const ready = join(staging, 'ready');
    mkdirSync(join(ready, ...binaryPath.slice(0, -1)), { recursive: true });
    copyFileSync(join(raw, root, ...binaryPath), join(ready, ...binaryPath));
    copyFileSync(join(raw, root, 'LICENSE'), join(ready, 'LICENSE'));
    chmodSync(join(ready, ...binaryPath), 0o755);
    const target = join(outDir, `node-${platform}-${arch}`);
    rmSync(target, { recursive: true, force: true });
    renameSync(ready, target);
    return join(target, ...binaryPath);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [platform = 'darwin', arch = 'arm64', outDir = fileURLToPath(new URL('../release/node', import.meta.url))] = process.argv.slice(2);
  try {
    if (platform !== 'darwin' && platform !== 'win') throw new Error(`Платформа «${platform}»: нужна darwin или win`);
    if (arch !== 'arm64' && arch !== 'x64') throw new Error(`Архитектура «${arch}»: нужна arm64 или x64`);
    const pkg: unknown = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
    const version = typeof pkg === 'object' && pkg !== null && 'worklogNode' in pkg && typeof pkg.worklogNode === 'string' ? pkg.worklogNode : '';
    process.stdout.write(`${await fetchNode({ version, platform, arch, outDir, fetchBytes: httpBytes })}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
