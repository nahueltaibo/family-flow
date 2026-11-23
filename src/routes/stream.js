// Well under Cloudflare's 100 s timeout, so the tunnel never drops an idle stream.
export const HEARTBEAT_MS = 25_000;

/** Server-sent events: one stream per open page, limited to the device's own household. */
export default async function streamRoutes(app) {
  const open = new Set();
  // Open streams never end on their own, so shutdown would wait on them forever.
  app.addHook('preClose', async () => {
    for (const res of open) res.end();
  });

  // Open to a known device before sign-in, so a waiting device hears its approval.
  app.get('/api/v1/stream', { config: { access: 'device' } }, (request, reply) => {
    const householdId = request.device.household_id;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      // Stops proxies from buffering the stream.
      'x-accel-buffering': 'no',
    });
    res.write('retry: 5000\n\n');
    open.add(res);

    const send = (notice) => notice.householdId === householdId && res.write(`event: ${notice.type}\ndata: ${JSON.stringify(notice)}\n\n`);
    const unsubscribe = app.events.subscribe(send);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    heartbeat.unref();

    res.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
      open.delete(res);
    });
  });
}
