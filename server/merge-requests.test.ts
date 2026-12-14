import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LsRemote } from './merge-requests.ts';
import { scanBranches, scanOutput } from './merge-requests.ts';

const BASE = 'feature/APP-1_WEB-2';
const SHA = (n: number): string => String(n).repeat(40);

test('scanOutput: the base first, then its children in origin by name, each with its newest MR', () => {
  const output = [
    `${SHA(1)}\trefs/heads/${BASE}`,
    `${SHA(3)}\trefs/heads/${BASE}_imports`,
    `${SHA(2)}\trefs/heads/${BASE}_aliases`,
    `${SHA(4)}\trefs/heads/${BASE}3`,
    `${SHA(1)}\trefs/merge-requests/10/head`,
    `${SHA(1)}\trefs/merge-requests/11/head`,
    `${SHA(2)}\trefs/merge-requests/12/head`,
    `${SHA(4)}\trefs/merge-requests/13/head`,
    '',
  ].join('\n');

  assert.deepEqual(scanOutput(output, [BASE]), new Map([[BASE, [
    { name: BASE, mr: 11 },
    { name: `${BASE}_aliases`, mr: 12 },
    { name: `${BASE}_imports`, mr: null },
  ]]]));
});

test('scanOutput: a head shared with the base gives its MR to the base only', () => {
  const output = [`${SHA(1)}\trefs/heads/${BASE}`, `${SHA(1)}\trefs/heads/${BASE}_new`, `${SHA(1)}\trefs/merge-requests/10/head`].join('\n');

  assert.deepEqual(scanOutput(output, [BASE]).get(BASE), [{ name: BASE, mr: 10 }, { name: `${BASE}_new`, mr: null }]);
});

test('scanOutput: children sharing a head without the base get no MR; the base stays though absent in origin', () => {
  const output = [`${SHA(1)}\trefs/heads/${BASE}_a`, `${SHA(1)}\trefs/heads/${BASE}_b`, `${SHA(1)}\trefs/merge-requests/10/head`].join('\n');

  assert.deepEqual(scanOutput(output, [BASE]).get(BASE), [{ name: BASE, mr: null }, { name: `${BASE}_a`, mr: null }, { name: `${BASE}_b`, mr: null }]);
});

test('scanBranches reads all heads and the MR heads in one call and gives the heads back', async () => {
  const asked: string[][] = [];
  const lsRemote: LsRemote = async (_root, patterns) => {
    asked.push([...patterns]);
    return `${SHA(1)}\trefs/heads/${BASE}\n${SHA(2)}\trefs/heads/APP-3\n${SHA(1)}\trefs/merge-requests/7/head\n`;
  };

  const found = await scanBranches('/code', [BASE], lsRemote);
  assert.deepEqual(found.byBase, new Map([[BASE, [{ name: BASE, mr: 7 }]]]));
  assert.deepEqual(found.heads, [BASE, 'APP-3']);
  assert.deepEqual((await scanBranches('/code', [], lsRemote)).byBase, new Map());
  assert.deepEqual(asked, [
    ['refs/heads/*', 'refs/merge-requests/*/head'],
    ['refs/heads/*', 'refs/merge-requests/*/head'],
  ]);
});
