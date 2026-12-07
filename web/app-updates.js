// The Android app's own updates, which it installs from GitHub releases.
// Only the app answers these questions, so in a browser none of this shows.

import { ask, inApp } from './bridge.js';
import { h } from './dom.js';

/**
 * What to say about the app's update, and the button that goes with it:
 * 'check' looks for a newer version, 'install' downloads and installs it.
 */
export function updateLine(update) {
  const v = update?.version;
  switch (update?.status) {
    case 'available':
      return update.waitingForPermission
        ? { text: 'Allow Family Flow to install apps in Android’s settings, then come back here.', action: 'install', label: 'Update' }
        : { text: `Version ${v} is ready to install.`, action: 'install', label: 'Update' };
    case 'downloading':
      return { text: Number.isFinite(update.progress) ? `Downloading version ${v}… ${Math.round(update.progress * 100)}%` : `Downloading version ${v}…` };
    case 'installing':
      return { text: `Installing version ${v}…` };
    case 'failed':
      return v
        ? { text: update.error ?? 'The update failed.', action: 'install', label: 'Try again' }
        : { text: update.error ?? 'Couldn’t check for updates.', action: 'check', label: 'Check again' };
    case 'checking':
      return { text: 'Checking for updates…' };
    case 'up_to_date':
      return { text: 'This is the newest version.', action: 'check', label: 'Check for updates' };
    default:
      return { text: '', action: 'check', label: 'Check for updates' };
  }
}

/**
 * In the app: its version and whether a newer one is out, with a button to
 * check or install. Null in a browser, and in an app too old to answer.
 */
export async function appUpdatesPanel() {
  if (!inApp()) return null;
  let app;
  try {
    app = await ask('app');
  } catch {
    return null;
  }
  if (typeof app?.version !== 'string') return null;
  const panel = h('section', { class: 'panel', 'aria-label': 'App updates' });
  const render = (update, busy) => {
    const line = busy ? updateLine({ status: 'checking' }) : updateLine(update);
    const run = async () => {
      const op = line.action === 'install' ? 'update-install' : 'update-check';
      if (op === 'update-check') render(update, true);
      try {
        const answer = await ask(op);
        render(answer.update);
      } catch (err) {
        render({ status: 'failed', error: err.message });
      }
    };
    panel.replaceChildren(
      h('h2', {}, 'App updates'),
      h('div', { class: 'notice-settings' },
        h('p', { class: 'muted small', style: 'margin:0' }, `Family Flow app ${app.version}`),
        line.text ? h('p', { role: 'status', style: 'margin:0' }, line.text) : null,
        line.action ? h('button', { class: line.action === 'install' ? 'btn btn-primary' : 'btn', type: 'button', onclick: run }, line.label) : null));
    // While it downloads, follow along until the page moves on.
    if (!busy && update?.status === 'downloading') {
      setTimeout(() => {
        if (panel.isConnected) ask('app').then((a) => render(a.update), () => {});
      }, 1000);
    }
  };
  render(app.update);
  return panel;
}
