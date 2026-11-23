import { buildApp } from './app.js';
import { startOutsideRefresher } from './calendar.js';
import { backupDaily, copyOffsite } from './backup.js';
import { rateLimiter } from './ratelimit.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/index.js';
import { startMailAgent } from './mail/agent.js';
import { askClaude } from './mail/claude.js';
import { gmailInbox, gmailMailer, gmailSender, gmailTransport } from './mail/gmail.js';
import { startScheduler } from './scheduler.js';
import { loadVapidKeys, webPushSender } from './notify.js';
import { loadSecretKey } from './secrets.js';

const HOUR_MS = 60 * 60 * 1000;

const config = loadConfig();
const db = openDatabase(config.dbFile);
const transport = config.mail ? gmailTransport({ user: config.mail.user, password: config.mail.password, host: config.mail.smtpHost }) : null;
// Mail goes out from the Gmail account itself: it can't send as the forwarding address without extra setup.
const devMailer = async ({ to, subject, text }) => app.log.warn({ to, subject, text }, 'dev mail, not sent');
const vapid = loadVapidKeys(process.env, config.dataDir);
const app = buildApp({
  db,
  logger: true,
  trustProxy: config.trustedProxies,
  limiter: rateLimiter({ factor: config.rateLimitFactor }),
  push: webPushSender(vapid, `mailto:${config.mail?.address ?? 'family-flow@localhost'}`),
  vapidPublicKey: vapid.publicKey,
  secretKey: loadSecretKey(process.env, config.dataDir),
  mailAddress: config.mail?.address ?? (config.devMail ? 'flow@localhost' : null),
  mailer: transport ? gmailMailer(transport, config.mail.user) : config.devMail ? (m) => devMailer(m) : null,
});

// Hourly check, one snapshot per day: a restart never skips a day.
const runBackup = async () => {
  try {
    const { file, created } = backupDaily(db, config.backupDir, { keep: config.backupKeep });
    if (created) app.log.info({ file }, 'database backup written');
  } catch (err) {
    app.log.error(err, 'database backup failed');
  }
  if (!config.backupCopy) return;
  try {
    const { file, copied } = await copyOffsite(config.backupDir, config.backupCopy.dir, config.backupCopy.passphrase, { keep: config.backupCopy.keep });
    if (copied) app.log.info({ file }, 'encrypted backup copied off-site');
  } catch (err) {
    app.log.error(err, 'off-site backup copy failed');
  }
};
if (config.backupCopyHalfSet) app.log.warn('off-site backup off: set both FF_BACKUP_COPY_DIR and FF_BACKUP_PASSPHRASE');
if (!config.trustedProxies) app.log.info('no trusted proxies: X-Forwarded-* headers are ignored');
runBackup();
const backupTimer = setInterval(runBackup, HOUR_MS);
const stopScheduler = startScheduler(app);
const stopRefresher = startOutsideRefresher(app);
const stopMail = config.mail
  ? startMailAgent(app, {
    inbox: gmailInbox({ user: config.mail.user, password: config.mail.password, host: config.mail.imapHost }),
    send: gmailSender(transport, config.mail.user),
    askClaude: (args) => askClaude({ ...config.claude, ...args }),
  }, config.mail.everyMs)
  : () => {};
if (!config.mail) app.log.info('mail agent off: set FF_MAIL_USER and FF_MAIL_PASSWORD to turn it on');

const shutdown = async (signal) => {
  app.log.info({ signal }, 'shutting down');
  clearInterval(backupTimer);
  stopScheduler();
  stopRefresher();
  stopMail();
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ host: config.host, port: config.port });
