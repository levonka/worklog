import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { missingFiles } from '../server/content-dir.ts';
import { VERSION_PATTERN } from '../shared/model.ts';
import { fetchNode, httpBytes } from './fetch-node.ts';
import type { FetchNodeOptions } from './fetch-node.ts';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));

/** the release names the arch as Node does, swiftc and build-launcher.sh as Apple does */
const PROGRAM_ARCHES = { arm64: 'arm64', x64: 'x86_64' } as const;
type ProgramArch = keyof typeof PROGRAM_ARCHES;
type AppleArch = (typeof PROGRAM_ARCHES)[ProgramArch];

export interface ProgramMacDeps {
  fetchNode(opts: Omit<FetchNodeOptions, 'fetchBytes'>): Promise<string>;
  /** `<out>/Worklog.app` with the node binary and the content inside */
  buildApp(opts: { arch: AppleArch; node: string; content: string; version: string; out: string }): void;
}

export const programMacDeps: ProgramMacDeps = {
  fetchNode: opts => fetchNode({ ...opts, fetchBytes: httpBytes }),
  buildApp({ arch, node, content, version, out }) {
    const args = ['--program', '--arch', arch, '--node', node, '--content', content, '--version', version, '--out', out];
    const result = spawnSync('zsh', [join(ROOT_DIR, 'scripts', 'build-launcher.sh'), ...args], { stdio: 'inherit' });
    if (result.error !== undefined || result.status !== 0) throw new Error(`build-launcher.sh --program не собрал Worklog.app: ${result.error?.message ?? `код ${result.status}`}`);
  },
};

function programArch(arch: string): ProgramArch {
  if (arch === 'arm64' || arch === 'x64') return arch;
  throw new Error(`Архитектура «${arch}»: нужна arm64 или x64`);
}

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error !== undefined || result.status !== 0) throw new Error(`${command}: ${result.error?.message ?? result.stderr.trim()}`);
}

function versionOf(packageJson: string): string {
  const pkg: unknown = JSON.parse(readFileSync(packageJson, 'utf8'));
  return typeof pkg === 'object' && pkg !== null && 'version' in pkg && typeof pkg.version === 'string' ? pkg.version : '';
}

/** the program for a mac: `releaseDir/Worklog-mac-<arch>.zip` with the content of the release archive, unchanged, and the pinned Node */
export async function buildProgramMac(opts: {
  version: string;
  arch: string;
  releaseDir: string;
  nodeVersion: string;
  nodeSums: Readonly<Record<string, string>>;
  deps?: ProgramMacDeps;
}): Promise<string> {
  const { version, releaseDir, nodeVersion, nodeSums, deps = programMacDeps } = opts;
  if (!VERSION_PATTERN.test(version)) throw new Error(`Версия «${version}» не вида ГГГГ.ММ.ДД или ГГГГ.ММ.ДД.N`);
  const arch = programArch(opts.arch);
  const pin = nodeSums[`darwin-${arch}`];
  if (pin === undefined) throw new Error(`Нет закреплённой суммы Node в worklogNodeSums для darwin-${arch}`);
  const archive = join(releaseDir, `worklog-content-${version}.tar.gz`);
  if (!existsSync(archive)) throw new Error(`Нет архива содержимого ${archive}: сначала npm run content -- ${version}`);

  const work = mkdtempSync(join(tmpdir(), 'worklog-program-mac-'));
  try {
    const content = join(work, 'content');
    mkdirSync(content);
    run('tar', ['-xzf', archive, '-C', content]);
    const inside = versionOf(join(content, 'package.json'));
    if (inside !== version) throw new Error(`В архиве содержимого версия «${inside}», а выпуск ${version}`);
    const missing = await missingFiles(content);
    if (missing.length > 0) throw new Error(`В архиве содержимого нет ${missing.join(', ')}: программа с ним не запустится`);
    const node = await deps.fetchNode({ version: nodeVersion, platform: 'darwin', arch, outDir: join(work, 'node'), expectedSha256: pin });
    const out = join(work, 'app');
    deps.buildApp({ arch: PROGRAM_ARCHES[arch], node, content, version, out });
    const name = `Worklog-mac-${arch}.zip`;
    run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', join(out, 'Worklog.app'), join(work, name)]);
    const zip = join(releaseDir, name);
    const next = join(releaseDir, `.${name}.tmp-${process.pid}`);
    try {
      copyFileSync(join(work, name), next);
      renameSync(next, zip);
    } finally {
      rmSync(next, { force: true });
    }
    return zip;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** the pinned Node version and archive sums from package.json */
export function nodePins(pkg: unknown): { nodeVersion: string; nodeSums: Record<string, string> } {
  if (typeof pkg !== 'object' || pkg === null) throw new Error('package.json не объект');
  const nodeVersion = 'worklogNode' in pkg && typeof pkg.worklogNode === 'string' ? pkg.worklogNode : '';
  const sums = 'worklogNodeSums' in pkg && typeof pkg.worklogNodeSums === 'object' && pkg.worklogNodeSums !== null ? pkg.worklogNodeSums : {};
  const nodeSums = Object.fromEntries(Object.entries(sums).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  return { nodeVersion, nodeSums };
}

if (import.meta.main) {
  const [version = '', arch = ''] = process.argv.slice(2);
  try {
    const pins = nodePins(JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf8')));
    process.stdout.write(`${await buildProgramMac({ version, arch, releaseDir: join(ROOT_DIR, 'release'), ...pins })}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
