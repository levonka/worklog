import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { rocketChatAppPaths } from './chat-app.ts';
import { EDITOR_BINS } from './code-files.ts';
import { editorCommands } from './integrations.ts';
import { openTarget } from './platform.ts';
import type { ProgramRun } from './win-command.ts';
import { commandFor, findProgram, spawnCommand, treeKill, winCommand } from './win-command.ts';

const CLAUDE_CMD = 'C:\\Users\\Тест Тестов\\AppData\\Roaming\\npm\\claude.cmd';
const FORBIDDEN = ['"', '%', '!', '^', '&', '|', '<', '>', '\r', '\n'];

test('winCommand: .cmd с пробелом и кириллицей — одна закавыченная строка для cmd /s /c', () => {
  const command = winCommand(CLAUDE_CMD, ['--add-dir', 'C:\\Users\\Тест Тестов\\Мои документы', '-p']);
  assert.deepEqual(command, {
    file: 'cmd.exe',
    args: ['/d', '/s', '/c', '""C:\\Users\\Тест Тестов\\AppData\\Roaming\\npm\\claude.cmd" "--add-dir" "C:\\Users\\Тест Тестов\\Мои документы" "-p""'],
    options: { windowsVerbatimArguments: true, shell: false },
  });
});

test('winCommand: .BAT тоже через cmd, пустой аргумент — пустые кавычки, обратная косая в конце удвоена', () => {
  const command = winCommand('C:\\tools\\run.BAT', ['--setting-sources', '', 'C:\\Тест Тестов\\']);
  assert.equal(command.file, 'cmd.exe');
  assert.equal(command.args[3], '""C:\\tools\\run.BAT" "--setting-sources" "" "C:\\Тест Тестов\\\\""');
});

test('winCommand: каждый запретный символ в аргументе или пути — ошибка до запуска', () => {
  for (const char of FORBIDDEN) {
    assert.throws(() => winCommand(CLAUDE_CMD, [`а${char}б`]), /Недопустимый символ в аргументе для cmd/, JSON.stringify(char));
    assert.throws(() => winCommand(`C:\\Тест${char}\\claude.cmd`, []), /Недопустимый символ в аргументе для cmd/, JSON.stringify(char));
  }
});

test('winCommand: .exe и имя без расширения — как есть, без cmd и без проверки символов', () => {
  const args = ['C:\\Users\\Тест Тестов\\видео.mp4', 'а&б "в" 100%'];
  assert.deepEqual(winCommand('C:\\Program Files\\Тест\\webstorm64.exe', args), { file: 'C:\\Program Files\\Тест\\webstorm64.exe', args, options: { shell: false } });
  assert.deepEqual(winCommand('where.exe', ['claude']), { file: 'where.exe', args: ['claude'], options: { shell: false } });
  assert.deepEqual(winCommand('claude', ['-p']), { file: 'claude', args: ['-p'], options: { shell: false } });
});

test('commandFor: на маке как есть, на Windows через winCommand и со скрытым окном', () => {
  assert.deepEqual(commandFor('mac', '/usr/local/bin/code', ['--goto', 'a b.ts:3'], { detached: true }), { file: '/usr/local/bin/code', args: ['--goto', 'a b.ts:3'], options: { detached: true } });
  const win = commandFor('win', 'code.cmd', ['--goto', 'C:\\Тест Тестов\\a.ts:3'], { detached: true, shell: true });
  assert.deepEqual(win, {
    file: 'cmd.exe',
    args: ['/d', '/s', '/c', '""code.cmd" "--goto" "C:\\Тест Тестов\\a.ts:3""'],
    options: { detached: true, shell: false, windowsVerbatimArguments: true, windowsHide: true },
  });
});

test('spawnCommand: на Windows запретный символ — ошибка, процесс не запускается', () => {
  assert.throws(() => spawnCommand('win', CLAUDE_CMD, ['а & calc'], { stdio: 'ignore' }), /Недопустимый символ в аргументе для cmd/);
});

