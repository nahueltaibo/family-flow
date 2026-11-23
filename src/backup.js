import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const PREFIX = 'family-flow-';
const MAGIC = Buffer.from('FFB1');
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const deriveKey = (passphrase, salt) => promisify(scrypt)(passphrase, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

/**
 * Writes one consistent snapshot per day with VACUUM INTO and keeps the newest `keep`.
 * The homelab's nightly backup copies this folder, never the live WAL files.
 */
export function backupDaily(db, dir, { keep = 7, now = new Date() } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${PREFIX}${now.toISOString().slice(0, 10)}.db`);
  let created = false;
  if (!fs.existsSync(file)) {
    db.prepare('VACUUM INTO ?').run(file);
    created = true;
  }
  const snapshots = fs.readdirSync(dir).filter((f) => f.startsWith(PREFIX) && f.endsWith('.db')).sort();
  for (const old of snapshots.slice(0, Math.max(0, snapshots.length - keep))) {
    fs.rmSync(path.join(dir, old));
  }
  return { file, created };
}

/** Encrypts a file with AES-256-GCM under a key derived from the passphrase: magic, salt, IV, data, tag. */
export async function encryptFile(source, target, passphrase) {
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', await deriveKey(passphrase, salt), iv);
  const data = Buffer.concat([cipher.update(fs.readFileSync(source)), cipher.final()]);
  // Written beside the target first, so a half-copied file never looks like a backup.
  fs.writeFileSync(`${target}.part`, Buffer.concat([MAGIC, salt, iv, data, cipher.getAuthTag()]));
  fs.renameSync(`${target}.part`, target);
}

/** Reverses encryptFile. Throws if the passphrase is wrong or the file was changed. */
export async function decryptFile(source, target, passphrase) {
  const all = fs.readFileSync(source);
  if (!all.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not a Family Flow backup.');
  let at = MAGIC.length;
  const salt = all.subarray(at, (at += SALT_BYTES));
  const iv = all.subarray(at, (at += IV_BYTES));
  const data = all.subarray(at, all.length - TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', await deriveKey(passphrase, salt), iv);
  decipher.setAuthTag(all.subarray(all.length - TAG_BYTES));
  fs.writeFileSync(target, Buffer.concat([decipher.update(data), decipher.final()]));
}

/**
 * Copies the newest snapshot, encrypted, into `copyDir`: a folder mounted from another machine.
 * Hourly like the snapshot, so a missed night is caught up. Keeps the newest `keep` copies there.
 */
export async function copyOffsite(backupDir, copyDir, passphrase, { keep = 30 } = {}) {
  const snapshots = fs.readdirSync(backupDir).filter((f) => f.startsWith(PREFIX) && f.endsWith('.db')).sort();
  const newest = snapshots.at(-1);
  if (!newest) return { file: null, copied: false };
  fs.mkdirSync(copyDir, { recursive: true });
  const file = path.join(copyDir, `${newest}.enc`);
  let copied = false;
  if (!fs.existsSync(file)) {
    await encryptFile(path.join(backupDir, newest), file, passphrase);
    copied = true;
  }
  const copies = fs.readdirSync(copyDir).filter((f) => f.startsWith(PREFIX) && f.endsWith('.db.enc')).sort();
  for (const old of copies.slice(0, Math.max(0, copies.length - keep))) fs.rmSync(path.join(copyDir, old));
  return { file, copied };
}
