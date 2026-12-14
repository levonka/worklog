import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { missingFiles } from '../server/content-dir.ts';
import { VERSION_PATTERN } from '../shared/model.ts';
import { nodePins } from './build-program-mac.ts';
import { fetchNode, httpBytes, tarCommand } from './fetch-node.ts';
import type { FetchNodeOptions } from './fetch-node.ts';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));
const LAUNCHER_DIR = join(ROOT_DIR, 'launcher-win');
export const INSTALLER_SCRIPT = join(LAUNCHER_DIR, 'installer.iss');
const INSTALLER_NAME = 'Worklog-setup-win-x64';
const WINDOW_PROJECT = 'Worklog';
const BIN_PROJECTS = ['WorklogCli', 'WorklogSecrets'] as const;
/** without these the window does not start or finds no Node, content or helpers */
const REQUIRED = [
  'Worklog.exe',
  'Worklog.exe.config',
  'runtimes/win-x64/native/WebView2Loader.dll',
  'node/node.exe',
  'node/LICENSE',
  'content/server/program-launch-main.ts',
  'bin/worklog.exe',
  'bin/worklog-secrets.exe',
] as const;
const MAX_VERSION_PART = 65535;

export interface ProgramWinDeps {
  fetchNode(opts: Omit<FetchNodeOptions, 'fetchBytes'>): Promise<string>;
  /** `dotnet <args>`: publishes `project` into `out` */
  publish(opts: { project: string; out: string; args: string[] }): void;
  /** `ISCC.exe <args>` */
  iscc(args: string[]): void;
}

function runTool(command: string, args: string[], what: string): void {
  // the tool's output goes to stderr: stdout is left for the paths
  const result = spawnSync(command, args, { stdio: ['ignore', 2, 2] });
  if (result.error !== undefined || result.status !== 0) throw new Error(`${what}: ${result.error?.message ?? `код ${result.status}`}`);
}

/** ISCC.exe: the ISCC variable, else Inno Setup 6 in Program Files (x86), else in Program Files */
export function findIscc(env: NodeJS.ProcessEnv, exists: (path: string) => boolean): string {
  const own = env.ISCC;
  if (own !== undefined && own !== '') {
    if (exists(own)) return own;
    throw new Error(`ISCC=${own}: такого файла нет`);
  }
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles].filter((root): root is string => root !== undefined && root !== '');
  const found = roots.map(root => win32.join(root, 'Inno Setup 6', 'ISCC.exe')).find(exists);
  if (found !== undefined) return found;
  throw new Error('Нет ISCC.exe (Inno Setup 6): поставьте его — choco install innosetup или https://jrsoftware.org/isdl.php — либо укажите путь в переменной ISCC, или соберите только папку с --no-installer');
}

export const programWinDeps: ProgramWinDeps = {
  fetchNode: opts => fetchNode({ ...opts, fetchBytes: httpBytes }),
  publish({ project, args }) {
    // a stale obj\ from an earlier build must not leak into a release
    rmSync(join(LAUNCHER_DIR, project, 'obj'), { recursive: true, force: true });
    runTool(process.env.DOTNET || 'dotnet', args, `dotnet publish ${project} не собрал проект`);
  },
  iscc(args) {
    runTool(findIscc(process.env, existsSync), args, 'ISCC не собрал установщик');
  },
};

/** `-p:Version` is four numbers up to 65535; `YYYY.MM.DD[.N]` fits, leading zeros dropped */
function numericVersion(version: string): string {
  if (!VERSION_PATTERN.test(version)) throw new Error(`Версия «${version}» не вида ГГГГ.ММ.ДД или ГГГГ.ММ.ДД.N`);
  const parts = version.split('.').map(Number);
  if (parts.some(part => part > MAX_VERSION_PART)) throw new Error(`Версия «${version}»: в версии сборки Windows каждая часть не больше ${MAX_VERSION_PART}`);
  return parts.join('.');
}

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error !== undefined || result.status !== 0) throw new Error(`${command}: ${result.error?.message ?? result.stderr.trim()}`);
}

function versionOf(packageJson: string): string {
  const pkg: unknown = JSON.parse(readFileSync(packageJson, 'utf8'));
  return typeof pkg === 'object' && pkg !== null && 'version' in pkg && typeof pkg.version === 'string' ? pkg.version : '';
}

const withoutPdb = (source: string): boolean => !source.endsWith('.pdb');

/**
 * the program for Windows: `releaseDir/win-x64/Worklog/` with the window, the pinned Node, the content of the release
 * archive unchanged and the helpers in bin\; with `installer`, also `releaseDir/Worklog-setup-win-x64.exe`
 */
