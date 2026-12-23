import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Profile } from '../shared/model.ts';
import { TEST_PROFILE } from '../shared/test-profile.ts';
import { initDataRepo } from './data-git.ts';
import { takeSnapshot } from './data-snapshot.ts';
import type { Check, CheckId, DoctorConfig, DoctorMachine, DoctorProbes } from './doctor.ts';
import { CHECK_IDS, defaultMachine, formatChecks, runDoctor, worklogHealth } from './doctor.ts';
import { secretStore } from './secrets.ts';
import { launcherSourceHash } from './app-bundle.ts';
import { formatBashWrapper } from './program-links.ts';
import type { JiraRequest } from './jira.ts';

const { jira: _jira, ...NO_JIRA } = TEST_PROFILE;

interface Rig {
  machine: DoctorMachine;
  config: DoctorConfig;
  probes: DoctorProbes;
  root: string;
  /** Info.plist of Worklog.app as plutil reads it; empty: no app */
  plist: Map<string, string>;
}

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-doctor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function executable(file: string): Promise<string> {
  await writeFile(file, '#!/bin/sh\n');
  await chmod(file, 0o755);
  return file;
}

/** a machine where everything is in place; the profile has no Jira unless given one */
async function rig(t: TestContext, profile: Profile | null = NO_JIRA): Promise<Rig> {
  const dir = await tempDir(t);
  const root = path.join(dir, 'worklog');
  await mkdir(path.join(root, 'skills', 'worklog-update'), { recursive: true });
  await mkdir(path.join(root, 'bin'));
  await executable(path.join(root, 'bin', 'worklog'));
  await mkdir(path.join(root, 'web', 'dist', 'web', 'browser'), { recursive: true });
  await writeFile(path.join(root, 'web', 'dist', 'web', 'browser', 'index.html'), '');
  const skillsDir = path.join(dir, 'skills');
  await mkdir(skillsDir);
  await symlink(path.join(root, 'skills', 'worklog-update'), path.join(skillsDir, 'worklog-update'));
  const binDir = path.join(dir, 'bin');
  await mkdir(binDir);
  await symlink(path.join(root, 'bin', 'worklog'), path.join(binDir, 'worklog'));
  for (const app of ['Chrome.app', 'Warp.app', 'iTerm.app', 'Terminal.app', 'chrome-profile']) await mkdir(path.join(dir, app));
  const envFile = path.join(dir, 'env');
  await writeFile(envFile, 'WORKLOG_TERMINAL=warp\n');
  const profilePath = path.join(dir, 'profile.json');
  if (profile !== null) await writeFile(profilePath, JSON.stringify(profile));
  const dataDir = path.join(dir, 'data');
  await initDataRepo(dataDir);
  await mkdir(path.join(root, 'launcher'));
  await writeFile(path.join(root, 'launcher', 'Worklog.swift'), 'import AppKit\n');
  const plist = new Map([
    ['CFBundleIdentifier', 'local.worklog.app'],
    ['WorklogRoot', await realpath(root)],
    ['WorklogSourceHash', await launcherSourceHash(await realpath(root))],
  ]);
  return {
    root,
    plist,
    machine: {
      platform: 'darwin',
      nodeVersion: '24.3.0',
      execPath: '/usr/local/bin/node',
      rootDir: root,
      envFile,
      skillsDirs: { claude: skillsDir, codex: path.join(dir, 'agent-skills') },
      codexConfig: path.join(dir, 'codex-config.toml'),
      binDir,
      appDir: path.join(dir, 'Applications', 'Worklog.app'),
      apps: { chrome: [path.join(dir, 'Chrome.app')], terminals: { warp: path.join(dir, 'Warp.app'), iterm: path.join(dir, 'iTerm.app'), terminal: path.join(dir, 'Terminal.app') } },
    },
    config: {
      dataDir,
      codeRoot: dir,
      chromeDir: path.join(dir, 'chrome-profile'),
      linksBrowser: 'chrome',
      agents: { main: 'claude', bins: { claude: await executable(path.join(dir, 'claude')) } },
      editor: { name: 'jetbrains', bin: await executable(path.join(dir, 'webstorm')) },
      terminal: 'warp',
      port: 1,
      profilePath,
      profileSource: 'https://git.example.com/team/docs/-/blob/main/profile.json',
      jiraOn: true,
      jiraFiles: { p12Path: path.join(dir, 'jira.p12'), caPath: path.join(dir, 'jira-ca.crt'), keychainService: 'test-p12', tokenService: 'test-token' },
      transcribe: { whisperBin: undefined, model: undefined, lang: 'auto', ffmpegBin: 'ffmpeg', tmpDir: dir },
    },
    probes: {
      run: async (bin, args) => {
        if (bin !== 'plutil') return { code: 0, stdout: bin === 'swiftc' ? 'Apple Swift version 6.3.1\n' : 'git version 2.50.0\n', stderr: '' };
        const value = plist.get(args[1] ?? '');
        return value === undefined ? { code: 1, stdout: '', stderr: 'нет файла' } : { code: 0, stdout: `${value}\n`, stderr: '' };
      },
      readPassword: async () => null,
      secretsPlatform: 'mac',
      jiraRequest: async () => ({ status: 200, body: '{"name":"jdoe"}' }),
      health: async () => 'free',
    },
  };
}

const MAC_ONLY: readonly CheckId[] = ['macos', 'swiftc', 'app'];

function byId(checks: readonly Check[], id: CheckId): Check {
  const found = checks.find(item => item.id === id);
  assert.ok(found, id);
  return found;
}

function keychain(items: Record<string, string>) {
  return async (service: string): Promise<string | null> => (Object.hasOwn(items, service) ? items[service] : null);
}

test('doctor passes on a complete setup', async t => {
  const { machine, config, probes } = await rig(t);
  const checks = await runDoctor(machine, config, probes);
  assert.deepEqual(checks.filter(item => item.status === 'fail' || item.status === 'warn'), []);
  for (const id of ['p12', 'token', 'jira'] as const) assert.equal(byId(checks, id).status, 'skip');
  assert.equal(byId(checks, 'port').detail, '1 свободен');
});

