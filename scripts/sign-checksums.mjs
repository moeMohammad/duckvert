// Signs a release's SHA256SUMS with the update key (Ed25519) and writes SHA256SUMS.sig, the base64
// signature the app checks before installing an update (IMPLEMENTATION.md section 23).
//   UPDATE_SIGNING_KEY=<PKCS#8 PEM> node scripts/sign-checksums.mjs release/SHA256SUMS
// The signature is checked against the public key compiled into the app, so a release signed
// with any other key fails here instead of shipping updates that no installed copy accepts.
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function appPublicKey(root = ROOT) {
  const source = readFileSync(join(root, 'src', 'main', 'update', 'release.ts'), 'utf8');
  const m = /UPDATE_PUBLIC_KEY\s*=\s*'([A-Za-z0-9+/=]+)'/.exec(source);
  if (!m) throw new Error('UPDATE_PUBLIC_KEY not found in src/main/update/release.ts');
  return m[1];
}

export function signChecksums(text, privatePem, publicBase64) {
  const key = createPrivateKey(privatePem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the update key must be Ed25519');
  const signature = sign(null, Buffer.from(text, 'utf8'), key);
  const pub = createPublicKey({
    key: Buffer.from(publicBase64, 'base64'),
    format: 'der',
    type: 'spki',
  });
  if (!verify(null, Buffer.from(text, 'utf8'), pub, signature)) {
    throw new Error('UPDATE_SIGNING_KEY does not match the public key in the app');
  }
  return signature.toString('base64');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  const pem = process.env.UPDATE_SIGNING_KEY;
  if (!file) throw new Error('usage: node scripts/sign-checksums.mjs <SHA256SUMS>');
  if (!pem) throw new Error('UPDATE_SIGNING_KEY is not set; the release cannot be signed');
  const signature = signChecksums(readFileSync(file, 'utf8'), pem, appPublicKey());
  writeFileSync(`${file}.sig`, `${signature}\n`);
  console.log(`signed ${file}`);
}
