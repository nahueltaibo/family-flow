import { appendFileSync } from 'node:fs';
import { buildApp } from './app.js';
import { startOutsideRefresher } from './calendar.js';
import { backupDaily } from './backup.js';
import { rateLimiter } from './ratelimit.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/index.js';
import { startMailAgent } from './mail/agent.js';
import { askClaude } from './mail/claude.js';
import { gmailInbox, gmailMailer, gmailSender, gmailTransport } from './mail/gmail.js';
import { startScheduler } from './scheduler.js';
import { fcmSender, loadFcmAccount, loadVapidKeys, webPushSender } from './notify.js';
import { loadSecretKey } from './secrets.js';

const HOUR_MS = 60 * 60 * 1000;

const config = loadConfig();
const db = openDatabase(config.dbFile);
const send = config.mail?.send;
const transport = !config.mail ? null : send
  ? gmailTransport({ user: send.user, password: send.password, host: send.host, port: send.port })
  : gmailTransport({ user: config.mail.user, password: config.mail.password, host: config.mail.smtpHost });
// Mail sent through another service comes from its own address; replies still reach the family's inbox.
const mailFrom = send?.from ?? config.mail?.user;
const replyTo = send ? config.mail.address : null;
// Mail goes out from the Gmail account itself: it can't send as the forwarding address without extra setup.
const devMailer = async ({ to, subject, text }) => {
  app.log.warn({ to, subject, text }, 'dev mail, not sent');
  if (config.devMailFile) appendFileSync(config.devMailFile, `${JSON.stringify({ to, subject, text })}
`);
};
const vapid = loadVapidKeys(process.env, config.dataDir);
const fcmAccount = loadFcmAccount(process.env);
const app = buildApp({
  db,
  logger: true,
  trustProxy: config.trustedProxies,
  limiter: rateLimiter({ factor: config.rateLimitFactor }),
  push: webPushSender(vapid, `mailto:${config.mail?.address ?? 'family-flow@localhost'}`),
  vapidPublicKey: vapid.publicKey,
  fcm: fcmAccount ? fcmSender(fcmAccount) : null,
  secretKey: loadSecretKey(process.env, config.dataDir),
  mailAddress: config.mailAddress,
  mailer: transport ? gmailMailer(transport, mailFrom, replyTo) : config.devMail ? (m) => devMailer(m) : null,
});

// Hourly check, so the day's snapshot lands within an hour of FF_BACKUP_HOUR and a restart never skips a day.
const runBackup = () => {
  try {
    const { file, created } = backupDaily(db, config.backupDir, { keep: config.backupKeep, hour: config.backupHour });
    if (created) app.log.info({ file }, 'database backup written');
  } catch (err) {
    app.log.error(err, 'database backup failed');
  }
};
if (!config.trustedProxies) app.log.info('no trusted proxies: X-Forwarded-* headers are ignored');
runBackup();
const backupTimer = setInterval(runBackup, HOUR_MS);
const stopScheduler = startScheduler(app);
const stopRefresher = startOutsideRefresher(app);
const stopMail = config.mail
  ? startMailAgent(app, {
    inbox: gmailInbox({ user: config.mail.user, password: config.mail.password, host: config.mail.imapHost }),
    send: gmailSender(transport, mailFrom, replyTo),
    askClaude: (args) => askClaude({ ...config.claude, ...args }),
  }, config.mail.everyMs)
  : () => {};
if (!fcmAccount) app.log.info('Android app push off: set FF_FCM_SERVICE_ACCOUNT to turn it on');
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