test('doctor reports a broken env and still checks the machine', async t => {
  const { machine, probes } = await rig(t);
  const checks = await runDoctor(machine, 'Некорректное значение WORKLOG_TERMINAL: termnal (warp, iterm, terminal)', probes);
  assert.equal(byId(checks, 'env').status, 'fail');
  assert.match(byId(checks, 'env').detail, /WORKLOG_TERMINAL: termnal/);
  for (const id of ['macos', 'node', 'git'] as const) assert.equal(byId(checks, id).status, 'ok');
  assert.equal(byId(checks, 'data').status, 'skip');
  assert.equal(checks.length, 22);
});

test('doctor wants full paths to claude and the editor', async t => {
  const { machine, config, probes } = await rig(t);
  const checks = await runDoctor(machine, { ...config, agents: { main: 'claude', bins: { claude: 'claude' } }, editor: { name: 'vscode', bin: '/nowhere/code' } }, probes);
  assert.equal(byId(checks, 'agents').status, 'fail');
  assert.equal(byId(checks, 'agents').fix, 'worklog config set WORKLOG_CLAUDE_BIN "$(command -v claude)"');
  assert.equal(byId(checks, 'editor').fix, 'worklog config set WORKLOG_EDITOR_BIN "$(command -v code)"');
});

test('doctor skips the editor when the colleague has none', async t => {
  const { machine, config, probes } = await rig(t);
  const editor = byId(await runDoctor(machine, { ...config, editor: null }, probes), 'editor');
  assert.equal(editor.status, 'skip');
  assert.equal(editor.detail, 'редактор не выбран — страница «Интеграции» в окне Worklog');
});

test('doctor skips Jira that is put off and never asks it', async t => {
  const { machine, config, probes } = await rig(t, TEST_PROFILE);
  let asked = 0;
  probes.jiraRequest = async () => {
    asked++;
    return { status: 200, body: '{"name":"jdoe"}' };
  };
  const checks = await runDoctor(machine, { ...config, jiraOn: false }, probes);
  for (const id of ['p12', 'token', 'jira'] as const) {
    assert.equal(byId(checks, id).status, 'skip');
    assert.equal(byId(checks, id).detail, 'Jira не подключена — страница «Интеграции» в окне Worklog');
  }
  assert.equal(asked, 0);
});

test('doctor tells a foreign skill from a missing one', async t => {
  const { machine, config, probes, root } = await rig(t);
  await mkdir(path.join(root, 'skills', 'worklog-chrome-tabs'));
  const missing = byId(await runDoctor(machine, config, probes), 'skills');
  assert.equal(missing.status, 'fail');
  assert.match(missing.detail, /не установлены: .*skills\/worklog-chrome-tabs/);
  assert.match(missing.fix ?? '', /npm run skills/);

  await mkdir(path.join(machine.skillsDirs.claude, 'worklog-chrome-tabs'));
  const foreign = byId(await runDoctor(machine, config, probes), 'skills');
  assert.match(foreign.detail, /не из этого клона: .*worklog-chrome-tabs/);
  assert.match(foreign.fix ?? '', /спроси коллегу/);
});

test('doctor warns when data lives in the code repo', async t => {
  const { machine, config, probes } = await rig(t);
  const code = path.join(path.dirname(config.dataDir), 'code');
  await mkdir(path.join(code, 'data'), { recursive: true });
  await writeFile(path.join(code, 'data', 'todos.json'), '[]');
  execFileSync('git', ['init', '--quiet', code]);
  execFileSync('git', ['-C', code, 'add', '-A']);
  execFileSync('git', ['-C', code, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '--quiet', '-m', 'код']);
  const data = byId(await runDoctor(machine, { ...config, dataDir: path.join(code, 'data') }, probes), 'data');
  assert.equal(data.status, 'warn');
  assert.match(data.detail, /в git кода/);

  const missing = byId(await runDoctor(machine, { ...config, dataDir: path.join(code, 'nothing') }, probes), 'data');
  assert.equal(missing.status, 'fail');
  assert.equal(missing.fix, 'worklog data init');
});

test('doctor в программе: снимки данных копиями, git не нужен', async t => {
  const { machine, config, probes } = await rig(t);
  const dataDir = path.join(path.dirname(config.dataDir), 'program-data');
  const snapshotsDir = path.join(path.dirname(config.dataDir), 'program-snapshots');
  await mkdir(dataDir);
  await writeFile(path.join(dataDir, 'todos.json'), '[]');
  const program: DoctorConfig = { ...config, dataDir, installMode: 'program', snapshotsDir, programHome: path.dirname(config.dataDir) };

  const none = byId(await runDoctor(machine, program, probes), 'data');
  assert.equal(none.status, 'warn');
  assert.match(none.detail, /снимков данных ещё нет/);
  assert.equal(none.fix, undefined);

  await takeSnapshot(dataDir, snapshotsDir, new Date('2026-12-19T09:00:00'));
  await takeSnapshot(dataDir, snapshotsDir, new Date('2026-12-20T10:30:00'));
  const ok = byId(await runDoctor(machine, program, probes), 'data');
  assert.equal(ok.status, 'ok');
  assert.match(ok.detail, /снимков: 2, последний 2026-12-20 10:30/);

  await writeFile(path.join(dataDir, 'todos.json'), '{');
  assert.equal(byId(await runDoctor(machine, program, probes), 'data').status, 'fail');

  await writeFile(path.join(dataDir, 'todos.json'), '[]');
  const notAFolder = path.join(path.dirname(dataDir), 'snapshots-file');
  await writeFile(notAFolder, '');
  const unreadable = byId(await runDoctor(machine, { ...program, snapshotsDir: notAFolder }, probes), 'data');
  assert.equal(unreadable.status, 'fail');
  assert.match(unreadable.detail, /снимки данных не читаются/);
});

