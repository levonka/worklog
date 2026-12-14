import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

export function signRelease(text: string, privateKeyPem: string): string {
  return sign(null, Buffer.from(text), createPrivateKey(privateKeyPem)).toString('base64');
}

export function verifyRelease(text: string, signature: string, publicKeyPem: string): boolean {
  try {
    return verify(null, Buffer.from(text), createPublicKey(publicKeyPem), Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}
