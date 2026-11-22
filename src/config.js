import path from 'node:path';

export function loadConfig(env = process.env) {
  const dataDir = path.resolve(env.FF_DATA_DIR ?? 'data');
  return {
    host: env.HOST ?? '0.0.0.0',
    port: Number(env.PORT ?? 8071),
    dataDir,
    dbFile: path.join(dataDir, 'family-flow.db'),
    backupDir: path.join(dataDir, 'backups'),
    backupKeep: Number(env.FF_BACKUP_KEEP ?? 7),
  };
}
