/** Requests each client address may make per window, by bucket: [count, window in seconds]. */
export const RATE_LIMITS = {
  setup: [10, 15 * 60],
  join: [10, 15 * 60],
  // Codes are six digits; this keeps an admin of one family from guessing another's waiting device.
  pair: [30, 15 * 60],
  inviteLink: [20, 15 * 60],
  invites: [20, 15 * 60],
  signin: [30, 60],
  mcp: [120, 60],
};

const PRUNE_AT = 10_000;

/**
 * A fixed-window counter per bucket and address, kept in memory: a restart forgets it, which is fine at this size.
 * `factor` scales every limit; 0 turns them off.
 */
export function rateLimiter({ now = Date.now, limits = RATE_LIMITS, factor = 1 } = {}) {
  const windows = new Map();
  return {
    hit(bucket, address) {
      const limit = limits[bucket];
      if (!limit || factor === 0) return { ok: true };
      const [count, seconds] = limit;
      const t = now();
      const key = `${bucket} ${address}`;
      if (windows.size > PRUNE_AT) {
        for (const [k, w] of windows) if (w.ends <= t) windows.delete(k);
      }
      let w = windows.get(key);
      if (!w || w.ends <= t) {
        w = { ends: t + seconds * 1000, used: 0 };
        windows.set(key, w);
      }
      w.used += 1;
      if (w.used <= Math.ceil(count * factor)) return { ok: true };
      return { ok: false, retryAfter: Math.ceil((w.ends - t) / 1000) };
    },
  };
}

/** Limits each route that names a bucket in `config.rateLimit`, and every /mcp call, by client address. */
export function registerRateLimits(app, limiter) {
  app.addHook('onRequest', async (request, reply) => {
    const bucket = request.routeOptions.config?.rateLimit ?? (request.url.startsWith('/mcp') ? 'mcp' : null);
    if (!bucket) return;
    const { ok, retryAfter } = limiter.hit(bucket, request.ip);
    if (ok) return;
    request.log.warn({ bucket, ip: request.ip }, 'rate limited');
    return reply.code(429).header('retry-after', String(retryAfter)).send({ error: `Too many tries from here. Try again in ${retryAfter} s.`, retryAfter });
  });
}
