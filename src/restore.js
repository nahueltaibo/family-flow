// Decrypts an off-site backup: FF_BACKUP_PASSPHRASE=... node src/restore.js <copy.db.enc> <out.db>
import { decryptFile } from './backup.js';

const [source, target] = process.argv.slice(2);
if (!source || !target || !process.env.FF_BACKUP_PASSPHRASE) {
  console.error('Usage: FF_BACKUP_PASSPHRASE=... node src/restore.js <copy.db.enc> <out.db>');
  process.exit(2);
}
await decryptFile(source, target, process.env.FF_BACKUP_PASSPHRASE);
console.log(`Wrote ${target}. Stop Family Flow, put it in the data folder as family-flow.db, and start it again.`);
