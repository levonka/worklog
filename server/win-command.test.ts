import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { rocketChatAppPaths } from './chat-app.ts';
import { EDITOR_BINS } from './code-files.ts';
import { editorCommands } from './integrations.ts';
import { openTarget, winSystemBin } from './platform.ts';
import type { ProgramRun } from './win-command.ts';
import { cmdStart, commandFor, findOnPath, findProgram, spawnCommand, treeKill, winCommand } from './win-command.ts';
import { WIN_SKIP } from './win-skip.ts';

const CLAUDE_CMD = 'C:\\Users\\Тест Тестов\\AppData\\Roaming\\npm\\claude.cmd';
const FORBIDDEN = ['"', '%', '!', '^', '&', '|', '<', '>', '\r', '\n'];
const SYS = { SystemRoot: 'D:\\Win' };
const CMD = 'D:\\Win\\System32\\cmd.exe';

test('winSystemBin: системные программы Windows — только полным путём, ComSpec для cmd', () => {
  assert.equal(winSystemBin({}, 'cmd'), 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(winSystemBin(SYS, 'cmd'), CMD);
  assert.equal(winSystemBin({ ...SYS, ComSpec: 'E:\\Тест Тестов\\cmd.exe' }, 'cmd'), 'E:\\Тест Тестов\\cmd.exe');
  assert.equal(winSystemBin(SYS, 'taskkill'), 'D:\\Win\\System32\\taskkill.exe');
  assert.equal(winSystemBin(SYS, 'explorer'), 'D:\\Win\\explorer.exe');
  assert.equal(winSystemBin(SYS, 'powershell'), 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(winSystemBin({}, 'explorer'), 'C:\\Windows\\explorer.exe');
});

test('winCommand: .cmd с пробелом и кириллицей — одна закавыченная строка для cmd /s /c', () => {
  const command = winCommand(CLAUDE_CMD, ['--add-dir', 'C:\\Users\\Тест Тестов\\Мои документы', '-p'], SYS);
  assert.deepEqual(command, {
    file: CMD,
    args: ['/d', '/s', '/c', '""C:\\Users\\Тест Тестов\\AppData\\Roaming\\npm\\claude.cmd" "--add-dir" "C:\\Users\\Тест Тестов\\Мои документы" "-p""'],
    options: { windowsVerbatimArguments: true, shell: false },
  });
});

test('winCommand: .BAT тоже через cmd, пустой аргумент — пустые кавычки, обратная косая в конце удвоена', () => {
  const command = winCommand('C:\\tools\\run.BAT', ['--setting-sources', '', 'C:\\Тест Тестов\\'], SYS);
  assert.equal(command.file, CMD);
  assert.equal(command.args[3], '""C:\\tools\\run.BAT" "--setting-sources" "" "C:\\Тест Тестов\\\\""');
});

test('winCommand: точки и пробелы в конце имени не прячут .cmd от проверки', () => {
  assert.equal(winCommand('C:\\Тест\\claude.cmd. .', ['-p'], SYS).file, CMD);
  assert.throws(() => winCommand('C:\\Тест\\claude.CMD ', ['а&б'], SYS), /Недопустимый символ в аргументе для cmd/);
});

test('winCommand: каждый запретный символ в аргументе или пути — ошибка до запуска', () => {
  for (const char of FORBIDDEN) {
    assert.throws(() => winCommand(CLAUDE_CMD, [`а${char}б`], SYS), /Недопустимый символ в аргументе для cmd/, JSON.stringify(char));
    assert.throws(() => winCommand(`C:\\Тест${char}\\claude.cmd`, [], SYS), /Недопустимый символ в аргументе для cmd/, JSON.stringify(char));
  }
});

test('winCommand: .exe и имя без расширения — как есть, без cmd и без проверки символов', () => {
  const args = ['C:\\Users\\Тест Тестов\\видео.mp4', 'а&б "в" 100%'];
  assert.deepEqual(winCommand('C:\\Program Files\\Тест\\webstorm64.exe', args, SYS), { file: 'C:\\Program Files\\Тест\\webstorm64.exe', args, options: { shell: false } });
  assert.deepEqual(winCommand('where.exe', ['claude'], SYS), { file: 'where.exe', args: ['claude'], options: { shell: false } });
  assert.deepEqual(winCommand('claude', ['-p'], SYS), { file: 'claude', args: ['-p'], options: { shell: false } });
});

test('commandFor: на маке как есть, на Windows через winCommand и со скрытым окном', () => {
  assert.deepEqual(commandFor('mac', '/usr/local/bin/code', ['--goto', 'a b.ts:3'], { detached: true }, SYS), { file: '/usr/local/bin/code', args: ['--goto', 'a b.ts:3'], options: { detached: true } });
  const win = commandFor('win', 'code.cmd', ['--goto', 'C:\\Тест Тестов\\a.ts:3'], { detached: true, shell: true }, SYS);
  assert.deepEqual(win, {
    file: CMD,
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
  assert.deepEqual(treeKill('win', 4242, SYS), { bin: 'D:\\Win\\System32\\taskkill.exe', args: ['/pid', '4242', '/T', '/F'] });
  assert.equal(treeKill('mac', 4242, SYS), null);
});

test('openTarget: мак — /usr/bin/open, Windows — explorer.exe для ссылки, файла и rocketchat://', () => {
  const mac = openTarget('mac', SYS);
  assert.equal(mac.bin, '/usr/bin/open');
  assert.deepEqual(mac.args('/Users/test/видео.mov'), ['/Users/test/видео.mov']);
  assert.equal(mac.trustsExitCode, true);
  const win = openTarget('win', SYS);
  assert.equal(win.bin, 'D:\\Win\\explorer.exe');
  assert.deepEqual(win.args('https://example.com/a?b=1&c=2'), ['https://example.com/a?b=1&c=2']);
  assert.deepEqual(win.args('C:\\Users\\Тест Тестов\\Видео\\созвон.mp4'), ['C:\\Users\\Тест Тестов\\Видео\\созвон.mp4']);
  assert.deepEqual(win.args('rocketchat://room?host=chat.example.com&rid=abc'), ['rocketchat://room?host=chat.example.com&rid=abc']);
  assert.equal(win.trustsExitCode, false);
});

function fakeRun(stdout: string, code = 0): { run: ProgramRun; calls: { bin: string; args: readonly string[] }[] } {
  const calls: { bin: string; args: readonly string[] }[] = [];
  return {
    calls,
    run: async (bin, args) => {
      calls.push({ bin, args });
      return { code, stdout: Buffer.from(stdout) };
    },
  };
}

function files(...list: string[]): (file: string) => Promise<boolean> {
  return async file => list.includes(file);
}

const NPM = 'C:\\Users\\Тест Тестов\\AppData\\Roaming\\npm';
const LOCAL = 'C:\\Users\\Тест Тестов\\.local\\bin';

test('findOnPath: папки PATH с кириллицей и в кавычках, установка только .cmd', async () => {
  const env = { Path: `C:\\Windows\\System32;;"${NPM}";  ;${LOCAL}`, PATHEXT: '.COM;.EXE;.BAT;.CMD;.VBS;.JS' };
  assert.equal(await findOnPath('claude', env, files(`${NPM}\\claude`, `${NPM}\\claude.cmd`, `${NPM}\\claude.ps1`)), `${NPM}\\claude.cmd`);
  assert.equal(await findOnPath('claude', env, files(`${NPM}\\claude.cmd`, `${LOCAL}\\claude.exe`)), `${LOCAL}\\claude.exe`);
  assert.equal(await findOnPath('claude', env, files(`${NPM}\\claude`, `${NPM}\\claude.ps1`, `${NPM}\\claude.js`)), null);
  assert.equal(await findOnPath('code.cmd', { PATH: `"${LOCAL}"` }, files(`${LOCAL}\\code.cmd`)), `${LOCAL}\\code.cmd`);
  assert.equal(await findOnPath('code.cmd', { PATH: LOCAL }, files('code.cmd', `.\\code.cmd`)), null);
});

test('findOnPath: порядок PATHEXT, но .exe первым; нет PATHEXT — обычный набор', async () => {
  const both = files(`${NPM}\\run.bat`, `${NPM}\\run.cmd`);
  assert.equal(await findOnPath('run', { Path: NPM, PATHEXT: '.BAT;.CMD' }, both), `${NPM}\\run.bat`);
  assert.equal(await findOnPath('run', { Path: NPM, PATHEXT: '.CMD;.BAT' }, both), `${NPM}\\run.cmd`);
  assert.equal(await findOnPath('run', { Path: NPM, PATHEXT: '.CMD;.BAT;.EXE' }, files(`${NPM}\\run.cmd`, `${LOCAL}\\run.exe`)), `${NPM}\\run.cmd`);
  assert.equal(await findOnPath('run', { Path: `${NPM};${LOCAL}`, PATHEXT: '.CMD;.BAT;.EXE' }, files(`${NPM}\\run.cmd`, `${LOCAL}\\run.exe`)), `${LOCAL}\\run.exe`);
  assert.equal(await findOnPath('run', { Path: NPM, PATHEXT: '.BAT' }, files(`${NPM}\\run.cmd`)), null);
  assert.equal(await findOnPath('run', { Path: NPM }, files(`${NPM}\\run.cmd`)), `${NPM}\\run.cmd`);
  assert.equal(await findOnPath('run', {}, files(`${NPM}\\run.cmd`)), null);
});

test('findProgram на Windows: поиск по PATH без запуска программ', async () => {
  let ran = 0;
  const run: ProgramRun = async () => {
    ran += 1;
    return { code: 0, stdout: Buffer.alloc(0) };
  };
  assert.equal(await findProgram('win', 'claude', { run, env: { Path: NPM }, isFile: files(`${NPM}\\claude.cmd`) }), `${NPM}\\claude.cmd`);
  assert.equal(ran, 0);
});

test('findProgram на маке: command -v в login zsh, затем настоящий путь', { skip: WIN_SKIP && 'command -v в zsh и абсолютные пути с «/», на Windows их нет' }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-find-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'code');
  await writeFile(bin, '');
  const found = fakeRun(`${bin}\n`);
  assert.equal(await findProgram('mac', 'code', { run: found.run }), await realpath(bin));
  assert.deepEqual(found.calls, [{ bin: '/bin/zsh', args: ['-lc', 'command -v "$1"', 'zsh', 'code'] }]);
  assert.equal(await findProgram('mac', 'code', { run: fakeRun('code: aliased to x\n').run }), null);
  assert.equal(await findProgram('mac', 'code', { run: fakeRun('', 1).run }), null);
});

test('EDITOR_BINS и команды редакторов по платформе: на маке прежние', () => {
  assert.deepEqual(EDITOR_BINS.mac, { jetbrains: 'webstorm', vscode: 'code', cursor: 'cursor' });
  assert.deepEqual(EDITOR_BINS.win, { jetbrains: 'webstorm64.exe', vscode: 'code.cmd', cursor: 'cursor.cmd' });
  assert.deepEqual(editorCommands('mac'), { jetbrains: ['webstorm', 'idea'], vscode: ['code'], cursor: ['cursor'] });
  assert.deepEqual(editorCommands('win'), { jetbrains: ['webstorm64.exe', 'webstorm.cmd', 'idea64.exe', 'idea.cmd'], vscode: ['code.cmd'], cursor: ['cursor.cmd'] });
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

test('cmdStart: start открывает программу в папке, каждая часть в кавычках и проверена', () => {
  assert.deepEqual(cmdStart(CMD, 'C:\\Users\\Тест Тестов\\D’Angelo', 'C:\\Windows\\powershell.exe', ['-File', 'C:\\Тест\\r1.ps1']), {
    file: CMD,
    args: ['/d', '/s', '/c', '"start "" /D "C:\\Users\\Тест Тестов\\D’Angelo" "C:\\Windows\\powershell.exe" "-File" "C:\\Тест\\r1.ps1""'],
    options: { windowsVerbatimArguments: true, shell: false },
  });
  for (const char of ['"', '%', '!', '^', '&', '|', '<', '>', '\r', '\n']) {
    assert.throws(() => cmdStart(CMD, `C:\\а${char}б`, 'C:\\p.exe', []), /Недопустимый символ в аргументе для cmd/, JSON.stringify(char));
    assert.throws(() => cmdStart(CMD, 'C:\\а', 'C:\\p.exe', [`а${char}б`]), /Недопустимый символ в аргументе для cmd/, JSON.stringify(char));
  }
});
