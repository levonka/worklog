import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import type { ReleaseManifest } from '../shared/model.ts';
import { RELEASE_PUBLIC_KEY } from '../shared/release-key.ts';
import { signRelease } from './release-sign.ts';
import type { FetchText } from './release-check.ts';
import { createReleaseChecker, fetchLatest, httpText, releaseKeyOf } from './release-check.ts';

const URL_BASE = 'https://example.com/r';
const SHA = 'a'.repeat(64);
const MANIFEST: ReleaseManifest = {
  version: '2026.12.20',
  shellMin: '2026.12.01',
  content: { url: 'https://example.com/r/download/content.tgz', sha256: SHA },
  shells: {},
  page: 'https://example.com/r/latest',
};

function keys(): { priv: string; pub: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { priv: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), pub: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
}

function served(files: Record<string, string>): FetchText {
  return async url => {
    const text = files[url];
    if (text === undefined) throw new Error(`нет ${url}`);
    return text;
  };
}

function signed(manifest: unknown, priv: string): Record<string, string> {
  const text = JSON.stringify(manifest);
  return { [`${URL_BASE}/latest/download/latest.json`]: text, [`${URL_BASE}/latest/download/latest.json.sig`]: signRelease(text, priv) };
}

test('подписанный манифест читается', async () => {
  const { priv, pub } = keys();
  assert.deepEqual(await fetchLatest(served(signed(MANIFEST, priv)), URL_BASE, pub), MANIFEST);
  assert.deepEqual(await fetchLatest(served(signed(MANIFEST, priv)), `${URL_BASE}/`, pub), MANIFEST);
});

test('чужая подпись или правка текста — ошибка «не подписан Worklog»', async () => {
  const { priv, pub } = keys();
  const files = signed(MANIFEST, priv);
  await assert.rejects(fetchLatest(served(files), URL_BASE, keys().pub), /не подписан Worklog/);
  const edited = { ...files, [`${URL_BASE}/latest/download/latest.json`]: JSON.stringify({ ...MANIFEST, version: '2027.01.01' }) };
  await assert.rejects(fetchLatest(served(edited), URL_BASE, pub), /не подписан Worklog/);
});

test('манифест и подпись из разных выпусков — второй запрос обоих, и всё сходится', async () => {
  const { priv, pub } = keys();
  const older = signed({ ...MANIFEST, version: '2026.12.19' }, priv);
  const newer = signed(MANIFEST, priv);
  const asked: string[] = [];
  const fetchText: FetchText = async url => {
    asked.push(url);
    // the first pair is caught mid-publish: the new latest.json, the old signature
    const files = asked.length <= 2 && url.endsWith('.sig') ? older : newer;
    return files[url] ?? '';
  };
  assert.deepEqual(await fetchLatest(fetchText, URL_BASE, pub), MANIFEST);
  assert.equal(asked.length, 4);
});

test('подпись не сходится и со второго раза — ошибка, третьего запроса нет', async () => {
  const { priv } = keys();
  let asked = 0;
  const files = signed(MANIFEST, priv);
  const fetchText: FetchText = async url => {
    asked++;
    return files[url] ?? '';
  };
  await assert.rejects(fetchLatest(fetchText, URL_BASE, keys().pub), /не подписан Worklog/);
  assert.equal(asked, 4);
});

test('подпись верна, а манифест не разбирается — та же ошибка', async () => {
  const { priv, pub } = keys();
  await assert.rejects(fetchLatest(served(signed({ version: 'мусор' }, priv)), URL_BASE, pub), /не подписан Worklog/);
  const broken = 'не json';
  const files = { [`${URL_BASE}/latest/download/latest.json`]: broken, [`${URL_BASE}/latest/download/latest.json.sig`]: signRelease(broken, priv) };
  await assert.rejects(fetchLatest(served(files), URL_BASE, pub), /не подписан Worklog/);
});

