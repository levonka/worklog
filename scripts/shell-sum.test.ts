import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { VERSION_PATTERN } from '../shared/model.ts';
import { shellSum } from './shell-sum.ts';

const ROOT_DIR = resolve(import.meta.dirname, '..');

test('исходники программы и Node изменились — worklogShell поднят до следующего выпуска', () => {
  const pkg: unknown = JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf8'));
  assert.ok(typeof pkg === 'object' && pkg !== null && 'worklogShell' in pkg && 'worklogShellSum' in pkg);
  assert.match(String(pkg.worklogShell), VERSION_PATTERN);
  assert.equal(shellSum(ROOT_DIR), pkg.worklogShellSum, 'программа изменилась: поставьте worklogShell — версию следующего выпуска, а worklogShellSum — из node scripts/shell-sum.ts');
});
