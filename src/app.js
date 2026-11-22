import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { lookup } from 'node:dns/promises';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { registerCatalog } from './agent.js';
import { registerAuth } from './auth.js';
import { secretBox } from './secrets.js';
import { createEventBus } from './events.js';
import agentRoutes from './routes/agent.js';
import aiRoutes from './routes/ai.js';
import auditRoutes from './routes/audit.js';
import dayRoutes from './routes/days.js';
import eventRoutes from './routes/events.js';
import deviceRoutes from './routes/devices.js';
import healthRoutes from './routes/health.js';
import listRoutes from './routes/lists.js';
import mailRoutes from './routes/mail.js';
import mcpRoutes from './routes/mcp.js';
import meRoutes from './routes/me.js';
import memberRoutes from './routes/members.js';
import rewardRoutes from './routes/rewards.js';
import routineRoutes from './routes/routines.js';
import sessionRoutes from './routes/session.js';
import setupRoutes from './routes/setup.js';
import streamRoutes from './routes/stream.js';
import taskRoutes from './routes/tasks.js';
import weatherRoutes from './routes/weather.js';

const WEB_DIR = fileURLToPath(new URL('../web/', import.meta.url));

/** Builds the app without listening, so tests can drive it with inject(). */
export function buildApp({ db, events = createEventBus(), logger = false, now = Date.now, net = { fetch: globalThis.fetch, lookup }, mailAddress = null, mailer = null, secretKey = randomBytes(32) } = {}) {
  // trustProxy: a TLS proxy in front tells us the request was HTTPS, which sets Secure cookies.
  // Unknown fields are refused, not dropped, so a request never half-succeeds silently.
  const app = Fastify({ logger, trustProxy: true, ajv: { customOptions: { removeAdditional: false } } });
  app.decorate('db', db);
  app.decorate('events', events);
  app.decorate('now', now);
  // Outside calls (calendar feeds, weather) go through here, so tests can stand in for the network.
  app.decorate('net', net);
  app.decorate('mailAddress', mailAddress);
  app.decorate('mailer', mailer);
  app.decorate('secrets', secretBox(secretKey));
  app.decorate('nowIso', () => new Date(now()).toISOString());
  registerAuth(app);
  registerCatalog(app);

  app.setErrorHandler((err, request, reply) => {
    if (err.validation) return reply.code(400).send({ error: err.message });
    request.log.error(err);
    return reply.code(500).send({ error: 'Something went wrong.' });
  });

  app.register(healthRoutes);
  app.register(setupRoutes);
  app.register(sessionRoutes);
  app.register(memberRoutes);
  app.register(deviceRoutes);
  app.register(auditRoutes);
  app.register(taskRoutes);
  app.register(routineRoutes);
  app.register(dayRoutes);
  app.register(rewardRoutes);
  app.register(eventRoutes);
  app.register(weatherRoutes);
  app.register(listRoutes);
  app.register(agentRoutes);
  app.register(mcpRoutes);
  app.register(mailRoutes);
  app.register(meRoutes);
  app.register(aiRoutes);
  app.register(streamRoutes);
  app.register(fastifyStatic, {
    root: WEB_DIR,
    // This version passes Fastify's reply, not the raw response.
    setHeaders(reply, filePath) {
      if (filePath.endsWith('sw.js')) reply.header('cache-control', 'no-cache');
      if (filePath.endsWith('.webmanifest')) reply.header('content-type', 'application/manifest+json');
    },
  });

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found.' });
    return reply.sendFile('index.html');
  });
  return app;
}
