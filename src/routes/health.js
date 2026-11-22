import fs from 'node:fs';

const { version } = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

export default async function healthRoutes(app) {
  app.get('/healthz', async () => {
    app.db.prepare('SELECT 1').get();
    return { ok: true };
  });

  app.get('/api/v1/meta', { config: { access: 'public' } }, async () => ({ name: 'Family Flow', version, apiVersion: 1 }));
}