export async function buildProgramWin(opts: {
  version: string;
  releaseDir: string;
  nodeVersion: string;
  nodeSums: Readonly<Record<string, string>>;
  installer: boolean;
  deps?: ProgramWinDeps;
}): Promise<{ folder: string; installer: string | null }> {
  const { version, releaseDir, nodeVersion, nodeSums, deps = programWinDeps } = opts;
  const numeric = numericVersion(version);
  const pin = nodeSums['win-x64'];
  if (pin === undefined) throw new Error('Нет закреплённой суммы Node в worklogNodeSums для win-x64');
  const archive = join(releaseDir, `worklog-content-${version}.tar.gz`);
  if (!existsSync(archive)) throw new Error(`Нет архива содержимого ${archive}: сначала npm run content -- ${version}`);

  const parent = join(releaseDir, 'win-x64');
  const folder = join(parent, 'Worklog');
  mkdirSync(parent, { recursive: true });
  const staging = join(parent, `.Worklog.tmp-${process.pid}`);
  rmSync(staging, { recursive: true, force: true });
  const work = mkdtempSync(join(tmpdir(), 'worklog-program-win-'));
  try {
    const content = join(staging, 'content');
    mkdirSync(content, { recursive: true });
    run(tarCommand(), ['-xzf', archive, '-C', content]);
    const inside = versionOf(join(content, 'package.json'));
    if (inside !== version) throw new Error(`В архиве содержимого версия «${inside}», а выпуск ${version}`);
    const missing = await missingFiles(content);
    if (missing.length > 0) throw new Error(`В архиве содержимого нет ${missing.join(', ')}: программа с ним не запустится`);

    const node = await deps.fetchNode({ version: nodeVersion, platform: 'win', arch: 'x64', outDir: join(work, 'node'), expectedSha256: pin });
    mkdirSync(join(staging, 'node'));
    copyFileSync(node, join(staging, 'node', 'node.exe'));
    copyFileSync(join(dirname(node), 'LICENSE'), join(staging, 'node', 'LICENSE'));

    for (const project of [WINDOW_PROJECT, ...BIN_PROJECTS]) {
      const out = join(work, 'publish', project);
      const csproj = join(LAUNCHER_DIR, project, `${project}.csproj`);
      const args = ['publish', csproj, '-c', 'Release', '-o', out, `-p:Version=${numeric}`, `-p:InformationalVersion=${version}`, '-p:ContinuousIntegrationBuild=true'];
      deps.publish({ project, out, args });
      cpSync(out, project === WINDOW_PROJECT ? staging : join(staging, 'bin'), { recursive: true, filter: withoutPdb });
    }
    const absent = REQUIRED.filter(file => !existsSync(join(staging, ...file.split('/'))));
    if (absent.length > 0) throw new Error(`После сборки в папке программы нет ${absent.join(', ')}`);

    rmSync(folder, { recursive: true, force: true });
    renameSync(staging, folder);
  } finally {
    rmSync(staging, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
  if (!opts.installer) return { folder, installer: null };

  const installer = join(releaseDir, `${INSTALLER_NAME}.exe`);
  deps.iscc([`/DAppVersion=${version}`, `/DSourceDir=${folder}`, `/DOutputDir=${releaseDir}`, `/DOutputBaseFilename=${INSTALLER_NAME}`, INSTALLER_SCRIPT]);
  if (!existsSync(installer)) throw new Error(`ISCC отработал, а ${installer} нет`);
  return { folder, installer };
}

const USAGE = 'npm run program:win -- <версия> [--no-installer]';

/** `<version> [--no-installer]`, nothing else */
export function programWinArgs(argv: readonly string[]): { version: string; installer: boolean } {
  const flags = argv.filter(arg => arg.startsWith('-'));
  const positional = argv.filter(arg => !arg.startsWith('-'));
  const unknown = flags.filter(arg => arg !== '--no-installer');
  if (unknown.length > 0) throw new Error(`Неизвестный ключ ${unknown.join(', ')}: ${USAGE}`);
  if (positional.length > 1) throw new Error(`Лишние аргументы ${positional.slice(1).join(', ')}: ${USAGE}`);
  return { version: positional[0] ?? '', installer: !flags.includes('--no-installer') };
}

if (import.meta.main) {
  try {
    const { version, installer } = programWinArgs(process.argv.slice(2));
    const pins = nodePins(JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf8')));
    const result = await buildProgramWin({ version, releaseDir: join(ROOT_DIR, 'release'), installer, ...pins });
    process.stdout.write(`${result.folder}\n${result.installer === null ? '' : `${result.installer}\n`}`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