test('doctor в программе без git: git и папка проекта — предупреждения, в клоне — ошибки', async t => {
  const { machine, config, probes } = await rig(t);
  const noGit: DoctorProbes = { ...probes, run: async (bin, args, cwd) => (bin === 'git' ? { code: 1, stdout: '', stderr: 'spawn git ENOENT' } : probes.run(bin, args, cwd)) };
  const program: DoctorConfig = { ...config, installMode: 'program', snapshotsDir: path.join(path.dirname(config.dataDir), 'snapshots'), programHome: path.dirname(config.dataDir) };

  const checks = await runDoctor(machine, program, noGit);
  assert.deepEqual(byId(checks, 'git'), { id: 'git', status: 'warn', detail: 'git не найден: без него нет веток задач и поручений агенту в рабочей копии', fix: 'xcode-select --install' });
  const codeRoot = byId(checks, 'code-root');
  assert.equal(codeRoot.status, 'warn');
  assert.match(codeRoot.detail, /без git не проверить/);

  const win = byId(await runDoctor(machine, program, { ...noGit, secretsPlatform: 'win' }), 'git');
  assert.equal(win.status, 'warn');
  assert.match(win.fix ?? '', /Git for Windows/);

  const unset = byId(await runDoctor(machine, { ...program, codeRoot: undefined }, noGit), 'code-root');
  assert.equal(unset.status, 'fail');

  const clone = await runDoctor(machine, config, noGit);
  assert.equal(byId(clone, 'git').status, 'fail');
  assert.equal(byId(clone, 'code-root').status, 'fail');
});

test('doctor в программе на маке без инструментов разработчика не запускает git: он открыл бы окно установки', async t => {
  const { machine, config, probes } = await rig(t);
  const program: DoctorConfig = { ...config, installMode: 'program', snapshotsDir: path.join(path.dirname(config.dataDir), 'snapshots'), programHome: path.dirname(config.dataDir) };
  const runs: string[] = [];
  const withTools = (git: string, xcodeSelect: number): DoctorProbes => ({
    ...probes,
    gitOnPath: async () => git,
    run: async (bin, args, cwd) => {
      runs.push(bin);
      return bin === '/usr/bin/xcode-select' ? { code: xcodeSelect, stdout: '', stderr: '' } : probes.run(bin, args, cwd);
    },
  });

  const checks = await runDoctor(machine, program, withTools('/usr/bin/git', 2));
  assert.deepEqual(byId(checks, 'git'), { id: 'git', status: 'warn', detail: 'git не найден: без него нет веток задач и поручений агенту в рабочей копии', fix: 'xcode-select --install' });
  assert.equal(byId(checks, 'code-root').status, 'warn');
  assert.ok(!runs.includes('git'));

  runs.length = 0;
  assert.equal(byId(await runDoctor(machine, program, withTools('/opt/homebrew/bin/git', 2)), 'git').status, 'ok');
  assert.ok(!runs.includes('/usr/bin/xcode-select'));

  assert.equal(byId(await runDoctor(machine, program, withTools('/usr/bin/git', 0)), 'git').status, 'ok');

  runs.length = 0;
  assert.equal(byId(await runDoctor(machine, config, withTools('/usr/bin/git', 2)), 'git').status, 'ok');
  assert.ok(!runs.includes('/usr/bin/xcode-select'));
});

test('doctor flags unknown env names', async t => {
  const { machine, config, probes } = await rig(t);
  await writeFile(machine.envFile, 'WORKLOG_TERMNAL=warp\n');
  const env = byId(await runDoctor(machine, config, probes), 'env');
  assert.equal(env.status, 'warn');
  assert.match(env.detail, /WORKLOG_TERMNAL/);
});

test('doctor reports the profile: missing, without a source, broken', async t => {
  const { machine, config, probes } = await rig(t, null);
  assert.equal(byId(await runDoctor(machine, config, probes), 'profile').status, 'warn');
  await writeFile(config.profilePath, JSON.stringify(NO_JIRA));
  const uploaded = byId(await runDoctor(machine, { ...config, profileSource: undefined }, probes), 'profile');
  assert.deepEqual([uploaded.status, uploaded.detail], ['ok', 'версия 1, источник не записан: новый профиль — файлом в «Настройках» окна']);
  await writeFile(config.profilePath, '{');
  assert.equal(byId(await runDoctor(machine, config, probes), 'profile').status, 'fail');
});

test('doctor does not blame Jira when the profile cannot be read', async t => {
  const { machine, config, probes } = await rig(t, TEST_PROFILE);
  await writeFile(config.profilePath, '{');
  const checks = await runDoctor(machine, config, probes);
  for (const id of ['p12', 'token', 'jira'] as const) {
    assert.deepEqual(byId(checks, id), { id, status: 'skip', detail: 'профиль не прочитан — см. строку profile' });
  }
});

test('doctor tells a hung Worklog of this clone from another program on the port', async t => {
  const { machine, config, probes } = await rig(t);
  const git = probes.run;
  let command = '';
  probes.health = async () => 'other';
  probes.run = async (bin, args, cwd) => {
    if (bin === 'lsof' && args.includes('-sTCP:LISTEN')) return { code: 0, stdout: '4242\n', stderr: '' };
    if (bin === 'lsof' && args.includes('cwd')) return { code: 0, stdout: `p4242\nfcwd\nn${machine.rootDir}\n`, stderr: '' };
    if (bin === 'ps') return { code: 0, stdout: `${command}\n`, stderr: '' };
    return git(bin, args, cwd);
  };
  const port = async () => byId(await runDoctor(machine, config, probes), 'port');

  command = `/usr/local/bin/node ${path.join(machine.rootDir, 'server', 'main.ts')}`;
  assert.deepEqual(await port(), { id: 'port', status: 'fail', detail: 'на порту 1 завис Worklog', fix: 'kill 4242' });
  command = '/usr/local/bin/node server/main.ts';
  assert.equal((await port()).fix, 'kill 4242');
  command = '/usr/local/bin/node /elsewhere/worklog/server/main.ts';
  assert.match((await port()).detail, /занят другой программой/);
  command = '/usr/local/bin/python3 -m http.server 1';
  assert.match((await port()).detail, /занят другой программой/);
});

test('formatChecks marks each status and the fix', () => {
  const text = formatChecks([
    { id: 'node', status: 'ok', detail: '24.3.0' },
    { id: 'env', status: 'warn', detail: 'нет файла', fix: 'worklog config set' },
    { id: 'data', status: 'fail', detail: 'нет git', fix: 'worklog data init' },
    { id: 'jira', status: 'skip', detail: 'в профиле нет Jira', fix: 'не показывать' },
  ]);
  assert.equal(text, '✓ node: 24.3.0\n! env: нет файла\n    → worklog config set\n✗ data: нет git\n    → worklog data init\n– jira: в профиле нет Jira\nОшибок: 1');
  assert.equal(formatChecks([{ id: 'node', status: 'ok', detail: '24' }]).split('\n').at(-1), 'Всё в порядке');
});

