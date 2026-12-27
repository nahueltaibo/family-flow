import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { lookup } from 'node:dns/promises';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { registerCatalog } from './agent.js';
import { registerAuth } from './auth.js';
import { rateLimiter, registerRateLimits } from './ratelimit.js';
import { secretBox } from './secrets.js';
import { watchSummaries } from './summaries.js';
import { createEventBus } from './events.js';
import agentRoutes from './routes/agent.js';
import aiRoutes from './routes/ai.js';
import auditRoutes from './routes/audit.js';
import dayRoutes from './routes/days.js';
import eventRoutes from './routes/events.js';
import deviceRoutes from './routes/devices.js';
import healthRoutes from './routes/health.js';
import familyRoutes from './routes/families.js';
import inviteRoutes from './routes/invites.js';
import jobRoutes from './routes/jobs.js';
import mailRoutes from './routes/mail.js';
import mcpRoutes from './routes/mcp.js';
import notificationRoutes from './routes/notifications.js';
import upcomingRoutes from './routes/upcoming.js';
import displayRoutes from './routes/display.js';
import meRoutes from './routes/me.js';
import memberRoutes from './routes/members.js';
import rewardRoutes from './routes/rewards.js';
import routineRoutes from './routes/routines.js';
import sessionRoutes from './routes/session.js';
import setupRoutes from './routes/setup.js';
import inviteAcceptRoutes from './routes/invites-accept.js';
import streamRoutes from './routes/stream.js';
import tabletRoutes from './routes/tablets.js';
import taskRoutes from './routes/tasks.js';
import weatherRoutes from './routes/weather.js';

const WEB_DIR = fileURLToPath(new URL('../web/', import.meta.url));

/** Schema errors in plain words: "tokens must be at least 1000", not "body/tokens must be >= 1000". */
export function plainValidation(errors) {
  return errors.map((e) => {
    const field = (e.instancePath || '').split('/').filter(Boolean).join(' ') || 'The request';
    switch (e.keyword) {
      case 'required': return `${e.params.missingProperty} is missing.`;
      case 'additionalProperties': return `${e.params.additionalProperty} isn’t something this takes.`;
      case 'minimum': return `${field} must be at least ${e.params.limit}.`;
      case 'maximum': return `${field} must be at most ${e.params.limit}.`;
      case 'minLength': return e.params.limit === 1 ? `${field} can’t be empty.` : `${field} must be at least ${e.params.limit} characters.`;
      case 'maxLength': return `${field} must be at most ${e.params.limit} characters.`;
      case 'pattern': case 'format': return `${field} isn’t in the right format.`;
      case 'enum': return `${field} must be one of: ${e.params.allowedValues.join(', ')}.`;
      case 'type': return `${field} must be a ${e.params.type}.`;
      default: return `${field} ${e.message}.`;
    }
  })[0];
}

/** Builds the app without listening, so tests can drive it with inject(). */
export function buildApp({ db, events = createEventBus(), logger = false, now = Date.now, net = { fetch: globalThis.fetch, lookup }, mailAddress = null, mailer = null, secretKey = randomBytes(32), push = null, vapidPublicKey = null, fcm = null, trustProxy = false, limiter = rateLimiter({ now }) } = {}) {
  // Only the listed proxies may say who the client is and that it came over HTTPS; anyone else could lie.
  // Unknown fields are refused, not dropped, so a request never half-succeeds silently.
  const app = Fastify({ logger, trustProxy, ajv: { customOptions: { removeAdditional: false } } });
  app.decorate('db', db);
  app.decorate('events', events);
  app.decorate('now', now);
  // Outside calls (calendar feeds, weather) go through here, so tests can stand in for the network.
  app.decorate('net', net);
  app.decorate('mailAddress', mailAddress);
  app.decorate('mailer', mailer);
  app.decorate('secrets', secretBox(secretKey));
  app.decorate('push', push);
  app.decorate('vapidPublicKey', vapidPublicKey);
  // The Android app's push, through Firebase Cloud Messaging: null when it isn't set up.
  app.decorate('fcm', fcm);
  app.decorate('pendingPushes', null);
  app.decorate('pendingSummaries', null);
  app.decorate('nowIso', () => new Date(now()).toISOString());
  registerRateLimits(app, limiter);
  registerAuth(app);
  watchSummaries(app);
  registerCatalog(app);

  // An empty JSON body, like a DELETE that says it's JSON, is no body rather than an error.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    if (!body.trim()) return done(null, undefined);
    try {
      done(null, JSON.parse(body));
    } catch {
      done(Object.assign(new Error('That isn’t valid JSON.'), { statusCode: 400 }));
    }
  });

  app.setErrorHandler((err, request, reply) => {
    if (err.validation) return reply.code(400).send({ error: plainValidation(err.validation) });
    if (err.statusCode >= 400 && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    request.log.error(err);
    return reply.code(500).send({ error: 'Something went wrong.' });
  });

  app.register(healthRoutes);
  app.register(setupRoutes);
  app.register(inviteAcceptRoutes);
  app.register(sessionRoutes);
  app.register(memberRoutes);
  app.register(deviceRoutes);
  app.register(inviteRoutes);
  app.register(familyRoutes);
  app.register(auditRoutes);
  app.register(taskRoutes);
  app.register(jobRoutes);
  app.register(routineRoutes);
  app.register(dayRoutes);
  app.register(rewardRoutes);
  app.register(tabletRoutes);
  app.register(eventRoutes);
  app.register(weatherRoutes);
  app.register(agentRoutes);
  app.register(mcpRoutes);
  app.register(mailRoutes);
  app.register(meRoutes);
  app.register(aiRoutes);
  app.register(notificationRoutes);
  app.register(upcomingRoutes);
  app.register(displayRoutes);
  app.register(streamRoutes);
  app.register(fastifyStatic, {
    root: WEB_DIR,
    // This version passes Fastify's reply, not the raw response.
    // no-cache, not max-age=0: Cloudflare's Browser Cache TTL rewrites max-age=0 to hours,
    // so phones kept old code after a deploy. It leaves no-cache alone.
    setHeaders(reply, filePath) {
      reply.header('cache-control', 'no-cache');
      if (filePath.endsWith('.webmanifest')) reply.header('content-type', 'application/manifest+json');
    },
  });

  // The wall display's own light page; everything else is the app.
  app.get('/display', (request, reply) => reply.sendFile('display.html'));

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found.' });
    return reply.sendFile('index.html');
  });
  return app;
}
