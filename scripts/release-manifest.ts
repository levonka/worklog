import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions, parseReleaseManifest, RELEASE_SHELLS, VERSION_PATTERN } from '../shared/model.ts';
import type { ReleaseFile, ReleaseManifest, ReleaseShell } from '../shared/model.ts';
import { signRelease } from '../server/release-sign.ts';

const DEFAULT_REPO = 'levonka/worklog';
/** the file names the shells are published under */
export const SHELL_FILES: Record<ReleaseShell, string> = {
  'mac-arm64': 'Worklog-mac-arm64.zip',
  'mac-x64': 'Worklog-mac-x64.zip',
  'win-x64': 'Worklog-setup-win-x64.exe',
};

function fileOf(base: string, name: string, path: string): ReleaseFile {
  return { url: `${base}/${encodeURIComponent(name)}`, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') };
}

/** latest.json of a release: the content archive is `worklog-content-<version>.tar.gz`, the shells go by SHELL_FILES */
export function releaseManifest(opts: { version: string; shellMin: string; shell?: string; base: string; files: Record<string, string> }): ReleaseManifest {
  const { version, shellMin, shell: changed, base, files } = opts;
  if (!VERSION_PATTERN.test(version)) throw new Error(`Версия «${version}» не вида ГГГГ.ММ.ДД или ГГГГ.ММ.ДД.N`);
  if (!VERSION_PATTERN.test(shellMin)) throw new Error(`Минимальная оболочка «${shellMin}» не вида ГГГГ.ММ.ДД`);
  if (changed !== undefined && (!VERSION_PATTERN.test(changed) || compareVersions(changed, version) > 0)) throw new Error(`worklogShell «${changed}» в package.json: нужна версия не новее выпуска ${version}`);
  const contentName = `worklog-content-${version}.tar.gz`;
  const contentPath = files[contentName];
  if (contentPath === undefined) throw new Error(`Нет архива ${contentName}`);
  const shells: Partial<Record<ReleaseShell, ReleaseFile>> = {};
  for (const [name, path] of Object.entries(files)) {
    if (name === contentName) continue;
    const shell = RELEASE_SHELLS.find(item => SHELL_FILES[item] === name);
    if (shell === undefined) throw new Error(`Файл ${name} не архив содержимого и не оболочка`);
    shells[shell] = fileOf(base, name, path);
  }
  const manifest: ReleaseManifest = {
    version,
    shellMin,
    ...(changed === undefined ? {} : { shell: changed }),
    content: fileOf(base, contentName, contentPath),
    shells,
    page: base.replace('/releases/download/', '/releases/tag/'),
  };
  if (parseReleaseManifest(JSON.parse(JSON.stringify(manifest))) === null) throw new Error('Манифест не проходит разбор');
  return manifest;
}

/** writes latest.json and latest.json.sig into `outDir`; the key stays in memory */
export function writeRelease(opts: { version: string; shellMin: string; shell?: string; repo: string; files: string[]; outDir: string; privateKeyPem: string }): void {
  const { version, shellMin, shell, repo, files, outDir, privateKeyPem } = opts;
  const base = `https://github.com/${repo}/releases/download/v${version}`;
  const byName = new Map<string, string>();
  for (const path of files) {
    if (byName.has(basename(path))) throw new Error(`Два файла с именем ${basename(path)}`);
    byName.set(basename(path), path);
  }
  const manifest = releaseManifest({ version, shellMin, shell, base, files: Object.fromEntries(byName) });
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'latest.json'), text);
  writeFileSync(join(outDir, 'latest.json.sig'), signRelease(text, privateKeyPem));
}

if (import.meta.main) {
  const [version = '', outDir = '', ...files] = process.argv.slice(2);
  try {
    const key = process.env['WORKLOG_RELEASE_KEY'];
    if (key === undefined || key === '') throw new Error('Нет ключа выпусков WORKLOG_RELEASE_KEY');
    const pkg: unknown = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
    const shellMin = typeof pkg === 'object' && pkg !== null && 'worklogShellMin' in pkg && typeof pkg.worklogShellMin === 'string' ? pkg.worklogShellMin : '';
    const shell = typeof pkg === 'object' && pkg !== null && 'worklogShell' in pkg && typeof pkg.worklogShell === 'string' ? pkg.worklogShell : '';
    writeRelease({ version, shellMin, shell, repo: process.env['GITHUB_REPOSITORY'] ?? DEFAULT_REPO, files, outDir, privateKeyPem: key });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