test('doctor checks the certificate file, its rights and its password', async t => {
  const { machine, config, probes } = await rig(t, TEST_PROFILE);
  const p12 = () => runDoctor(machine, config, probes).then(checks => byId(checks, 'p12'));
  assert.match((await p12()).detail, /нет сертификата/);
  await writeFile(config.jiraFiles.p12Path, 'not a real certificate', { mode: 0o644 });
  await chmod(config.jiraFiles.p12Path, 0o644);
  assert.equal((await p12()).fix, `chmod 600 '${config.jiraFiles.p12Path}'`);
  await chmod(config.jiraFiles.p12Path, 0o600);
  assert.match((await p12()).detail, /нет пароля от сертификата/);
  probes.readPassword = keychain({ 'test-p12': 'pass' });
  const unreadable = await p12();
  assert.equal(unreadable.status, 'fail');
  assert.match(unreadable.detail, /не открыва/);

  await writeFile(config.profilePath, JSON.stringify({ ...TEST_PROFILE, jira: { ...TEST_PROFILE.jira, clientCert: false } }));
  assert.equal((await p12()).status, 'skip');
});

test('doctor runs the Jira check only after the certificate and the token', async t => {
  const { machine, config, probes } = await rig(t, { ...TEST_PROFILE, jira: { url: 'https://jira.example.com', clientCert: false, stages: {} } });
  let asked = 0;
  probes.jiraRequest = async () => {
    asked++;
    return { status: 200, body: '{"name":"jdoe"}' };
  };
  const noToken = await runDoctor(machine, config, probes);
  assert.equal(byId(noToken, 'token').status, 'fail');
  assert.equal(byId(noToken, 'jira').status, 'skip');
  assert.equal(asked, 0);

  probes.readPassword = keychain({ 'test-token': 'secret' });
  const jira = byId(await runDoctor(machine, config, probes), 'jira');
  assert.deepEqual(jira, { id: 'jira', status: 'ok', detail: 'отвечает, пользователь jdoe' });

  probes.jiraRequest = async () => {
    throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
  };
  assert.match(byId(await runDoctor(machine, config, probes), 'jira').fix ?? '', /VPN/);
});

test('doctor на Windows называет Диспетчер учётных данных', async t => {
  const { machine, config, probes } = await rig(t, { ...TEST_PROFILE, jira: { url: 'https://jira.example.com', clientCert: false, stages: {} } });
  probes.secretsPlatform = 'win';
  assert.equal(byId(await runDoctor(machine, config, probes), 'token').detail, 'нет токена в Диспетчере учётных данных Windows (test-token)');
  probes.readPassword = keychain({ 'test-token': 'secret' });
  assert.equal(byId(await runDoctor(machine, config, probes), 'token').detail, 'в Диспетчере учётных данных Windows (test-token)');
});

test('doctor на Windows без программы секретов: строки с причиной, остальные проверки на месте', async t => {
  const { machine, config, probes } = await rig(t, TEST_PROFILE);
  await writeFile(config.jiraFiles.p12Path, 'not a real certificate', { mode: 0o600 });
  const store = secretStore('win', { securityBin: path.join(config.dataDir, 'no-security'), secretsBin: '' });
  probes.secretsPlatform = 'win';
  probes.readPassword = service => store.read(service);
  const checks = await runDoctor(machine, config, probes);
  assert.deepEqual(checks.map(item => item.id).toSorted(), CHECK_IDS.filter(id => !MAC_ONLY.includes(id)).toSorted());
  for (const id of ['p12', 'token'] as const) assert.deepEqual([byId(checks, id).status, byId(checks, id).detail], ['fail', 'Не найдена программа секретов Worklog (WORKLOG_SECRETS_BIN)']);
  assert.equal(byId(checks, 'jira').status, 'skip');
});

test('doctor never prints secrets', async t => {
  const { machine, config, probes } = await rig(t, { ...TEST_PROFILE, jira: { url: 'https://jira.example.com', clientCert: false, stages: {} } });
  probes.readPassword = keychain({ 'test-token': 'SECRET-TOKEN-1', 'test-p12': 'SECRET-PASS-1' });
  const unauthorized: JiraRequest = async () => ({ status: 401, body: 'SECRET-TOKEN-1 rejected' });
  probes.jiraRequest = unauthorized;
  const withoutCert = await runDoctor(machine, config, probes);
  assert.equal(byId(withoutCert, 'jira').status, 'fail');

  await writeFile(config.profilePath, JSON.stringify(TEST_PROFILE));
  await writeFile(config.jiraFiles.p12Path, 'not a real certificate', { mode: 0o600 });
  const withCert = await runDoctor(machine, config, probes);
  for (const checks of [withoutCert, withCert]) {
    for (const text of [formatChecks(checks), JSON.stringify(checks)]) {
      assert.equal(text.includes('SECRET-TOKEN-1'), false);
      assert.equal(text.includes('SECRET-PASS-1'), false);
    }
  }
});

test('worklogHealth tells free, Worklog and a stranger apart', async t => {
  const serve = async (body: string): Promise<number> => {
    const server = http.createServer((_req, res) => res.end(body));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const address: AddressInfo | string | null = server.address();
    assert.ok(address !== null && typeof address !== 'string');
    return address.port;
  };
  const worklog = await serve('{"ok":true,"clients":0}');
  const stranger = await serve('hello');
  const free = await new Promise<number>(resolve => {
    const probe = http.createServer().listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => resolve(address !== null && typeof address !== 'string' ? address.port : 0));
    });
  });
  assert.equal(await worklogHealth(worklog), 'worklog');
  assert.equal(await worklogHealth(stranger), 'other');
  assert.equal(await worklogHealth(free), 'free');
});

test('doctor checks the main agent and the second one', async t => {
  const { machine, config, probes } = await rig(t);
  const codex = await executable(path.join(path.dirname(config.dataDir), 'codex'));
  const both = { ...config, agents: { main: 'codex' as const, bins: { claude: config.agents.bins.claude, codex } } };
  await mkdir(machine.skillsDirs.codex, { recursive: true });
  await symlink(path.join(machine.rootDir, 'skills', 'worklog-update'), path.join(machine.skillsDirs.codex, 'worklog-update'));
  const checks = await runDoctor(machine, both, probes);
  assert.deepEqual(byId(checks, 'agents'), { id: 'agents', status: 'ok', detail: 'codex (основной), claude' });
  assert.equal(byId(checks, 'skills').status, 'ok');

  const broken = await runDoctor(machine, { ...both, agents: { main: 'claude', bins: { claude: config.agents.bins.claude, codex: '/nowhere/codex' } } }, probes);
  assert.equal(byId(broken, 'agents').fix, 'worklog config set WORKLOG_CODEX_BIN "$(command -v codex)"');
});