test('spawnCommand: на маке запускает программу как раньше', async () => {
  const child = spawnCommand('mac', process.execPath, ['-e', 'process.stdout.write(process.argv[1])', 'а & "б"'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  child.stdout?.on('data', chunk => (out += String(chunk)));
  await new Promise(resolve => child.on('close', resolve));
  assert.equal(out, 'а & "б"');
});

test('treeKill: на Windows — taskkill всего дерева, на маке — нет', () => {
  assert.deepEqual(treeKill('win', 4242), { bin: 'taskkill.exe', args: ['/pid', '4242', '/T', '/F'] });
  assert.equal(treeKill('mac', 4242), null);
});

test('openTarget: мак — /usr/bin/open, Windows — explorer.exe для ссылки, файла и rocketchat://', () => {
  const mac = openTarget('mac');
  assert.equal(mac.bin, '/usr/bin/open');
  assert.deepEqual(mac.args('/Users/test/видео.mov'), ['/Users/test/видео.mov']);
  assert.equal(mac.trustsExitCode, true);
  const win = openTarget('win');
  assert.equal(win.bin, 'explorer.exe');
  assert.deepEqual(win.args('https://example.com/a?b=1&c=2'), ['https://example.com/a?b=1&c=2']);
  assert.deepEqual(win.args('C:\\Users\\Тест Тестов\\Видео\\созвон.mp4'), ['C:\\Users\\Тест Тестов\\Видео\\созвон.mp4']);
  assert.deepEqual(win.args('rocketchat://room?host=chat.example.com&rid=abc'), ['rocketchat://room?host=chat.example.com&rid=abc']);
  assert.equal(win.trustsExitCode, false);
});

function fakeRun(stdout: string | Buffer, code = 0): { run: ProgramRun; calls: { bin: string; args: readonly string[] }[] } {
  const calls: { bin: string; args: readonly string[] }[] = [];
  return {
    calls,
    run: async (bin, args) => {
      calls.push({ bin, args });
      return { code, stdout: typeof stdout === 'string' ? Buffer.from(stdout) : stdout };
    },
  };
}

test('findProgram на Windows: where.exe, предпочтение .exe, затем .cmd', async () => {
  const npm = 'C:\\Users\\Тест Тестов\\AppData\\Roaming\\npm';
  const onlyCmd = fakeRun(`${npm}\\claude\r\n${npm}\\claude.cmd\r\n${npm}\\claude.ps1\r\n`);
  assert.equal(await findProgram('win', 'claude', onlyCmd.run), `${npm}\\claude.cmd`);
  assert.deepEqual(onlyCmd.calls, [{ bin: 'where.exe', args: ['claude'] }]);
  const withExe = fakeRun(`${npm}\\claude\r\n${npm}\\claude.cmd\r\nC:\\Users\\Тест Тестов\\.local\\bin\\claude.exe\r\nC:\\other\\claude.exe\r\n`);
  assert.equal(await findProgram('win', 'claude', withExe.run), 'C:\\Users\\Тест Тестов\\.local\\bin\\claude.exe');
  assert.equal(await findProgram('win', 'claude', fakeRun(`${npm}\\claude\r\n${npm}\\claude.ps1\r\n`).run), null);
  assert.equal(await findProgram('win', 'claude', fakeRun('INFO: Could not find files for the given pattern(s).\r\n', 1).run), null);
});

test('findProgram на Windows: вывод where.exe в кодировке консоли 866 читается', async () => {
  const path866 = Buffer.from([...Buffer.from('C:\\Users\\'), 0x92, 0xa5, 0xe1, 0xe2, ...Buffer.from('\\code.cmd\r\n')]);
  assert.equal(await findProgram('win', 'code.cmd', fakeRun(path866).run), 'C:\\Users\\Тест\\code.cmd');
});

test('findProgram на маке: command -v в login zsh, затем настоящий путь', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-find-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'code');
  await writeFile(bin, '');
  const found = fakeRun(`${bin}\n`);
  assert.equal(await findProgram('mac', 'code', found.run), await realpath(bin));
  assert.deepEqual(found.calls, [{ bin: '/bin/zsh', args: ['-lc', 'command -v "$1"', 'zsh', 'code'] }]);
  assert.equal(await findProgram('mac', 'code', fakeRun('code: aliased to x\n').run), null);
  assert.equal(await findProgram('mac', 'code', fakeRun('', 1).run), null);
});

test('EDITOR_BINS и команды редакторов по платформе: на маке прежние', () => {
  assert.deepEqual(EDITOR_BINS.mac, { jetbrains: 'webstorm', vscode: 'code', cursor: 'cursor' });
  assert.deepEqual(EDITOR_BINS.win, { jetbrains: 'webstorm64.exe', vscode: 'code.cmd', cursor: 'cursor.cmd' });
  assert.deepEqual(editorCommands('mac'), { jetbrains: ['webstorm', 'idea'], vscode: ['code'], cursor: ['cursor'] });
  assert.deepEqual(editorCommands('win'), { jetbrains: ['webstorm64.exe', 'idea64.exe'], vscode: ['code.cmd'], cursor: ['cursor.cmd'] });
});

test('пути приложения Rocket.Chat по платформе: на маке прежние', () => {
  assert.deepEqual(rocketChatAppPaths('mac', {}, '/Users/test'), ['/Applications/Rocket.Chat.app', '/Users/test/Applications/Rocket.Chat.app']);
  assert.deepEqual(rocketChatAppPaths('win', { LOCALAPPDATA: 'C:\\Users\\Тест Тестов\\AppData\\Local', ProgramFiles: 'D:\\Программы' }, 'C:\\Users\\Тест Тестов'), [
    'C:\\Users\\Тест Тестов\\AppData\\Local\\Programs\\Rocket.Chat\\Rocket.Chat.exe',
    'D:\\Программы\\Rocket.Chat\\Rocket.Chat.exe',
  ]);
  assert.deepEqual(rocketChatAppPaths('win', {}, 'C:\\Users\\Тест Тестов'), [
    'C:\\Users\\Тест Тестов\\AppData\\Local\\Programs\\Rocket.Chat\\Rocket.Chat.exe',
    'C:\\Program Files\\Rocket.Chat\\Rocket.Chat.exe',
  ]);
});
