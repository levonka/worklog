import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { signRelease, verifyRelease } from './release-sign.ts';

test('подпись: своя проходит, чужой ключ и правка текста — нет', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const pub = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const sig = signRelease('{"a":1}', pem);
  assert.equal(verifyRelease('{"a":1}', sig, pub), true);
  assert.equal(verifyRelease('{"a":2}', sig, pub), false);
  assert.equal(verifyRelease('{"a":1}', 'мусор', pub), false);
  const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
  assert.equal(verifyRelease('{"a":1}', sig, other), false);
});

test('подпись: пустой или битый открытый ключ — false, без исключения', () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  const sig = signRelease('{"a":1}', privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
  assert.equal(verifyRelease('{"a":1}', sig, ''), false);
  assert.equal(verifyRelease('{"a":1}', sig, '-----BEGIN PUBLIC KEY-----\nнет\n-----END PUBLIC KEY-----'), false);
  assert.equal(verifyRelease('{"a":1}', '', ''), false);
});