test('doctor wants a path for the chosen agent', async t => {
  const { machine, config, probes } = await rig(t);
  const agents = byId(await runDoctor(machine, { ...config, agents: { main: 'codex', bins: config.agents.bins } }, probes), 'agents');
  assert.equal(agents.detail, 'нет пути к codex');
});

test('doctor checks skills in each agent\'s folder', async t => {
  const { machine, config, probes } = await rig(t);
  const codex = await executable(path.join(path.dirname(config.dataDir), 'codex'));
  const skills = byId(await runDoctor(machine, { ...config, agents: { main: 'claude', bins: { ...config.agents.bins, codex } } }, probes), 'skills');
  assert.equal(skills.status, 'fail');
  assert.match(skills.detail, /agent-skills\/worklog-update/);
});

test('doctor warns when Codex cannot write the data', async t => {
  const { machine, config, probes } = await rig(t);
  assert.equal(byId(await runDoctor(machine, config, probes), 'codex-data').status, 'skip');
  const codex = await executable(path.join(path.dirname(config.dataDir), 'codex'));
  const withCodex = { ...config, agents: { main: 'claude' as const, bins: { ...config.agents.bins, codex } } };
  assert.equal(byId(await runDoctor(machine, withCodex, probes), 'codex-data').status, 'warn');
  await writeFile(machine.codexConfig, `model = "x"\n\n[sandbox_workspace_write]\nwritable_roots = [${JSON.stringify(config.dataDir)}]\n`);
  assert.equal(byId(await runDoctor(machine, withCodex, probes), 'codex-data').status, 'ok');
});

test('doctor refuses an agent path that dies with the shell', async t => {
  const { machine, config, probes } = await rig(t);
  const shellDir = path.join(path.dirname(config.dataDir), 'fnm_multishells', '123_456', 'bin');
  await mkdir(shellDir, { recursive: true });
  const codex = await executable(path.join(shellDir, 'codex'));
  const agents = byId(await runDoctor(machine, { ...config, agents: { main: 'codex', bins: { codex } } }, probes), 'agents');
  assert.equal(agents.status, 'fail');
  assert.equal(agents.fix, 'worklog config set WORKLOG_CODEX_BIN "$(realpath "$(command -v codex)")"');
});

test('doctor: transcription is skipped until set, half set or broken fails, complete passes', async t => {
  const { machine, config, probes } = await rig(t);
  const off = byId(await runDoctor(machine, config, probes), 'transcribe');
  assert.deepEqual([off.status, off.detail], ['skip', 'расшифровка не подключена — страница «Интеграции» в окне Worklog']);
  const dir = path.dirname(config.dataDir);
  const whisper = await executable(path.join(dir, 'whisper-cli'));
  const model = path.join(dir, 'ggml-small.bin');
  const half = byId(await runDoctor(machine, { ...config, transcribe: { ...config.transcribe, whisperBin: whisper } }, probes), 'transcribe');
  assert.equal(half.status, 'fail');
  assert.match(half.detail, /не до конца: нет WORKLOG_WHISPER_MODEL/);
  assert.equal(half.fix, 'почини расшифровку созвонов в worklog');
  const set = { ...config.transcribe, whisperBin: whisper, model };
  assert.match(byId(await runDoctor(machine, { ...config, transcribe: set }, probes), 'transcribe').detail, /нет модели/);
  await writeFile(model, 'model');
  const notRunning = byId(await runDoctor(machine, { ...config, transcribe: { ...set, whisperBin: path.join(dir, 'nowhere') } }, probes), 'transcribe');
  assert.equal(notRunning.status, 'fail');
  const noFfmpeg = { ...probes, run: async (bin: string, args: string[]) => (bin === 'ffmpeg' ? { code: 127, stdout: '', stderr: '' } : probes.run(bin, args)) };
  assert.match(byId(await runDoctor(machine, { ...config, transcribe: set }, noFfmpeg), 'transcribe').detail, /ffmpeg не найден/);
  const ok = byId(await runDoctor(machine, { ...config, transcribe: set }, probes), 'transcribe');
  assert.deepEqual([ok.status, ok.detail], ['ok', 'whisper, модель ggml-small.bin']);
});

test('doctor checks swiftc and the app built from this clone', async t => {
  const { machine, config, probes, plist } = await rig(t);
  const ok = await runDoctor(machine, config, probes);
  assert.equal(byId(ok, 'swiftc').status, 'ok');
  assert.equal(byId(ok, 'swiftc').detail, 'Apple Swift version 6.3.1');
  assert.deepEqual(byId(ok, 'app'), { id: 'app', status: 'ok', detail: machine.appDir });

  plist.set('WorklogSourceHash', 'old');
  const stale = byId(await runDoctor(machine, config, probes), 'app');
  assert.equal(stale.status, 'warn');
  assert.equal(stale.detail, 'приложение Worklog собрано из старой версии');
  assert.equal(stale.fix, `в ${machine.rootDir}: npm run launcher`);

  plist.set('WorklogRoot', '/Users/someone/another');
  const other = byId(await runDoctor(machine, config, probes), 'app');
  assert.equal(other.status, 'warn');
  assert.equal(other.detail, 'Worklog.app собрано из другой папки или чужое');

  plist.clear();
  const missing = byId(await runDoctor(machine, config, probes), 'app');
  assert.equal(missing.status, 'warn');
  assert.equal(missing.detail, 'приложение Worklog не собрано');
  assert.equal(missing.fix, `в ${machine.rootDir}: npm run launcher`);
});