test('свой ключ принимается только для 127.0.0.1', () => {
  assert.equal(releaseKeyOf('https://github.com/o/r/releases', 'K'), RELEASE_PUBLIC_KEY);
  assert.equal(releaseKeyOf('http://127.0.0.1:4500', 'K'), 'K');
  assert.equal(releaseKeyOf('http://127.0.0.1:4500', undefined), RELEASE_PUBLIC_KEY);
  assert.equal(releaseKeyOf('https://127.0.0.1', 'K'), RELEASE_PUBLIC_KEY);
  assert.throws(() => releaseKeyOf('http://localhost:4500', 'K'), /https/);
  assert.equal(releaseKeyOf('https://127.0.0.1.example.com/r', 'K'), RELEASE_PUBLIC_KEY);
  assert.throws(() => releaseKeyOf('http://example.com/r', undefined), /https/);
});

function checker(latest: () => Promise<ReleaseManifest>, content = '2026.12.01', shell: string | null = '2026.12.05'): { checker: ReturnType<typeof createReleaseChecker>; changes: () => number } {
  let changes = 0;
  const made = createReleaseChecker({ latest, content, shell, intervalMs: 60_000, onChange: () => changes++ });
  return { checker: made, changes: () => changes };
}

test('новее содержимого — available, и манифест доступен', async () => {
  const { checker: made, changes } = checker(async () => MANIFEST);
  assert.equal(made.manifest(), null);
  assert.equal(await made.refresh(), 'available');
  assert.equal(made.check(), 'available');
  assert.equal(made.manifest()?.version, '2026.12.20');
  assert.equal(changes(), 1);
});

test('оболочка старше нужной — new-shell, страница выпуска в манифесте', async () => {
  const { checker: made } = checker(async () => ({ ...MANIFEST, shellMin: '2026.12.10' }));
  assert.equal(await made.refresh(), 'new-shell');
  assert.equal(made.manifest()?.page, MANIFEST.page);
});

test('той же версии нет новее — none', async () => {
  const { checker: made, changes } = checker(async () => MANIFEST, '2026.12.20');
  assert.equal(await made.refresh(), 'none');
  assert.equal(changes(), 0);
});

test('сеть упала по таймауту — ручная unreachable, состояние none, сервер жив', async () => {
  const { checker: made, changes } = checker(async () => {
    throw new DOMException('таймаут', 'TimeoutError');
  });
  assert.equal(await made.refresh(), 'unreachable');
  assert.equal(made.check(), 'none');
  assert.equal(changes(), 0);
});

test('после найденного обновления сбой связи сбрасывает состояние в none', async () => {
  let fail = false;
  const { checker: made, changes } = checker(async () => {
    if (fail) throw new Error('нет сети');
    return MANIFEST;
  });
  await made.refresh();
  fail = true;
  assert.equal(await made.refresh(), 'unreachable');
  assert.equal(made.check(), 'none');
  assert.equal(changes(), 2);
});

test('одновременные проверки делят один запрос', async () => {
  let asked = 0;
  const { checker: made } = checker(async () => {
    asked++;
    return MANIFEST;
  });
  await Promise.all([made.refresh(), made.refresh()]);
  assert.equal(asked, 1);
});

test('start спрашивает сразу, пока идёт обновление — ждёт', async () => {
  let asked = 0;
  let busy = false;
  const made = createReleaseChecker({
    latest: async () => {
      asked++;
      return MANIFEST;
    },
    content: '2026.12.01',
    shell: null,
    intervalMs: 60_000,
    onChange: () => {},
    busy: async () => busy,
  });
  busy = true;
  made.start();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(asked, 0);
  made.close();
});

test('httpText: ответ не 2xx — ошибка, 2xx — текст, таймаут обрывает запрос', async () => {
  const { createServer } = await import('node:http');
  const server = createServer((req, res) => {
    if (req.url === '/ok') res.end('привет');
    else if (req.url === '/slow') setTimeout(() => res.end('поздно'), 2000).unref();
    else {
      res.statusCode = 404;
      res.end('нет');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    assert.equal(await httpText(`${base}/ok`, 1000), 'привет');
    await assert.rejects(httpText(`${base}/missing`, 1000), /404/);
    await assert.rejects(httpText(`${base}/slow`, 50));
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
