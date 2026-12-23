// node scripts/check-win-update.ts <new installer> <version> — only on a throwaway Windows of CI: installs the published
// program, closes its open window and puts the new installer over it the way server/shell-swap.ts does.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { winSystemBin } from '../server/platform.ts';
import { shellSystem } from '../server/shell-system.ts';
import { downloadFile } from '../server/update-program.ts';

const run = promisify(execFile);
const PUBLISHED = 'https://github.com/levonka/worklog/releases/latest/download/Worklog-setup-win-x64.exe';
const WINDOW_START_MS = 60_000;
const COUNT_WINDOWS = '@(Get-Process -Name Worklog -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:WORKLOG_CHECK_APP -and $_.MainWindowHandle -ne 0 }).Count';

async function installedVersion(app: string): Promise<string> {
  const pkg: unknown = JSON.parse(await readFile(path.join(path.dirname(app), 'content', 'package.json'), 'utf8'));
  return typeof pkg === 'object' && pkg !== null && 'version' in pkg ? String(pkg.version) : '';
}

const [installer = '', version = ''] = process.argv.slice(2);
if (process.platform !== 'win32' || process.env.CI !== 'true') throw new Error('Только в CI на Windows: ставит программу по-настоящему');
const powershellBin = winSystemBin(process.env, 'powershell');
const dir = await mkdtemp(path.join(tmpdir(), 'worklog-win-update-'));
const system = shellSystem({
  platform: 'win',
  // the window without a server
  env: { ...process.env, WORKLOG_APP_URL: 'about:blank' },
  shellVersion: null,
  openBin: '',
  osascriptBin: '',
  powershellBin,
  logsDir: dir,
  log: message => console.log(message),
});

async function windowShown(app: string): Promise<boolean> {
  const { stdout } = await run(powershellBin, ['-NoProfile', '-NonInteractive', '-Command', COUNT_WINDOWS], { env: { ...process.env, WORKLOG_CHECK_APP: app }, windowsHide: true });
  return Number(stdout.trim()) > 0;
}

/** opens the window, sees that closing it is what ends it */
async function openAndClose(app: string): Promise<void> {
  await system.open(app);
  const until = Date.now() + WINDOW_START_MS;
  while (!(await windowShown(app))) {
    if (Date.now() >= until) throw new Error('Окно не появилось');
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  if (!(await system.closeWindow(app, false))) throw new Error('Окно не закрылось по просьбе');
}

try {
  const published = path.join(dir, 'published.exe');
  await downloadFile(PUBLISHED, published);
  await system.install(published);
  const app = await system.app();
  if (app === null) throw new Error('Программы нет там, где её ищет обновление');
  console.log(`Стоит ${await installedVersion(app)}`);
  await openAndClose(app);
  await system.install(path.resolve(installer));
  const found = await installedVersion(app);
  if (found !== version) throw new Error(`После обновления версия ${found} вместо ${version}`);
  await openAndClose(app);
  console.log(`Обновлено до ${found}`);
} catch (error) {
  console.log(await readFile(path.join(dir, 'install.log'), 'utf8').catch(() => 'install.log нет'));
  throw error;
}
