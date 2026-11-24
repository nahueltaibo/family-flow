import path from 'node:path';
import { parseTrustedProxies } from './net.js';

export function loadConfig(env = process.env) {
  if (env.FF_SMTP_HOST && !(env.FF_SMTP_USER && env.FF_SMTP_PASSWORD && env.FF_MAIL_FROM)) {
    throw new Error('FF_SMTP_HOST needs FF_SMTP_USER, FF_SMTP_PASSWORD and FF_MAIL_FROM too.');
  }
  const backupHour = Number(env.FF_BACKUP_HOUR || 2);
  if (!Number.isInteger(backupHour) || backupHour < 0 || backupHour > 23) {
    throw new Error(`FF_BACKUP_HOUR must be a whole hour from 0 to 23, got "${env.FF_BACKUP_HOUR}"`);
  }
  const dataDir = path.resolve(env.FF_DATA_DIR ?? 'data');
  return {
    host: env.HOST ?? '0.0.0.0',
    port: Number(env.PORT ?? 8071),
    dataDir,
    dbFile: path.join(dataDir, 'family-flow.db'),
    backupDir: path.join(dataDir, 'backups'),
    backupKeep: Number(env.FF_BACKUP_KEEP ?? 7),
    backupHour,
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
      // Outgoing mail through another SMTP service (Resend), from a domain it signs for. Gmail still receives.
      send: env.FF_SMTP_HOST ? {
        host: env.FF_SMTP_HOST,
        port: Number(env.FF_SMTP_PORT ?? 465),
        user: env.FF_SMTP_USER,
        password: env.FF_SMTP_PASSWORD,
        from: env.FF_MAIL_FROM,
      } : null,
    } : null,
    // The address people email. With FF_DEV_MAIL it's only shown, since no inbox is read.
    mailAddress: env.FF_MAIL_USER && env.FF_MAIL_PASSWORD ? env.FF_MAIL_ADDRESS || env.FF_MAIL_USER
      : env.FF_DEV_MAIL === '1' ? env.FF_MAIL_ADDRESS || 'family@localhost' : null,
    claude: { bin: env.CLAUDE_BIN || 'claude', model: env.CLAUDE_MODEL || 'sonnet' },
    // Local testing only: mail the app sends is printed to the log instead, and no inbox is read.
    devMail: env.FF_DEV_MAIL === '1',
    // With FF_DEV_MAIL, also append each mail as a JSON line here, so e2e tests can read codes and links.
    devMailFile: env.FF_DEV_MAIL_FILE || null,
  };
}
