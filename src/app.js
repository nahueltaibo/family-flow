import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { fileURLToPath } from 'node:url';
import { createEventBus } from './events.js';
import healthRoutes from './routes/health.js';
import setupRoutes from './routes/setup.js';
import streamRoutes from './routes/stream.js';

const WEB_DIR = fileURLToPath(new URL('../web/', import.meta.url));

/** Builds the app without listening, so tests can drive it with inject(). */
export function buildApp({ db, events = createEventBus(), logger = false } = {}) {
  const app = Fastify({ logger });
  app.decorate('db', db);
  app.decorate('events', events);

  app.setErrorHandler((err, request, reply) => {
    if (err.validation) return reply.code(400).send({ error: err.message });
    request.log.error(err);
    return reply.code(500).send({ error: 'Something went wrong.' });
  });

  app.register(healthRoutes);
  app.register(setupRoutes);
  app.register(streamRoutes);
  app.register(fastifyStatic, { root: WEB_DIR });

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found.' });
    return reply.sendFile('index.html');
  });
  return app;
}
