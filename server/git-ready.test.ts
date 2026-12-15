import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstOnPath, gitReady, gitReadyCheck } from './git-ready.ts';
import type { GitReadyProbes } from './git-ready.ts';

function probes(git: string | null, xcodeSelectCode: number): GitReadyProbes & { runs: string[][] } {
  const runs: string[][] = [];
  return {
    runs,
    gitOnPath: async () => git,
    run: async (bin, args) => {
      runs.push([bin, ...args]);
      return { code: xcodeSelectCode, stdout: '', stderr: '' };
    },
  };
}

test('gitReady: клон и Windows запускают git как есть, ничего не спрашивая', async () => {
  const fake = probes('/usr/bin/git', 2);
  assert.equal(await gitReady('clone', 'mac', fake), true);
  assert.equal(await gitReady('program', 'win', fake), true);
  assert.deepEqual(fake.runs, []);
});

test('gitReady: программа на маке с git из Homebrew первым в PATH — git есть без инструментов разработчика', async () => {
  for (const brew of ['/opt/homebrew/bin/git', '/usr/local/bin/git']) {
    const fake = probes(brew, 2);
    assert.equal(await gitReady('program', 'mac', fake), true, brew);
    assert.deepEqual(fake.runs, []);
  }
});

test('gitReady: программа на маке с /usr/bin/git спрашивает xcode-select -p', async () => {
  const installed = probes('/usr/bin/git', 0);
  assert.equal(await gitReady('program', 'mac', installed), true);
  assert.deepEqual(installed.runs, [['/usr/bin/xcode-select', '-p']]);

  const missing = probes('/usr/bin/git', 2);
  assert.equal(await gitReady('program', 'mac', missing), false);
  assert.deepEqual(missing.runs, [['/usr/bin/xcode-select', '-p']]);

  assert.equal(await gitReady('program', 'mac', probes(null, 2)), false);
});

test('gitReadyCheck запоминает только найденный git: поставленные инструменты видны без перезапуска', async () => {
  let code = 2;
  const runs: string[][] = [];
  const ready = gitReadyCheck('program', 'mac', {
    gitOnPath: async () => '/usr/bin/git',
    run: async (bin, args) => {
      runs.push([bin, ...args]);
      return { code, stdout: '', stderr: '' };
    },
  });

  assert.equal(await ready(), false);
  code = 0;
  assert.equal(await ready(), true);
  code = 2;
  assert.equal(await ready(), true);
  assert.equal(runs.length, 2);
});

test('firstOnPath: первый исполняемый в папках PATH, пустые и относительные пропускает', async () => {
  const files = new Set(['/usr/bin/git', '/opt/homebrew/bin/git', 'bin/git']);
  const isExecutable = async (file: string): Promise<boolean> => files.has(file);
  assert.equal(await firstOnPath('git', ':bin:/opt/homebrew/bin:/usr/bin', isExecutable), '/opt/homebrew/bin/git');
  assert.equal(await firstOnPath('git', '/usr/bin:/opt/homebrew/bin', isExecutable), '/usr/bin/git');
  assert.equal(await firstOnPath('git', '/nowhere', isExecutable), null);
  assert.equal(await firstOnPath('git', '', isExecutable), null);
});
