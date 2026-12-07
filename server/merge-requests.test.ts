import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { LsRemote } from './merge-requests.ts';
import { findMergeRequests, linkMergeRequests, matchMergeRequests } from './merge-requests.ts';
import { Store } from './store.ts';
import { TEST_PROFILE } from '../shared/test-profile.ts';

const SEO = 'feature/APP-7301_WEB-4410';
const HEAD = '53b1208297ea7a189d5e2a2db76c083043f0a77d';
const OTHER = '1111111111111111111111111111111111111111';

const OUTPUT = [
  `${HEAD}\trefs/heads/${SEO}`,
  `${OTHER}\trefs/heads/feature/APP-2715`,
  `${OTHER}\trefs/merge-requests/3001/head`,
  `${HEAD}\trefs/merge-requests/2990/head`,
  `${HEAD}\trefs/merge-requests/3015/head`,
  '',
].join('\n');

test('matchMergeRequests takes the newest MR whose head is the branch head', () => {
  assert.deepEqual(matchMergeRequests(OUTPUT, [SEO, 'feature/APP-2715', 'feature/APP-404']), new Map([
    [SEO, 3015],
    ['feature/APP-2715', 3001],
  ]));
});

test('findMergeRequests asks git only about the branches and MR heads', async () => {
  const asked: string[][] = [];
  const lsRemote: LsRemote = async (_root, patterns) => {
    asked.push([...patterns]);
    return OUTPUT;
  };

  assert.deepEqual(await findMergeRequests('/code', [SEO], lsRemote), new Map([[SEO, 3015]]));
  assert.deepEqual(asked, [[`refs/heads/${SEO}`, 'refs/merge-requests/*/head']]);
  assert.deepEqual(await findMergeRequests('/code', [], lsRemote), new Map());
  assert.equal(asked.length, 1);
});

async function tempStore(t: TestContext): Promise<Store> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-mr-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return new Store(dir, { profile: TEST_PROFILE });
}

test('linkMergeRequests links the MRs of unfinished directions', async t => {
  const store = await tempStore(t);
  await store.createDirection({ title: 'SEO', ticketKeys: ['APP-7301', 'WEB-4410'] });
  await store.createDirection({ title: 'Без ветки', ticketKeys: ['CRM-1'] });
  const asked: string[][] = [];

  await linkMergeRequests(store, '/code', async (_root, patterns) => {
    asked.push([...patterns]);
    return OUTPUT;
  });

  assert.deepEqual(asked, [[`refs/heads/${SEO}`, 'refs/merge-requests/*/head']]);
  assert.equal((await store.read()).directions.find(d => d.title === 'SEO')?.links[0].title, 'MR !3015');
});

test('linkMergeRequests stays quiet when git fails', async t => {
  const store = await tempStore(t);
  await store.createDirection({ title: 'SEO', ticketKeys: ['APP-7301'] });

  await linkMergeRequests(store, '/code', async () => {
    throw new Error('ssh: connect to host git.example.com port 7996: Operation timed out');
  });

  assert.deepEqual((await store.read()).directions[0].links, []);
});

test('linkMergeRequests looks no branch up for the example', async t => {
  const store = await tempStore(t);
  await store.seedExample();
  const asked: string[][] = [];

  await linkMergeRequests(store, '/code', async (_root, patterns) => {
    asked.push([...patterns]);
    return OUTPUT;
  });

  assert.deepEqual(asked, []);
});

// --- the branches of a direction ---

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

test('scanBranches asks git about the branches by prefix and the MR heads, nothing without bases', async () => {
  const asked: string[][] = [];
  const lsRemote: LsRemote = async (_root, patterns) => {
    asked.push([...patterns]);
    return '';
  };

  assert.deepEqual(await scanBranches('/code', [BASE], lsRemote), new Map([[BASE, [{ name: BASE, mr: null }]]]));
  assert.deepEqual(await scanBranches('/code', [], lsRemote), new Map());
  assert.deepEqual(asked, [[`refs/heads/${BASE}*`, 'refs/merge-requests/*/head']]);
});
