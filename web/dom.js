/** Builds an element. Text always goes in as text nodes, so names can't inject markup. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === false || value == null) continue;
    if (key === 'class') el.className = value;
    else if (key === 'style') el.style.cssText = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el && key !== 'list') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat().filter((c) => c !== false && c != null));
  return el;
}

export async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    window.dispatchEvent(new Event('ff:offline'));
    throw Object.assign(new Error('Can’t reach Family Flow right now. Nothing was saved. Check the Wi-Fi and try again.'), { offline: true });
  }
  const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `Request failed (${res.status})`), { status: res.status, data });
  return data;
}

const graphemes = (text) => typeof Intl.Segmenter === 'function'
  ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map((s) => s.segment)
  : Array.from(text);
const isLetter = (g) => /^[\p{L}\p{N}]/u.test(g);
const upper = (g) => g.toLocaleUpperCase();

/** A name's words as lists of letters. Emoji and marks drop out, so "🦊 Fox" reads as "Fox". */
const wordsOf = (name) => String(name ?? '').trim().split(/[\s\-‐–]+/u)
  .map((w) => graphemes(w).filter(isLetter)).filter((w) => w.length);

/** Two letters for a name: "Mia" → "Mi", "Mary Ann" → "MA". A name with no letters shows its first character. */
export function initials(name) {
  const words = wordsOf(name);
  if (!words.length) return graphemes(String(name ?? '').trim())[0] ?? '?';
  if (words.length > 1) return upper(words[0][0]) + upper(words.at(-1)[0]);
  const [first, second = ''] = words[0];
  return upper(first) + second.toLocaleLowerCase();
}

/**
 * Letters for every member of one household, by id. When two members would match, the one listed first
 * keeps theirs and the other takes the next letter of their name that tells them apart: Max "Ma", Maxine "Mx".
 */
export function avatarLetters(members) {
  const out = new Map();
  const key = (t) => t.toLocaleLowerCase();
  const taken = new Set();
  const natural = members.map((m) => [m, initials(m.name)]);
  const counts = new Map();
  for (const [, t] of natural) counts.set(key(t), (counts.get(key(t)) ?? 0) + 1);
  for (const [m, t] of natural) {
    let pick = t;
    if (taken.has(key(t))) {
      const all = wordsOf(m.name).flat();
      pick = all.slice(1).map((g) => upper(all[0]) + g.toLocaleLowerCase())
        .find((c) => !taken.has(key(c)) && !counts.has(key(c))) ?? t;
    }
    taken.add(key(pick));
    out.set(m.id, pick);
  }
  return out;
}

let household = new Map();
/** Call with the household's members whenever they load, so every avatar tells look-alike names apart. */
export const useMembers = (members) => { household = avatarLetters(members ?? []); };

/** What an avatar shows: the member's own pick (an emoji), else their letters. */
export const avatarText = (member) => member.avatar || household.get(member.id) || initials(member.name);

export const avatar = (member, size = '') => h('span', {
  class: `avatar ${size}`,
  style: `background:${member.color}`,
  'aria-hidden': 'true',
}, avatarText(member));

/** A starting name like "Chrome on Windows". The person can change it before asking. */
export function guessDeviceName(ua = navigator.userAgent) {
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /Firefox\//.test(ua) ? 'Firefox'
      : /Chrome\//.test(ua) ? 'Chrome'
        : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPad/.test(ua) ? 'iPad'
    : /iPhone/.test(ua) ? 'iPhone'
      : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android phone' : 'Android tablet')
        : /Windows/.test(ua) ? 'Windows'
          : /Mac OS X/.test(ua) ? 'Mac'
            : /CrOS/.test(ua) ? 'Chromebook'
              : /Linux/.test(ua) ? 'Linux' : 'this device';
  return `${browser} on ${os}`;
}

// Every time the family reads is on a 12-hour clock, whatever language the device is set to.
const twelve = (hour, minute) => `${hour % 12 || 12}${minute == null ? '' : `:${String(minute).padStart(2, '0')}`} ${hour < 12 ? 'AM' : 'PM'}`;

/** "4:30 PM" for an instant, in the family's zone. */
export function clockTime(when, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(when)).map((p) => [p.type, p.value]));
  return twelve(Number(parts.hour) % 24, Number(parts.minute));
}

/** A big clock: the digits, with AM or PM set smaller beside them. */
export function clockFace(when, tz) {
  const [digits, period] = clockTime(when, tz).split(' ');
  return [digits, h('span', { class: 'ampm' }, ` ${period}`)];
}

/** "4:30 PM" for minutes after midnight; a whole hour is "4 PM" when `short`. */
export function minutesTime(minutes, { short = false } = {}) {
  const m = ((minutes % 1440) + 1440) % 1440;
  return twelve(Math.floor(m / 60), short && m % 60 === 0 ? null : m % 60);
}

export function timeAgo(iso) {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * Where tapping an event's location goes: the link itself for an http(s) URL,
 * else Google Maps directions to the place. Null for blank or other-scheme text.
 */
export function placeLink(location) {
  const text = String(location ?? '').trim();
  if (!text) return null;
  if (!/\s/.test(text) && /^[a-z][a-z0-9+.-]*:/i.test(text)) {
    let url;
    try { url = new URL(text); } catch { url = null; }
    if (url) return url.protocol === 'http:' || url.protocol === 'https:' ? { kind: 'url', href: url.href } : null;
  }
  return { kind: 'place', href: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(text)}` };
}

/** An event's location, tappable unless `plain` (the shared screen, where nobody taps). */
export function whereLink(location, { plain = false, cls = '' } = {}) {
  const text = String(location ?? '').trim();
  if (!text) return null;
  const link = !plain && placeLink(text);
  if (!link) return h('span', { class: cls }, `📍 ${text}`);
  return h('a', {
    class: `where-link ${cls}`.trim(), href: link.href, target: '_blank', rel: 'noopener',
    'aria-label': link.kind === 'url' ? `Open ${text}` : `Directions to ${text}`,
  }, link.kind === 'url' ? '🔗 ' : '📍 ', text);
}
