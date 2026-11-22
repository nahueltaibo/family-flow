import { buildApp } from './app.js';
import { startOutsideRefresher } from './calendar.js';
import { backupDaily } from './backup.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/index.js';
import { startScheduler } from './scheduler.js';

const HOUR_MS = 60 * 60 * 1000;

const config = loadConfig();
const db = openDatabase(config.dbFile);
const app = buildApp({ db, logger: true });

// Hourly check, one snapshot per day: a restart never skips a day.
const runBackup = () => {
  try {
    const { file, created } = backupDaily(db, config.backupDir, { keep: config.backupKeep });
    if (created) app.log.info({ file }, 'database backup written');
  } catch (err) {
    app.log.error(err, 'database backup failed');
  }
};
runBackup();
const backupTimer = setInterval(runBackup, HOUR_MS);
const stopScheduler = startScheduler(app);
const stopRefresher = startOutsideRefresher(app);

const shutdown = async (signal) => {
  app.log.info({ signal }, 'shutting down');
  clearInterval(backupTimer);
  stopScheduler();
  stopRefresher();
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ host: config.host, port: config.port });
