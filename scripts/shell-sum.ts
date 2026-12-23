// node scripts/shell-sum.ts — the fingerprint of what the program around the content is built from; kept as worklogShellSum in package.json
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const SOURCES = ['launcher', 'launcher-win/Core', 'launcher-win/Worklog', 'launcher-win/WorklogCli', 'launcher-win/WorklogSecrets', 'launcher-win/Directory.Build.props', 'launcher-win/installer.iss', 'launcher-win/icon.ico', 'scripts/build-launcher.sh', 'scripts/build-program-mac.ts', 'scripts/build-program-win.ts', 'scripts/fetch-node.ts'] as const;
const BUILT = new Set(['bin', 'obj', '.DS_Store']);

function filesOf(root: string, item: string): string[] {
  if (!statSync(join(root, item)).isDirectory()) return [item];
  return readdirSync(join(root, item)).filter(name => !BUILT.has(name)).flatMap(name => filesOf(root, `${item}/${name}`));
}

/** the shell's sources on both systems and the Node inside it */
export function shellSum(root: string): string {
  const hash = createHash('sha256');
  const pkg: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  hash.update(typeof pkg === 'object' && pkg !== null && 'worklogNode' in pkg ? String(pkg.worklogNode) : '');
  for (const file of SOURCES.flatMap(item => filesOf(root, item)).sort()) hash.update(`\0${file}\0`).update(readFileSync(join(root, file)));
  return hash.digest('hex');
}

if (import.meta.main) process.stdout.write(`${shellSum(resolve(import.meta.dirname, '..'))}\n`);