test('doctor в программе: без проверок swiftc и приложения, Chrome не обязателен', async t => {
  const { machine, config, probes } = await rig(t);
  const snapshotsDir = path.join(path.dirname(config.dataDir), 'program-snapshots');
  const noChrome: DoctorMachine = { ...machine, apps: { ...machine.apps, chrome: [path.join(path.dirname(config.dataDir), 'NoChrome.app')] } };
  const program: DoctorConfig = { ...config, installMode: 'program', snapshotsDir, programHome: path.dirname(config.dataDir), linksBrowser: 'system', chromeDir: path.join(path.dirname(config.dataDir), 'no-chrome-profile') };

  const system = await runDoctor(noChrome, program, probes);
  assert.equal(system.some(item => item.id === 'swiftc' || item.id === 'app'), false);
  assert.equal(byId(system, 'chrome').status, 'skip');

  const wantsChrome = await runDoctor(noChrome, { ...program, linksBrowser: 'chrome' }, probes);
  assert.equal(wantsChrome.some(item => item.id === 'swiftc' || item.id === 'app'), false);
  assert.equal(byId(wantsChrome, 'chrome').status, 'warn');
  assert.equal(byId(wantsChrome, 'chrome').detail, 'Google Chrome не установлен');

  assert.equal(byId(await runDoctor(machine, { ...program, linksBrowser: 'chrome', chromeDir: config.chromeDir }, probes), 'chrome').status, 'ok');
});

test('doctor в программе: команда и навыки ведут в папку программы', async t => {
  const { machine, config, probes, root } = await rig(t);
  const dir = path.dirname(config.dataDir);
  const programHome = path.join(dir, 'Мой Worklog');
  await mkdir(path.join(programHome, 'skills', 'worklog-update'), { recursive: true });
  await mkdir(path.join(programHome, 'bin'));
  await executable(path.join(programHome, 'bin', 'worklog'));
  const program: DoctorConfig = { ...config, installMode: 'program', snapshotsDir: path.join(dir, 'program-snapshots'), programHome };

  const clone = await runDoctor(machine, program, probes);
  assert.equal(byId(clone, 'skills').status, 'fail');
  assert.match(byId(clone, 'skills').detail, /не из этой программы: .*worklog-update/);
  assert.equal(byId(clone, 'cli').status, 'fail');
  assert.match(byId(clone, 'cli').detail, /не из этой программы/);

  await rm(path.join(machine.skillsDirs.claude, 'worklog-update'));
  await symlink(path.join(programHome, 'skills', 'worklog-update'), path.join(machine.skillsDirs.claude, 'worklog-update'));
  await rm(path.join(machine.binDir, 'worklog'));
  await symlink(path.join(programHome, 'bin', 'worklog'), path.join(machine.binDir, 'worklog'));
  const linked = await runDoctor(machine, program, probes);
  assert.equal(byId(linked, 'skills').status, 'ok');
  assert.equal(byId(linked, 'cli').status, 'ok');

  await mkdir(path.join(root, 'skills', 'worklog-notes'));
  await rm(path.join(machine.binDir, 'worklog'));
  const missing = await runDoctor(machine, program, probes);
  assert.match(byId(missing, 'skills').detail, /не установлены: .*worklog-notes/);
  assert.equal(byId(missing, 'skills').fix, 'открой программу Worklog: она ставит команду и навыки при каждом запуске');
  assert.equal(byId(missing, 'cli').fix, 'открой программу Worklog: она ставит команду и навыки при каждом запуске');
});

test('doctor в клоне: Chrome по-прежнему обязателен, swiftc и приложение проверяются', async t => {
  const { machine, config, probes } = await rig(t);
  const noChrome: DoctorMachine = { ...machine, apps: { ...machine.apps, chrome: [path.join(path.dirname(config.dataDir), 'NoChrome.app')] } };
  const checks = await runDoctor(noChrome, { ...config, linksBrowser: 'system' }, probes);
  assert.equal(byId(checks, 'chrome').status, 'fail');
  assert.equal(byId(checks, 'swiftc').status, 'ok');
  assert.equal(byId(checks, 'app').status, 'ok');
});

test('doctor without swiftc warns: Worklog stays in the Chrome window', async t => {
  const { machine, config, probes, plist } = await rig(t);
  plist.clear();
  const noSwiftc = { ...probes, run: async (bin: string, args: string[]) => (bin === 'swiftc' ? { code: 127, stdout: '', stderr: '' } : probes.run(bin, args)) };

  const checks = await runDoctor(machine, config, noSwiftc);

  assert.deepEqual(byId(checks, 'swiftc'), { id: 'swiftc', status: 'warn', detail: 'swiftc не найден: без него нет приложения Worklog, только окно Chrome', fix: 'xcode-select --install' });
  assert.equal(byId(checks, 'app').status, 'warn');
});

test('терминалы машины по платформе настроек: Windows Terminal — только найденный wt.exe', () => {
  const WT = 'C:\\Users\\Тест Тестов\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe';
  assert.deepEqual(Object.keys(defaultMachine('/r', '/e', 'win', null).apps.terminals), ['powershell']);
  assert.deepEqual(defaultMachine('/r', '/e', 'win', WT).apps.terminals['windows-terminal'], WT);
  assert.deepEqual(Object.keys(defaultMachine('/r', '/e', 'mac', WT).apps.terminals), ['warp', 'iterm', 'terminal']);
});

const NETSTAT_OUT = `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1048
  TCP    127.0.0.1:1            0.0.0.0:0              LISTENING       4242
  TCP    127.0.0.1:1            127.0.0.1:52000        ESTABLISHED     4242
`;

/** the rig as Windows settings see it: Chrome is chrome.exe, the terminal is PowerShell, netstat and tasklist answer as given */
async function winRig(t: TestContext, profile: Profile | null = NO_JIRA): Promise<Rig & { chromeExe: string; netstat: string[][] }> {
  const base = await rig(t, profile);
  const dir = path.dirname(base.config.dataDir);
  const chromeExe = path.join(dir, 'chrome.exe');
  await writeFile(chromeExe, '');
  await writeFile(path.join(base.machine.binDir, 'worklog.exe'), 'MZ');
  await writeFile(path.join(base.machine.binDir, 'worklog-program.txt'), `home=${base.root}\r\nnode=C:\\node.exe\r\n`);
  // the Git Bash wrapper takes the place of the Mac's link
  await rm(path.join(base.machine.binDir, 'worklog'));
  await writeFile(path.join(base.machine.binDir, 'worklog'), formatBashWrapper(base.root));
  const netstat: string[][] = [];
  const git = base.probes.run;
  const probes: DoctorProbes = {
    ...base.probes,
    secretsPlatform: 'win',
    run: async (bin, args, cwd) => {
      if (bin.endsWith('netstat.exe')) {
        netstat.push(args);
        return { code: 0, stdout: NETSTAT_OUT, stderr: '' };
      }
      if (bin.endsWith('tasklist.exe')) return { code: 0, stdout: `"node.exe","${args[1].replace('PID eq ', '')}","Console","1","52 345 K"\r\n`, stderr: '' };
      return git(bin, args, cwd);
    },
  };
  return {
    ...base,
    probes,
    chromeExe,
    netstat,
    machine: { ...base.machine, platform: 'win32', apps: { chrome: [chromeExe], terminals: { powershell: dir } } },
    config: { ...base.config, terminal: 'powershell' },
  };
}

