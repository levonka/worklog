import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const CHILD_PROCESS = /import\s*\{([^}]*)\}\s*from\s*'node:child_process'/;
const LAUNCHERS = ['spawn', 'execFile', 'exec', 'spawnSync', 'execFileSync', 'execSync', 'fork'] as const;

/** launches whose whole point is a window the user sees, or whose options come in already set */
const VISIBLE = [
  ['server/agent-launch.ts', 'run(config.openBin'],
  ['server/agent-launch.ts', 'spawn(bin, args, options)'],
  ['server/agent-launch.ts', 'run(config.osascriptBin'],
  ['server/shell-system.ts', 'run(opts.openBin'],
  ['server/shell-system.ts', 'spawn(app, []'],
  ['server/win-command.ts', 'spawn(command.file, command.args, command.options)'],
] as const;

async function sources(dir: string): Promise<string[]> {
  const entries = await readdir(path.join(ROOT, dir), { withFileTypes: true });
  return entries.filter(entry => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')).map(entry => `${dir}/${entry.name}`);
}

/** the text of the call from its name to the closing parenthesis */
function callAt(text: string, start: number): string {
  let depth = 0;
  for (let i = text.indexOf('(', start); i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
}

test('каждый запуск программы сервером и CLI — с windowsHide: на Windows без него мигает окно консоли', async () => {
  const missing: string[] = [];
  for (const file of [...(await sources('server')), ...(await sources('cli'))]) {
    const text = await readFile(path.join(ROOT, file), 'utf8');
    const imported = CHILD_PROCESS.exec(text)?.[1].split(',').map(name => name.trim()) ?? [];
    const names = LAUNCHERS.filter(name => imported.includes(name));
    if (names.length === 0) continue;
    const promisified = [...text.matchAll(/const (\w+) = promisify\((?:execFile|exec)\)/g)].map(match => match[1]);
    const calls = new RegExp(`(?<![.\\w])(${[...names, ...promisified].join('|')})\\(`, 'g');
    for (const match of text.matchAll(calls)) {
      const call = callAt(text, match.index);
      if (call.includes('windowsHide')) continue;
      if (VISIBLE.some(([where, start]) => where === file && call.startsWith(start))) continue;
      missing.push(`${file}: ${call.split('\n')[0]}`);
    }
  }
  assert.deepEqual(missing, []);
});
