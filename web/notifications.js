import { api, h, timeAgo } from './dom.js';

let open = false;
const pushSupported = () => window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function keyBytes(base64url) {
  const raw = atob(base64url.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(base64url.length / 4) * 4, '='));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function currentSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

async function turnOnPush() {
  const { publicKey } = await api('/push/key');
  if (!publicKey) throw new Error('Phone notifications aren’t set up on this server.');
  if (await Notification.requestPermission() !== 'granted') throw new Error('The browser said no. Allow notifications for this site in its settings.');
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  await api('/push/subscriptions', { method: 'POST', body: sub.toJSON() });
}

async function turnOffPush(sub) {
  await api(`/push/subscriptions?endpoint=${encodeURIComponent(sub.endpoint)}`, { method: 'DELETE' });
  await sub.unsubscribe();
}

/** The bell in the header: a count of unread notices that opens the list. */
export async function bell(ctx) {
  const data = await api('/notifications');
  // A notice that lands while the list is open is seen at once.
  if (open && data.unread) {
    await api('/notifications/read', { method: 'POST' }).catch(() => {});
    data.unread = 0;
  }
  const button = h('button', {
    class: 'btn bell', type: 'button', 'aria-expanded': String(open), 'aria-label': data.unread ? `Notifications, ${data.unread} new` : 'Notifications',
    onclick: () => {
      open = !open;
      ctx.rerender();
    },
  }, '🔔', data.unread ? h('span', { class: 'bell-count' }, String(data.unread)) : null);
  return { button, data };
}

/** The open list, with phone notifications and the evening summary settings. */
export async function notificationsPanel(ctx, data) {
  if (!open) return null;
  const me = ctx.state.member;
  const parent = me.role !== 'kid';
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const run = (fn) => async (e) => {
    e?.preventDefault();
    error.hidden = true;
    try {
      await fn();
      ctx.rerender();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    }
  };

  const list = data.notifications.length
    ? data.notifications.map((n) => h('div', { class: `item notice${n.read ? '' : ' unread'}` },
      h('div', { class: 'grow' },
        h('div', {}, n.title),
        n.body ? h('div', { class: 'muted small notice-body' }, n.body) : null),
      h('span', { class: 'muted small' }, timeAgo(n.at))))
    : h('p', { class: 'muted' }, 'Nothing yet.');

  const settings = [];
  if (pushSupported()) {
    const sub = await currentSubscription();
    settings.push(sub
      ? h('button', { class: 'btn', type: 'button', onclick: run(() => turnOffPush(sub)) }, 'Turn off notifications on this device')
      : h('button', { class: 'btn btn-primary', type: 'button', onclick: run(turnOnPush) }, 'Turn on notifications on this device'));
  } else {
    settings.push(h('p', { class: 'muted small' }, 'This browser can’t get notifications here. They need the app opened over https.'));
  }
  if (parent) {
    const box = h('input', { type: 'checkbox', checked: data.summaryEmail, onchange: run(() => api('/notifications/preferences', { method: 'PUT', body: { summaryEmail: box.checked } })) });
    settings.push(h('label', { class: 'row small' }, box, 'Email me the evening summary (to a confirmed address)'));
  }
  if (me.role === 'admin') {
    const time = h('input', { type: 'time', required: true, value: data.summaryTime });
    settings.push(h('form', { class: 'row', onsubmit: run(() => api('/household/summary', { method: 'PUT', body: { time: time.value } })) },
      h('label', { class: 'grow small' }, 'Evening summary at ', time),
      h('button', { class: 'btn', type: 'submit' }, 'Save')));
  }

  return h('section', { class: 'panel', 'aria-label': 'Notifications' },
    h('h2', {}, 'Notifications'), list, h('div', { class: 'notice-settings' }, settings), error);
}