test('doctor на Windows: нет проверок macos, swiftc и app, остальные на месте', async t => {
  const { machine, config, probes } = await winRig(t);
  const checks = await runDoctor(machine, config, probes);
  assert.deepEqual(checks.map(item => item.id).toSorted(), CHECK_IDS.filter(id => !MAC_ONLY.includes(id)).toSorted());
  assert.deepEqual(checks.filter(item => item.status === 'fail' || item.status === 'warn'), []);
  assert.equal(byId(checks, 'terminal').detail, 'PowerShell');
});

test('doctor на Windows с испорченными настройками: строки macos, swiftc и app не появляются', async t => {
  const { machine, probes } = await winRig(t);
  const checks = await runDoctor(machine, 'Некорректное значение WORKLOG_TERMINAL: termnal', probes);
  assert.equal(checks.some(item => MAC_ONLY.includes(item.id)), false);
  assert.equal(byId(checks, 'env').status, 'fail');
  assert.equal(byId(checks, 'data').status, 'skip');
  assert.equal(checks.length, CHECK_IDS.length - MAC_ONLY.length);
});

test('doctor на маке по настройкам mac: macos, swiftc и app на месте, а машина не darwin — ошибка macos', async t => {
  const { machine, config, probes } = await rig(t);
  const checks = await runDoctor({ ...machine, platform: 'win32' }, config, probes);
  assert.deepEqual(byId(checks, 'macos'), { id: 'macos', status: 'fail', detail: 'нужна macOS, а это win32' });
  assert.equal(byId(checks, 'swiftc').status, 'ok');
});

test('doctor на Windows: порт свободен, занят Worklog, занят чужой программой', async t => {
  const { machine, config, probes, netstat } = await winRig(t);
  const port = async () => byId(await runDoctor(machine, config, probes), 'port');
  assert.deepEqual(await port(), { id: 'port', status: 'ok', detail: '1 свободен' });
  probes.health = async () => 'worklog';
  assert.deepEqual(await port(), { id: 'port', status: 'ok', detail: '1: работает Worklog' });
  assert.deepEqual(netstat, []);

  probes.health = async () => 'other';
  const other = await port();
  assert.equal(other.status, 'fail');
  assert.equal(other.detail, 'порт 1 занят другой программой: node.exe (pid 4242)');
  assert.equal(other.fix, 'посмотри, что это: tasklist /fi "PID eq 4242"; если это зависший Worklog — taskkill /pid 4242 /f');
  assert.deepEqual(netstat[0], ['-ano', '-p', 'tcp']);
});

test('doctor на Windows: порт занят, а владельца не видно — строка без pid и подсказка про netstat', async t => {
  const { machine, config, probes } = await winRig(t);
  probes.health = async () => 'other';
  const run = probes.run;
  probes.run = async (bin, args, cwd) => (bin.endsWith('netstat.exe') ? { code: 1, stdout: '', stderr: 'отказано' } : run(bin, args, cwd));
  const port = byId(await runDoctor(machine, config, probes), 'port');
  assert.equal(port.detail, 'порт 1 занят другой программой');
  assert.equal(port.fix, 'посмотри, кто его держит: netstat -ano -p tcp | findstr :1');
});

test('doctor на Windows: подсказка про редактор называет exe и cmd, без $(command -v)', async t => {
  const { machine, config, probes } = await winRig(t);
  const jetbrains = byId(await runDoctor(machine, { ...config, editor: { name: 'jetbrains', bin: 'webstorm64.exe' } }, probes), 'editor');
  assert.equal(jetbrains.status, 'fail');
  assert.equal(jetbrains.fix, 'укажи полный путь к webstorm64.exe или webstorm.cmd в WORKLOG_EDITOR_BIN: worklog config set WORKLOG_EDITOR_BIN <полный путь>');
  const code = byId(await runDoctor(machine, { ...config, editor: { name: 'vscode', bin: 'code.cmd' } }, probes), 'editor');
  assert.equal(code.fix, 'укажи полный путь к code.cmd в WORKLOG_EDITOR_BIN: worklog config set WORKLOG_EDITOR_BIN <полный путь>');
});

test('doctor на Windows: подсказки про git и агента без xcode-select и $(command -v)', async t => {
  const { machine, config, probes } = await winRig(t);
  const run = probes.run;
  probes.run = async (bin, args, cwd) => (bin === 'git' && args[0] === '--version' ? { code: 1, stdout: '', stderr: '' } : run(bin, args, cwd));
  const checks = await runDoctor(machine, { ...config, agents: { main: 'claude', bins: { claude: 'claude' } } }, probes);
  assert.equal(byId(checks, 'git').fix, 'поставь Git for Windows: https://git-scm.com/download/win');
  assert.equal(byId(checks, 'agents').fix, 'worklog config set WORKLOG_CLAUDE_BIN <полный путь к claude>');
});

test('doctor на Windows: Chrome найден по chrome.exe, не найден — ошибка, профиль проверяется по CHROME_DIR', async t => {
  const { machine, config, probes, chromeExe } = await winRig(t);
  assert.deepEqual(byId(await runDoctor(machine, config, probes), 'chrome'), { id: 'chrome', status: 'ok', detail: config.chromeDir });
  const missing = byId(await runDoctor({ ...machine, apps: { ...machine.apps, chrome: [`${chromeExe}.нет`] } }, config, probes), 'chrome');
  assert.deepEqual(missing, { id: 'chrome', status: 'fail', detail: 'Google Chrome не установлен', fix: 'поставь Google Chrome' });
  const noProfile = byId(await runDoctor(machine, { ...config, chromeDir: `${config.chromeDir}.нет` }, probes), 'chrome');
  assert.equal(noProfile.status, 'fail');
  assert.match(noProfile.detail, /нет папки профиля Chrome/);
});

