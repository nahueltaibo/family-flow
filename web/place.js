// Where an event happens, and what tapping it opens. No DOM here: the server reads it too, for calendar links.

/** The address of an http(s) URL, or null. Any other scheme could run something, so it's never a link. */
export function webLink(text) {
  try {
    const url = new URL(String(text ?? '').trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

// "Zoom", "Google Meet", "Online via Teams", "Reunión virtual": only these words, and at least one from the first list.
const ONLINE = new Set(['online', 'virtual', 'virtually', 'virtualmente', 'remote', 'remotely', 'zoom', 'meet', 'teams', 'skype', 'webex', 'facetime', 'webinar', 'video', 'videocall', 'videollamada', 'linea']);
const AROUND = new Set(['google', 'microsoft', 'ms', 'cisco', 'call', 'meeting', 'event', 'session', 'class', 'conference', 'link', 'only', 'via', 'by', 'on', 'over', 'the', 'a', 'join', 'reunion', 'clase', 'evento', 'en', 'por', 'de']);

/** True when a location names an online meeting, not a place on a map. */
export function isOnlineName(text) {
  const words = String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.some((w) => ONLINE.has(w)) && words.every((w) => ONLINE.has(w) || AROUND.has(w));
}

/**
 * What tapping an event's location opens: its online link when it has one, a
 * link written in the location, or Google Maps directions to the place.
 * `href` is null for an online event with no link. Null when there's nothing
 * to show, or for another scheme.
 */
export function placeLink(location, link = null) {
  const text = String(location ?? '').trim();
  const online = webLink(link);
  if (online) return { kind: 'url', href: online, label: text || new URL(online).host };
  if (!text) return null;
  if (!/\s/.test(text) && /^[a-z][a-z0-9+.-]*:/i.test(text) && URL.canParse(text)) {
    const href = webLink(text);
    return href && { kind: 'url', href, label: text };
  }
  // "Zoom: https://…" opens the link. A real place with a link beside it still gets directions.
  const inside = text.match(/https?:\/\/[^\s<>"]+/i)?.[0].replace(/[).,;]+$/, '');
  const rest = inside ? text.replace(inside, ' ') : text;
  if (inside && webLink(inside) && (isOnlineName(rest) || !/[\p{L}\p{N}]/u.test(rest))) return { kind: 'url', href: webLink(inside), label: text };
  if (isOnlineName(text)) return { kind: 'online', href: null, label: text };
  return { kind: 'place', href: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(text)}`, label: text };
}
