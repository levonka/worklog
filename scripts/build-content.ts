import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION_PATTERN } from '../shared/model.ts';

export const CONTENT_PATHS = ['server', 'shared', 'cli', 'skills', 'INSTALL.md', 'README.md', 'package.json', 'web/dist/web/browser'] as const;

const TEST_SOURCES = /\.(test|fixture)\.ts$/;
const SOURCE_DIRS = ['server', 'shared', 'cli', 'skills'];

/** a part of the tree stays out of the archive: tests and fixtures of the source folders, any node_modules outside the built pages, data and logs of the root */
export function keep(rootDir: string, source: string): boolean {
  const parts = relative(rootDir, source).split(sep);
  const [top = ''] = parts;
  if (parts.length === 1 && ['data', 'logs'].includes(top)) return false;
  if (top !== 'web' && parts.includes('node_modules')) return false;
  return !(SOURCE_DIRS.includes(top) && TEST_SOURCES.test(basename(source)));
}

/** the archive of the content a program runs from `app/<version>/`: `outDir/worklog-content-<version>.tar.gz` */
export async function buildContent(opts: { rootDir: string; version: string; outDir: string }): Promise<string> {
  const { rootDir, version, outDir } = opts;
  if (!VERSION_PATTERN.test(version)) throw new Error(`Версия «${version}» не вида ГГГГ.ММ.ДД или ГГГГ.ММ.ДД.N`);
  for (const path of CONTENT_PATHS) {
    if (!existsSync(join(rootDir, path))) throw new Error(`В содержимом нет ${path}: сначала npm run build`);
  }
  const stage = mkdtempSync(join(tmpdir(), 'worklog-content-'));
  try {
    for (const path of CONTENT_PATHS) {
      mkdirSync(dirname(join(stage, path)), { recursive: true });
      cpSync(join(rootDir, path), join(stage, path), { recursive: true, filter: source => keep(rootDir, source) });
    }
    const manifest: unknown = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
    if (typeof manifest !== 'object' || manifest === null) throw new Error('package.json не объект');
    writeFileSync(join(stage, 'package.json'), `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);
    mkdirSync(outDir, { recursive: true });
    const archive = join(outDir, `worklog-content-${version}.tar.gz`);
    const tar = spawnSync('tar', ['-czf', archive, '-C', stage, ...new Set(CONTENT_PATHS.map(path => path.split('/')[0] ?? path))], {
      encoding: 'utf8',
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    if (tar.status !== 0) {
      rmSync(archive, { force: true });
      throw new Error(`tar: ${tar.stderr.trim()}`);
    }
    return archive;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const version = process.argv[2] ?? '';
  const rootDir = fileURLToPath(new URL('..', import.meta.url));
  const outDir = process.argv[3] ?? join(rootDir, 'release');
  try {
    process.stdout.write(`${await buildContent({ rootDir, version, outDir })}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
