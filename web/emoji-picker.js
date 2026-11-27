import { api, h } from './dom.js';
import { ALL_EMOJI, EMOJI_GROUPS, QUICK, emojiName } from './emoji.js';

const ROW_SIZE = 7;
let dialogCount = 0;

const unique = (list) => [...new Set(list.filter(Boolean))];

/** Icons from `items`, most used first. */
const byUse = (items) => {
  const counts = new Map();
  for (const { icon } of items) if (icon) counts.set(icon, (counts.get(icon) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([icon]) => icon);
};

/** The family's task icons, most used first. */
export const usedTaskIcons = () => api('/routines').then((r) => byUse(r.routines)).catch(() => []);
/** The icons on the family's rewards, most used first. */
export const usedRewardIcons = () => api('/rewards/catalog').then((r) => byUse(r.items)).catch(() => []);

/** Each search term must start one of the emoji's words: "br te" finds 🦷 "teeth tooth brush". */
export function searchEmoji(query, list = ALL_EMOJI) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  return list.filter(({ emoji, words }) => {
    const mine = words.split(' ');
    return terms.every((t) => t === emoji || mine.some((w) => w.startsWith(t)));
  });
}

/**
 * The form's icon row: the family's most-used icons, then starters, then More…
 * which opens the picker. `value()` reads the choice. The task form uses the
 * defaults; another form passes its own starters, where its icons were used
 * before, and the picker's options (see openEmojiDialog).
 */
export function iconPicker(selected, { quick = QUICK, used: loadUsed = usedTaskIcons, onChange = () => {}, ...options } = {}) {
  let icon = selected || quick[0];
  const choose = (i) => { icon = i; paint(); box.querySelector('[aria-checked="true"]')?.focus(); onChange(i); };
  let used = [];
  const box = h('div', { class: 'icons', role: 'radiogroup', 'aria-label': 'Icon' });
  const more = h('button', {
    class: 'icon-more', type: 'button', 'aria-haspopup': 'dialog',
    onclick: () => openEmojiDialog({ ...options, selected: icon, used, onPick: choose }),
  }, 'More…');
  const paint = () => {
    const base = unique([...used, ...quick]).slice(0, ROW_SIZE);
    const row = base.includes(icon) ? base : [icon, ...base.slice(0, ROW_SIZE - 1)];
    box.replaceChildren(...row.map((i) => h('button', {
      class: 'icon-choice', type: 'button', role: 'radio', 'aria-checked': String(i === icon), 'aria-label': emojiName(i),
      onclick: () => choose(i),
    }, i)), more);
  };
  paint();
  loadUsed().then((list) => { used = list; paint(); });
  box.value = () => icon;
  return box;
}

/**
 * A modal dialog of every emoji by group, with a search. Calls `onPick(emoji)`, or nothing when closed.
 * `lead` puts those groups first, and `placeholder` and `hint` word the search for the form it's in.
 */