test('машина на Windows ищет chrome.exe в Program Files, Program Files (x86) и LOCALAPPDATA, с запасными путями без переменных', () => {
  const env = { ProgramFiles: 'D:\\Programs', 'ProgramFiles(x86)': 'D:\\Programs (x86)', LOCALAPPDATA: 'C:\\Users\\Тест Тестов\\AppData\\Local' };
  assert.deepEqual(defaultMachine('/r', '/e', 'win', null, env).apps.chrome, [
    'D:\\Programs\\Google\\Chrome\\Application\\chrome.exe',
    'D:\\Programs (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Users\\Тест Тестов\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
  ]);
  const bare = defaultMachine('/r', '/e', 'win', null, {}).apps.chrome;
  assert.equal(bare[0], 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  assert.equal(bare[1], 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe');
  assert.deepEqual(defaultMachine('/r', '/e', 'mac').apps.chrome.map(app => app.endsWith('Google Chrome.app')), [true, true]);
});

test('doctor на Windows: права на файл сертификата не проверяются, пароль и содержимое — да', async t => {
  const { machine, config, probes } = await winRig(t, { ...TEST_PROFILE, jira: { url: 'https://jira.example.com', clientCert: true, stages: {} } });
  await writeFile(config.jiraFiles.p12Path, 'not a real certificate', { mode: 0o644 });
  probes.readPassword = keychain({ 'test-p12': 'pass' });
  const p12 = byId(await runDoctor(machine, config, probes), 'p12');
  assert.doesNotMatch(p12.detail, /доступен другим/);
  assert.equal(p12.detail, 'сертификат не открывается этим паролем');
  const mac = await rig(t, { ...TEST_PROFILE, jira: { url: 'https://jira.example.com', clientCert: true, stages: {} } });
  await writeFile(mac.config.jiraFiles.p12Path, 'not a real certificate', { mode: 0o644 });
  assert.match(byId(await runDoctor(mac.machine, mac.config, mac.probes), 'p12').detail, /доступен другим/);
});

test('doctor на Windows: команда — worklog.exe и указатель на эту программу, навыки — junction в папку программы', async t => {
  const { machine, config, probes } = await winRig(t);
  const dir = path.dirname(config.dataDir);
  const programHome = path.join(dir, 'Тест Тестов', 'Worklog');
  await mkdir(path.join(programHome, 'skills', 'worklog-update'), { recursive: true });
  const program: DoctorConfig = { ...config, installMode: 'program', snapshotsDir: path.join(dir, 'program-snapshots'), programHome };
  const command = path.join(machine.binDir, 'worklog.exe');
  const pointer = path.join(machine.binDir, 'worklog-program.txt');
  const wrapper = path.join(machine.binDir, 'worklog');
  const cli = async (): Promise<Check> => byId(await runDoctor(machine, program, probes), 'cli');
  const ask = 'спроси коллегу, что это за файл; без его ответа не трогать';

  await writeFile(pointer, `home=${programHome}\r\nnode=${path.join(programHome, 'runtime', 'node-1', 'node.exe')}\r\n`);
  await writeFile(wrapper, formatBashWrapper(programHome));
  assert.deepEqual(await cli(), { id: 'cli', status: 'ok', detail: command });
  // an old worklog.cmd next to it is not the command
  await writeFile(path.join(machine.binDir, 'worklog.cmd'), '@echo off\r\n');
  assert.equal((await cli()).status, 'ok');

  // the exe works without the wrapper, only Git Bash turns arguments starting with / into paths: a warning
  const bashNote = 'в Git Bash аргументы worklog с / в начале станут путями Windows';
  await writeFile(wrapper, formatBashWrapper(path.join(dir, 'other')));
  assert.deepEqual(await cli(), { id: 'cli', status: 'warn', detail: `${command}; ${wrapper} запускает Worklog из ${path.join(dir, 'other')} — ${bashNote}`, fix: ask });
  await writeFile(wrapper, '#!/bin/sh\necho мой\n');
  assert.deepEqual(await cli(), { id: 'cli', status: 'warn', detail: `${command}; ${wrapper} не из этой программы — ${bashNote}`, fix: ask });
  await rm(wrapper);
  await symlink(path.join(programHome, 'bin', 'worklog'), wrapper);
  assert.deepEqual(await cli(), { id: 'cli', status: 'warn', detail: `${command}; ${wrapper} не из этой программы — ${bashNote}`, fix: ask });
  await rm(wrapper);
  assert.deepEqual(await cli(), { id: 'cli', status: 'warn', detail: `${command}; нет ${wrapper} — ${bashNote}`, fix: 'открой программу Worklog: она ставит команду и навыки при каждом запуске' });
  await writeFile(wrapper, formatBashWrapper(programHome));

  const other = path.join(dir, 'other');
  await writeFile(pointer, `home=${other}\r\nnode=C:\\node.exe\r\n`);
  assert.deepEqual(await cli(), { id: 'cli', status: 'fail', detail: `${command} запускает Worklog из ${other}`, fix: ask });
  for (const text of [null, 'home=\r\nnode=C:\\node.exe\r\n', 'мусор']) {
    if (text === null) await rm(pointer);
    else await writeFile(pointer, text);
    assert.deepEqual(await cli(), { id: 'cli', status: 'fail', detail: `нет ${pointer}`, fix: ask });
  }
  await rm(command);
  assert.deepEqual(await cli(), { id: 'cli', status: 'fail', detail: `нет ${command}`, fix: 'открой программу Worklog: она ставит команду и навыки при каждом запуске' });

  const skills = async (): Promise<Check> => byId(await runDoctor(machine, program, probes), 'skills');
  assert.equal((await skills()).status, 'fail');
  await rm(path.join(machine.skillsDirs.claude, 'worklog-update'));
  // a junction on Windows; the Mac makes a folder link
  await symlink(path.join(programHome, 'skills', 'worklog-update'), path.join(machine.skillsDirs.claude, 'worklog-update'), 'junction');
  assert.equal((await skills()).status, 'ok');
});
