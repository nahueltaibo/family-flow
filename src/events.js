import { EventEmitter } from 'node:events';

/**
 * In-process bus for change notices. Notices carry ids, never record contents,
 * so a page refetches through the API and its permission checks.
 */
export function createEventBus() {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  return {
    publish(type, { householdId, id } = {}) {
      emitter.emit('notice', { type, householdId, id, at: new Date().toISOString() });
    },
    subscribe(listener) {
      emitter.on('notice', listener);
      return () => emitter.off('notice', listener);
    },
  };
}