export function openEmojiDialog({
  selected, used = [], onPick, lead = [],
  placeholder = 'Search: dog, teeth, bed…', hint = 'Try a job word, like feed, wash or read.',
}) {
  const id = `emoji-dialog-${++dialogCount}`;
  const rank = (g) => (lead.includes(g.key) ? lead.indexOf(g.key) : lead.length);
  const groups = [
    used.length && { key: 'used', short: 'Used before', label: 'Used before', items: used.map((e) => [e]) },
    ...[...EMOJI_GROUPS].sort((a, b) => rank(a) - rank(b)),
  ].filter(Boolean);

  const search = h('input', {
    type: 'search', class: 'emoji-search', placeholder, autocomplete: 'off', enterKeyHint: 'done',
    'aria-label': 'Search emoji', 'aria-controls': `${id}-body`,
    oninput: () => paint(),
    onkeydown: (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        const first = body.querySelector('.emoji-choice');
        if (search.value.trim() && first) pick(first.textContent);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        focusChoice(body.querySelector('.emoji-choice'));
      }
    },
  });
  const status = h('p', { class: 'small muted emoji-status', role: 'status' });
  const body = h('div', { class: 'emoji-body', id: `${id}-body`, onkeydown: moveFocus });
  const jumps = h('div', { class: 'emoji-jumps', role: 'group', 'aria-label': 'Jump to a group' }, groups.map((g) => h('button', {
    class: 'chip-btn emoji-jump', type: 'button',
    onclick: () => {
      if (search.value) { search.value = ''; paint(); }
      const section = body.querySelector(`[data-group="${g.key}"]`);
      section?.scrollIntoView({ block: 'start' });
      focusChoice(section?.querySelector('.emoji-choice'));
    },
  }, g.short)));
  const dialog = h('dialog', { class: 'emoji-dialog', 'aria-labelledby': `${id}-title` }, h('div', { class: 'emoji-inner' },
    h('div', { class: 'emoji-head' },
      h('h2', { id: `${id}-title` }, 'Pick an icon'),
      h('button', { class: 'emoji-close', type: 'button', 'aria-label': 'Close', onclick: () => dialog.close() }, '✕')),
    search, jumps, status, body));
  const opener = document.activeElement;
  let picked = false;

  function pick(emoji) {
    picked = true;
    dialog.close();
    onPick(emoji);
  }

  const choice = (emoji) => h('button', {
    class: 'emoji-choice', type: 'button', tabIndex: -1, 'aria-label': emojiName(emoji), 'aria-pressed': String(emoji === selected),
    onclick: () => pick(emoji),
  }, emoji);

  function paint() {
    const query = search.value.trim();
    if (query) {
      const found = searchEmoji(query);
      status.textContent = found.length ? `${found.length} ${found.length === 1 ? 'match' : 'matches'} “${query}”` : '';
      body.replaceChildren(found.length
        ? h('div', { class: 'emoji-grid', role: 'group', 'aria-label': 'Matches' }, found.map((e) => choice(e.emoji)))
        : h('div', { class: 'empty' },
          h('span', { class: 'em', 'aria-hidden': 'true' }, '🔍'),
          h('b', {}, `Nothing for “${query}”`),
          h('span', { class: 'small muted' }, hint)));
    } else {
      status.textContent = '';
      body.replaceChildren(...groups.map((g) => h('section', { class: 'emoji-group', 'data-group': g.key, 'aria-labelledby': `${id}-${g.key}` },
        h('h3', { class: 'eyebrow', id: `${id}-${g.key}` }, g.label),
        h('div', { class: 'emoji-grid', role: 'group', 'aria-labelledby': `${id}-${g.key}` }, g.items.map(([e]) => choice(e))))));
    }
    // One emoji takes Tab; the arrows move from there.
    const start = body.querySelector('.emoji-choice[aria-pressed="true"]') ?? body.querySelector('.emoji-choice');
    if (start) start.tabIndex = 0;
  }

  function focusChoice(button) {
    if (!button) return;
    for (const b of body.querySelectorAll('.emoji-choice[tabindex="0"]')) b.tabIndex = -1;
    button.tabIndex = 0;
    button.focus();
    button.scrollIntoView({ block: 'nearest' });
  }

  // Arrows follow what's on screen: up and down go to the nearest emoji in the row above or below.
  function moveFocus(event) {
    const all = [...body.querySelectorAll('.emoji-choice')];
    const i = all.indexOf(document.activeElement);
    if (i < 0) return;
    let next;
    if (event.key === 'ArrowLeft') next = all[i - 1];
    else if (event.key === 'ArrowRight') next = all[i + 1];
    else if (event.key === 'Home') next = all[0];
    else if (event.key === 'End') next = all.at(-1);
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const down = event.key === 'ArrowDown';
      const here = all[i].getBoundingClientRect();
      const ahead = all.filter((b) => (down ? b.getBoundingClientRect().top > here.top + 4 : b.getBoundingClientRect().top < here.top - 4));
      if (!ahead.length) {
        if (!down) { event.preventDefault(); search.focus(); }
        return;
      }
      const rowTop = (down ? Math.min : Math.max)(...ahead.map((b) => b.getBoundingClientRect().top));
      const row = ahead.filter((b) => Math.abs(b.getBoundingClientRect().top - rowTop) < 4);
      next = row.reduce((best, b) => (Math.abs(b.getBoundingClientRect().left - here.left) < Math.abs(best.getBoundingClientRect().left - here.left) ? b : best));
    } else return;
    event.preventDefault();
    focusChoice(next);
  }

  dialog.addEventListener('close', () => {
    dialog.remove();
    if (!picked && opener?.isConnected) opener.focus();
  });
  // Escape closes only the picker, not the form or panel under it.
  // Tab wraps around, since a modal dialog alone lets focus leave for the browser's toolbar.
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') event.stopPropagation();
    if (event.key !== 'Tab') return;
    const stops = [...dialog.querySelectorAll('button, input')].filter((el) => el.tabIndex >= 0 && el.offsetParent);
    const edge = event.shiftKey ? stops[0] : stops.at(-1);
    if (document.activeElement === edge) {
      event.preventDefault();
      (event.shiftKey ? stops.at(-1) : stops[0]).focus();
    }
  });
  // A tap on the dimmed page around the dialog closes it, like Escape.
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });

  paint();
  document.body.append(dialog);
  dialog.showModal();
  // A phone keyboard would cover the grid, so only a mouse and keyboard start in the search.
  if (matchMedia('(pointer: fine)').matches) search.focus();
  else body.querySelector('.emoji-choice[tabindex="0"]')?.scrollIntoView({ block: 'nearest' });
  return dialog;
}
