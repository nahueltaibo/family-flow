import path from 'node:path';
import { parseTrustedProxies } from './net.js';

export function loadConfig(env = process.env) {
  const dataDir = path.resolve(env.FF_DATA_DIR ?? 'data');
  return {
    host: env.HOST ?? '0.0.0.0',
    port: Number(env.PORT ?? 8071),
    dataDir,
    dbFile: path.join(dataDir, 'family-flow.db'),
    backupDir: path.join(dataDir, 'backups'),
    backupKeep: Number(env.FF_BACKUP_KEEP ?? 7),
    // The off-site copy stays off until both are set: a folder from another machine, and the passphrase that seals it.
    backupCopy: env.FF_BACKUP_COPY_DIR && env.FF_BACKUP_PASSPHRASE ? {
      dir: path.resolve(env.FF_BACKUP_COPY_DIR),
      passphrase: env.FF_BACKUP_PASSPHRASE,
      keep: Number(env.FF_BACKUP_COPY_KEEP ?? 30),
    } : null,
    backupCopyHalfSet: Boolean(env.FF_BACKUP_COPY_DIR) !== Boolean(env.FF_BACKUP_PASSPHRASE),
    trustedProxies: parseTrustedProxies(env.FF_TRUSTED_PROXIES),
    rateLimitFactor: Number(env.FF_RATE_LIMIT_FACTOR ?? 1),
    // The mail agent stays off until a mailbox and its password are set.
    mail: env.FF_MAIL_USER && env.FF_MAIL_PASSWORD ? {
      address: env.FF_MAIL_ADDRESS || env.FF_MAIL_USER,
      user: env.FF_MAIL_USER,
      password: env.FF_MAIL_PASSWORD.replace(/\s+/g, ''),
      imapHost: env.FF_MAIL_IMAP_HOST || 'imap.gmail.com',
      smtpHost: env.FF_MAIL_SMTP_HOST || 'smtp.gmail.com',
      everyMs: Number(env.FF_MAIL_EVERY_S ?? 60) * 1000,
    } : null,
    claude: { bin: env.CLAUDE_BIN || 'claude', model: env.CLAUDE_MODEL || 'sonnet' },
    // Local testing only: mail the app sends is printed to the log instead, and no inbox is read.
    devMail: env.FF_DEV_MAIL === '1',
  };
}
