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

export const avatar = (member, size = '') => h('span', {
  class: `avatar ${size}`,
  style: `background:${member.color}`,
  'aria-hidden': 'true',
}, member.avatar || member.name.slice(0, 1).toUpperCase());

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
