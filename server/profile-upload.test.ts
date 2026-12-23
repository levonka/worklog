import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Profile } from '../shared/model.ts';
import { ProfileError } from '../shared/model.ts';
import { TEST_PROFILE } from '../shared/test-profile.ts';
import type { ProfileUploadOptions } from './profile-upload.ts';
import { saveUploadedProfile } from './profile-upload.ts';
import { Store } from './store.ts';

const MAIL = { title: 'Почта', url: 'https://mail.example.com' };
const WIKI = { title: 'Вики', url: 'https://wiki.example.com' };
const NOT_PROFILE = /^Это не профиль компании или файл повреждён/;
const NO_JIRA: Profile = { version: 1, projects: [], segments: [], links: [{ title: 'Каждый день', links: [MAIL] }] };

interface Rig {
  store: Store;
  opts: ProfileUploadOptions;
  env: () => Promise<string>;
  urls: () => Promise<string[]>;
}

/** no config folder yet, as on a fresh machine */
async function rig(t: TestContext): Promise<Rig> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-profile-upload-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(path.join(dir, 'data'));
  const envFile = path.join(dir, 'config', 'env');
  return {
    store,
    opts: { profilePath: path.join(dir, 'config', 'profile.json'), envFile, importLinks: groups => store.importQuickLinks(groups) },
    env: () => readFile(envFile, 'utf8').catch(() => ''),
    urls: async () => (await store.read()).linkGroups.flatMap(group => group.links.map(link => link.url)),
  };
}

/** what was on the machine before the upload */
async function given(opts: ProfileUploadOptions, profile: string, env = ''): Promise<void> {
  await mkdir(path.dirname(opts.profilePath), { recursive: true });
  await writeFile(opts.profilePath, profile);
  await writeFile(opts.envFile, env);
}

test('первая загрузка на чистой машине: профиль сохранён как есть, Jira ждёт подключения', async t => {
  const { opts, env } = await rig(t);
  const text = `${JSON.stringify(TEST_PROFILE, null, 2)}\n`;
  assert.deepEqual(await saveUploadedProfile(text, opts), { added: 0, present: 0, skipped: ['Мои MR'] });
  assert.equal(await readFile(opts.profilePath, 'utf8'), text);
  assert.equal(await env(), 'WORKLOG_JIRA=off\n');
});

test('логин GitLab подставляется в ссылки', async t => {
  const { opts, urls } = await rig(t);
  assert.deepEqual(await saveUploadedProfile(JSON.stringify(TEST_PROFILE), { ...opts, gitlabUser: 'jdoe' }), { added: 1, present: 0, skipped: [] });
  assert.deepEqual(await urls(), ['https://git.example.com/jdoe']);
});

test('свои ссылки целы, удалённая руками ссылка прежнего профиля не возвращается', async t => {
  const { opts, urls, store } = await rig(t);
  await given(opts, JSON.stringify(NO_JIRA));
  const own = { title: 'Своя', url: 'https://own.example.com' };
  await store.importQuickLinks([{ title: 'Моё', links: [own] }]);
  const next: Profile = { ...NO_JIRA, links: [{ title: 'Каждый день', links: [MAIL, WIKI, own] }] };
  assert.deepEqual(await saveUploadedProfile(JSON.stringify(next), opts), { added: 1, present: 1, skipped: [] });
  assert.deepEqual(await urls(), [own.url, WIKI.url]);
});

test('источник профиля стирается: обновление Worklog не вернёт прежний', async t => {
  const { opts, env } = await rig(t);
  await given(opts, JSON.stringify(NO_JIRA), 'WORKLOG_PROFILE_SOURCE=/old/profile.json\nWORKLOG_TERMINAL=warp\n');
  await saveUploadedProfile(JSON.stringify(NO_JIRA), opts);
  assert.equal(await env(), 'WORKLOG_TERMINAL=warp\n');
});

test('WORKLOG_JIRA не трогается: задана, Jira уже была, прежний профиль битый', async t => {
  for (const [profile, before] of [[JSON.stringify(NO_JIRA), 'WORKLOG_JIRA=on\n'], [JSON.stringify(TEST_PROFILE), ''], ['{', '']]) {
    const { opts, env } = await rig(t);
    await given(opts, profile, before);
    await saveUploadedProfile(JSON.stringify(TEST_PROFILE), opts);
    assert.equal(await env(), before, profile);
  }
});

test('негодный файл ничего не меняет и называет причину', async t => {
  const { opts, env, urls } = await rig(t);
  const before = JSON.stringify(NO_JIRA);
  await given(opts, before, 'WORKLOG_PROFILE_SOURCE=/old/profile.json\n');
  for (const [text, reason] of [['не json', NOT_PROFILE], ['[]', NOT_PROFILE], ['{"name":"app","version":"1.0.0"}', NOT_PROFILE], [JSON.stringify({ ...TEST_PROFILE, jira: { url: 5 } }), /^Профиль из файла: jira\.url/]] as const) {
    await assert.rejects(saveUploadedProfile(text, opts), (error: unknown) => {
      assert.ok(error instanceof ProfileError);
      assert.match(error.message, reason);
      return true;
    });
  }
  assert.equal(await readFile(opts.profilePath, 'utf8'), before);
  assert.equal(await env(), 'WORKLOG_PROFILE_SOURCE=/old/profile.json\n');
  assert.deepEqual(await urls(), []);
});

test('после сбоя записи повтор добавляет все ссылки по одному разу', async t => {
  const { opts, urls } = await rig(t);
  await mkdir(opts.profilePath, { recursive: true });
  const text = JSON.stringify({ ...NO_JIRA, links: [{ title: 'Каждый день', links: [MAIL, WIKI] }] });
  await assert.rejects(saveUploadedProfile(text, opts));
  await rm(opts.profilePath, { recursive: true });
  await saveUploadedProfile(text, opts);
  assert.deepEqual(await urls(), [MAIL.url, WIKI.url]);
  assert.equal(await readFile(opts.profilePath, 'utf8'), text);
});

test('своя ссылка с косой чертой в конце — та же, что в профиле', async t => {
  const { opts, urls, store } = await rig(t);
  await store.importQuickLinks([{ title: 'Моё', links: [{ title: 'Почта', url: `${MAIL.url}/` }] }]);
  assert.deepEqual(await saveUploadedProfile(JSON.stringify(NO_JIRA), opts), { added: 0, present: 1, skipped: [] });
  assert.deepEqual(await urls(), [`${MAIL.url}/`]);
});
