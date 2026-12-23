// node scripts/check-win-update.ts <new installer> <version> — only on a throwaway Windows of CI: installs the published
// program, closes its open window and puts the new installer over it the way server/shell-swap.ts does.
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { winSystemBin } from '../server/platform.ts';
import { shellSystem } from '../server/shell-system.ts';
import { downloadFile } from '../server/update-program.ts';

const PUBLISHED = 'https://github.com/levonka/worklog/releases/latest/download/Worklog-setup-win-x64.exe';
const WINDOW_START_MS = 8_000;

async function installedVersion(app: string): Promise<string> {
  const pkg: unknown = JSON.parse(await readFile(path.join(path.dirname(app), 'content', 'package.json'), 'utf8'));
  return typeof pkg === 'object' && pkg !== null && 'version' in pkg ? String(pkg.version) : '';
}

const [installer = '', version = ''] = process.argv.slice(2);
if (process.platform !== 'win32' || process.env.CI !== 'true') throw new Error('Только в CI на Windows: ставит программу по-настоящему');
const dir = await mkdtemp(path.join(tmpdir(), 'worklog-win-update-'));
const system = shellSystem({
  platform: 'win',
  // the window without a server
  env: { ...process.env, WORKLOG_APP_URL: 'about:blank' },
  shellVersion: null,
  openBin: '',
  osascriptBin: '',
  powershellBin: winSystemBin(process.env, 'powershell'),
  logsDir: dir,
  log: message => console.log(message),
});

/** opens the window, sees that closing it is what ends it */
async function openAndClose(app: string): Promise<void> {
  await system.open(app);
  await new Promise(resolve => setTimeout(resolve, WINDOW_START_MS));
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
