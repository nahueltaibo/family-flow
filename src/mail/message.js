import { createHash } from 'node:crypto';
import { simpleParser } from 'mailparser';

const MAX_TEXT = 20_000;
const MAX_LINKS = 30;
const MAX_LINK_LENGTH = 2000;
const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const READABLE = /^(application\/pdf|image\/(png|jpe?g|gif|webp))$/i;

/** The raw header block, unfolded, in the order the headers appear. */
function rawHeaders(raw) {
  const text = raw.toString('latin1');
  const end = text.search(/\r?\n\r?\n/);
  const block = (end < 0 ? text : text.slice(0, end)).replace(/\r?\n[ \t]+/g, ' ');
  return block.split(/\r?\n/).map((line) => {
    const colon = line.indexOf(':');
    return colon > 0 ? [line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()] : null;
  }).filter(Boolean);
}

/**
 * True when Gmail's own check says the From domain really sent this message.
 * Only the topmost Authentication-Results counts: Gmail adds it on arrival, and
 * anything below it came with the message and could be forged.
 */
export function authenticated(raw, fromAddress) {
  const top = rawHeaders(raw).find(([name]) => name === 'authentication-results')?.[1] ?? '';
  if (!top.startsWith('mx.google.com')) return false;
  const domain = fromAddress.split('@')[1];
  if (!domain) return false;
  const escaped = domain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\bdmarc=pass\\b[^;]*\\bheader\\.from=${escaped}\\b`, 'i').test(top);
}

const hash = (text) => `sha1:${createHash('sha1').update(text).digest('hex')}`;

/** Parses one raw message into what the agent needs. */
export async function readMessage(raw) {
  const parsed = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true });
  const from = parsed.from?.value?.length === 1 ? parsed.from.value[0].address?.toLowerCase() ?? '' : '';
  const messageId = parsed.messageId?.trim() || null;
  const key = messageId ?? hash(`${parsed.from?.text}|${parsed.date?.toISOString()}|${parsed.subject}`);
  const references = [parsed.references ?? []].flat().filter(Boolean);
  // A reply carries the first message of its thread first in References.
  const threadKey = references[0] ?? parsed.inReplyTo ?? key;
  const text = (parsed.text || htmlToText(parsed.html || '')).replace(/\n\s*\n\s*/g, '\n\n').trim().slice(0, MAX_TEXT);
  const links = buttonLinks(parsed.html || '', text);
  const attachments = (parsed.attachments ?? [])
    .filter((a) => READABLE.test(a.contentType) && a.size <= MAX_ATTACHMENT_BYTES)
    .slice(0, MAX_ATTACHMENTS)
    .map((a, i) => ({ filename: safeName(a.filename, i, a.contentType), contentType: a.contentType, content: a.content }));
  return {
    key,
    messageId,
    threadKey,
    references,
    from,
    authenticated: authenticated(raw, from),
    subject: parsed.subject ?? '',
    date: parsed.date ?? null,
    text,
    links,
    attachments,
    otherAttachments: (parsed.attachments ?? []).filter((a) => !READABLE.test(a.contentType)).map((a) => a.filename).filter(Boolean),
  };
}

function safeName(name, i, type) {
  const ext = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[type.toLowerCase()] ?? 'bin';
  const base = (name ?? `attachment-${i + 1}`).replace(/\.[^.]*$/, '').replace(/[^\w.-]+/g, '_').slice(0, 40) || `attachment-${i + 1}`;
  return `${i + 1}-${base}.${ext}`;
}

/**
 * Links the HTML part has and the text part doesn't, each with its words: a
 * "Join the call" button often has no address in the text part.
 */
function buttonLinks(html, text) {
  const found = new Map();
  for (const [, attrs, inner] of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const url = htmlToText(href?.[1] ?? href?.[2] ?? '').trim();
    if (!/^https?:\/\//i.test(url) || url.length > MAX_LINK_LENGTH || text.includes(url) || found.has(url)) continue;
    found.set(url, htmlToText(inner).replace(/\s+/g, ' ').trim().slice(0, 80) || 'No words');
    if (found.size === MAX_LINKS) break;
  }
  return [...found].map(([url, label]) => ({ url, label }));
}

function htmlToText(html) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

/** "undo" as the first word of the reply, above any quoted text. */
export function isUndo(text) {
  const first = text.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return /^undo\b/i.test(first);
}
