import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The server's key for secrets at rest: FF_SECRET_KEY (32 bytes, base64), or a
 * key file made once in the data folder. With the file, a stolen database
 * alone isn't enough, but a stolen data folder is; prefer the variable.
 */
export function loadSecretKey(env, dataDir) {
  if (env.FF_SECRET_KEY) {
    const key = Buffer.from(env.FF_SECRET_KEY, 'base64');
    if (key.length !== 32) throw new Error('FF_SECRET_KEY must be 32 bytes, base64');
    return key;
  }
  const file = path.join(dataDir, 'secret.key');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, randomBytes(32).toString('base64'), { mode: 0o600 });
  }
  return Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
}

/** AES-256-GCM: iv, tag and ciphertext together, base64. Tampering fails to decrypt. */
export function secretBox(key) {
  return {
    encrypt(text) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
    },
    decrypt(box) {
      const raw = Buffer.from(box, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}
