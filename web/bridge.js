// The Android app's side of the page. The app adds `FamilyFlowApp` only on
// Family Flow's own address, so in a browser none of this exists.

const port = globalThis.FamilyFlowApp ?? null;
const waiting = new Map();
let next = 0;

if (port) {
  port.onmessage = (event) => {
    let reply;
    try {
      reply = JSON.parse(event.data);
    } catch {
      return;
    }
    waiting.get(reply.id)?.(reply);
    waiting.delete(reply.id);
  };
}

/** True inside the Android app. */
export const inApp = () => port !== null;

/**
 * Asks the app for something: 'status' or 'enable' for notifications, 'tablet' to check the
 * tablet lock in with the server now, or 'tablet.allow' for the Android setting it still needs.
 * Resolves to its answer, like { permission: 'granted', token }, or fails with the app's error.
 */
export function ask(op) {
  if (!port) return Promise.reject(new Error('This only works in the Family Flow app.'));
  return new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error('The app didn’t answer.'));
    }, 60_000);
    waiting.set(id, (reply) => {
      clearTimeout(timer);
      if (reply.error) reject(new Error(reply.error));
      else resolve(reply);
    });
    port.postMessage(JSON.stringify({ id, op }));
  });
}
