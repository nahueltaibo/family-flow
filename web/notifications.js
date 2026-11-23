import { api, h, timeAgo } from './dom.js';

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

/** The bell: how many notices are new. Pressing it opens the Notifications tab. */
export async function bell(ctx) {
  const data = await api('/notifications');
  const button = h('button', {
    class: 'btn bell', type: 'button', 'aria-label': data.unread ? `Notifications, ${data.unread} new` : 'Notifications',
    onclick: () => ctx.openNotifications(),
  }, '🔔', data.unread ? h('span', { class: 'bell-count' }, String(data.unread)) : null);
  return { button, data };
}

// The archive is fetched only while it's open, and stays open across redraws.
let archiveOpen = false;

const noticeRow = (n, extra) => h('div', { class: `item notice${n.read ? '' : ' unread'}` },
  h('div', { class: 'grow' },
    h('div', {}, n.title),
    n.body ? h('div', { class: 'muted small notice-body' }, n.body) : null),
  h('span', { class: 'muted small nowrap' }, timeAgo(n.at)),
  extra);

/**
 * The Notifications tab: what's new, the archive, and the settings for phone
 * notices and the evening summary. Opening it marks everything read.
 */
export async function notificationsPage(ctx, data) {
  if (data.unread) await api('/notifications/read', { method: 'POST' }).catch(() => {});
  const me = ctx.state.member;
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

  const archive = (n) => h('button', { class: 'btn btn-ghost', type: 'button', 'aria-label': `Archive: ${n.title}`, onclick: run(() => api(`/notifications/${n.id}/archive`, { method: 'POST' })) }, 'Archive');
  const archived = archiveOpen ? (await api('/notifications?archived=true')).notifications : [];
  const latest = h('section', { class: 'panel', 'aria-label': 'New notifications' },
    h('h2', {}, 'Notifications'),
    data.notifications.length ? data.notifications.map((n) => noticeRow(n, archive(n))) : h('p', { class: 'muted' }, 'Nothing new.'),
    h('p', { class: 'muted small' }, 'Notices move to the archive after a day, and the archive keeps them for 30 days.'),
    data.archivedCount > 0 && h('details', {
      class: 'history', open: archiveOpen,
      ontoggle: (e) => { if (e.currentTarget.open !== archiveOpen) { archiveOpen = e.currentTarget.open; ctx.rerender(); } },
    },
    h('summary', {}, `Archived (${data.archivedCount})`),
    archived.map((n) => noticeRow(n))),
    error);

  const settings = [];
  if (pushSupported()) {
    const sub = await currentSubscription();
    settings.push(sub
      ? h('button', { class: 'btn', type: 'button', onclick: run(() => turnOffPush(sub)) }, 'Turn off notifications on this device')
      : h('button', { class: 'btn btn-primary', type: 'button', onclick: run(turnOnPush) }, 'Turn on notifications on this device'));
  } else {
    settings.push(h('p', { class: 'muted small' }, 'This browser can’t get notifications here. They need the app opened over https.'));
  }
  if (me.role !== 'kid') {
    const box = h('input', { type: 'checkbox', checked: data.summaryEmail, onchange: run(() => api('/notifications/preferences', { method: 'PUT', body: { summaryEmail: box.checked } })) });
    settings.push(h('label', { class: 'row small' }, box, 'Email me the evening summary (to a confirmed address)'));
  }
  if (me.role === 'admin') {
    const time = h('input', { type: 'time', required: true, value: data.summaryTime });
    settings.push(h('form', { class: 'row', onsubmit: run(() => api('/household/summary', { method: 'PUT', body: { time: time.value } })) },
      h('label', { class: 'grow small' }, 'Evening summary at ', time),
      h('button', { class: 'btn', type: 'submit' }, 'Save')));
  }
  return [latest, h('section', { class: 'panel', 'aria-label': 'Notification settings' }, h('h2', {}, 'Settings'), h('div', { class: 'notice-settings' }, settings))];
}
