import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeCurrent } from '../server/content-dir.ts';
import { programPaths } from '../server/install-mode.ts';
import { formatBashWrapper, formatPointer } from '../server/program-links.ts';
import { NOT_REAL_WINDOWS, REAL_WINDOWS } from '../server/win-skip.ts';

const VERSION = '2026.01.01';

/** what cli/worklog.ts of the fake program does: its arguments as JSON; `exit7` ends with code 7, `env` prints what worklog.exe set */
const SCRIPT = [
  'const args = process.argv.slice(2);',
  "if (args[0] === 'exit7') process.exit(7);",
  "if (args[0] === 'env') process.stdout.write(JSON.stringify([process.env.WORKLOG_INSTALL_MODE, process.env.WORKLOG_HOME]));",
  'else process.stdout.write(JSON.stringify(process.argv.slice(2)));',
  '',
].join('\n');

interface Shim {
  exe: string;
  home: string;
}

/** the built worklog.exe from WORKLOG_TEST_SHIM beside a pointer to a program folder of a user with a space and Cyrillic, on this Node */
async function shim(t: TestContext): Promise<Shim> {
  const built = process.env.WORKLOG_TEST_SHIM ?? '';
  assert.notEqual(built, '', 'нужен WORKLOG_TEST_SHIM — путь к собранному worklog.exe');
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), 'worklog-exe-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'Тест Тестов', 'Worklog');
  await mkdir(path.join(home, 'app', VERSION, 'cli'), { recursive: true });
  await writeFile(path.join(home, 'app', VERSION, 'cli', 'worklog.ts'), SCRIPT);
  await writeCurrent(programPaths(home), VERSION);
  const bin = path.join(dir, 'папка команды');
  await mkdir(bin);
  const exe = path.join(bin, 'worklog.exe');
  await copyFile(built, exe);
  await writeFile(path.join(bin, 'worklog-program.txt'), formatPointer(home, process.execPath));
  return { exe, home };
}

/** worklog.exe started straight, no shell: Node quotes the arguments by the rules CommandLineToArgvW splits them back */
function run(exe: string, args: readonly string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    execFile(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 60_000 }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : null, stdout, stderr });
    });
  });
}

test('настоящий worklog.exe: аргументы с кавычками, &, %PATH%, !, обратной чертой в конце, пустые, кириллица и символ вне BMP доходят до cli/worklog.ts как есть', { skip: !REAL_WINDOWS && NOT_REAL_WINDOWS }, async t => {
  const { exe } = await shim(t);
  const args = ['todo', 'a b', 'say "hi"', '"', '""', 'a&b', '&', '%PATH%', '!x!', '^|<>', 'trail\\', 'C:\\dir with space\\', '\\\\server\\"q', '', ' ', '  края  ', 'кириллица ✓', 'смайл 😀', 'a\tb'];
  const result = await run(exe, args);
  assert.doesNotMatch(result.stderr, /Worklog:/);
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), args);
});

test('настоящий worklog.exe: код выхода Node возвращается, Node получает режим программы и папку из указателя', { skip: !REAL_WINDOWS && NOT_REAL_WINDOWS }, async t => {
  const { exe, home } = await shim(t);
  assert.equal((await run(exe, ['exit7', 'x'])).code, 7);
  const env = await run(exe, ['env']);
  assert.equal(env.code, 0);
  assert.deepEqual(JSON.parse(env.stdout), ['program', home]);
});

/** Git Bash of Git for Windows; plain `bash` on PATH may be WSL's */
const GIT_BASH = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe');

test('настоящий worklog.exe из Git Bash через обёртку worklog: аргументы с / в начале и --x=/y доходят как есть', { skip: !REAL_WINDOWS && NOT_REAL_WINDOWS }, async t => {
  if (!existsSync(GIT_BASH)) {
    t.skip(`нет ${GIT_BASH}`);
    return;
  }
  const { exe, home } = await shim(t);
  const wrapper = path.join(path.dirname(exe), 'worklog');
  await writeFile(wrapper, formatBashWrapper(home));
  const args = ['todo', '/api проверить', '--x=/y', '/c/Users', 'a b', 'кириллица'];
  // as a skill calls it: a forward-slash path, the way bash reaches ~/.local/bin/worklog
  const result = await run(GIT_BASH, ['-c', 'exec "$0" "$@"', wrapper.replaceAll('\\', '/'), ...args]);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), args);
  const straight = await run(GIT_BASH, ['-c', 'exec "$0" "$@"', exe.replaceAll('\\', '/'), ...args]);
  t.diagnostic(`worklog.exe без обёртки получил: ${straight.stdout}`);
});
