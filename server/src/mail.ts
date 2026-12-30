import { Hono } from 'hono';
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { composioOn, connectedToolkits, executeComposio } from './composio.js';
import type { AuthVars } from './lib/auth.js';

/**
 * The mailbox: the messages of the connected mail account, read through the connected-apps layer.
 * Nothing is stored here: every call goes to the mail provider, so the mailbox is always the real one.
 */

export interface MailSummary { id: string; threadId: string; from: string; to: string; subject: string; snippet: string; at: number; unread: boolean; labels: string[] }
export interface MailMessage extends MailSummary { body: string; html: string | null; attachments: MailAttachment[] }

const text = (v: unknown): string => {
  if (typeof v === 'string') return v;
  if (v == null) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    for (const k of ['data', 'text', 'value', 'content', 'snippet', 'body']) if (typeof o[k] === 'string') return o[k] as string;
    return '';
  }
  return String(v);
};
const looksLikeHtml = (s: string) => /^\s*<!doctype html/i.test(s) || /<(html|body|table|div|head)\b/i.test(s.slice(0, 2000));
/** Gmail stores bodies in base64url: this is the bytes they hold. */
const decodeBuffer = (b64: string): Buffer => Buffer.from(b64.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const decode = (b64: string) => { try { return decodeBuffer(b64).toString('utf8'); } catch { return ''; } };
const headersOf = (p: any): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const h of Array.isArray(p?.headers) ? p.headers : []) {
    const name = String(h?.name ?? '').toLowerCase();
    if (name) out[name] = String(h?.value ?? '');
  }
  return out;
};
const charsetOf = (p: any): string => {
  const ct = headersOf(p)['content-type'] ?? '';
  return /charset\s*=\s*["']?([^;"'\s]+)/i.exec(ct)?.[1]?.trim() ?? '';
};
/** Decode a Gmail base64url part using the charset its headers declare (Latin-1 emails are common). */
const decodeBytes = (b64: string, charset?: string): string => {
  const buf = decodeBuffer(b64);
  try { return new TextDecoder((charset || 'utf-8').trim().toLowerCase()).decode(buf); } catch { return buf.toString('utf8'); }
};
/** The first part of a message with this type, decoded. */
function partOf(payload: any, mime: string): { text: string; charset: string } {
  if (!payload) return { text: '', charset: '' };
  if (payload.mimeType === mime && typeof payload.body?.data === 'string') return { text: decodeBytes(payload.body.data, charsetOf(payload)), charset: charsetOf(payload) };
  for (const p of Array.isArray(payload.parts) ? payload.parts : []) { const found = partOf(p, mime); if (found.text) return found; }
  return { text: '', charset: '' };
}
/** Images embedded in the message (Content-ID): the HTML refers to them with cid: URLs. */
function inlineImages(payload: any): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (p: any) => {
    if (!p) return;
    const mime = String(p.mimeType ?? '');
    const h = headersOf(p);
    const id = String(h['content-id'] || h['content-location'] || '').replace(/^<|>$/g, '');
    if (mime.startsWith('image/') && id && typeof p.body?.data === 'string') {
      try { out.set(id, `data:${mime};base64,${decodeBuffer(p.body.data).toString('base64')}`); } catch { /* skip this image */ }
    }
    for (const c of Array.isArray(p.parts) ? p.parts : []) walk(c);
  };
  walk(payload);
  return out;
}
export interface MailAttachment { name: string; size: number; type: string }
function attachmentsOf(payload: any): MailAttachment[] {
  const out: MailAttachment[] = [];
  const walk = (p: any) => {
    if (!p) return;
    if (p.filename && !String(p.mimeType ?? '').startsWith('text/')) out.push({ name: String(p.filename), size: Number(p.body?.size ?? 0), type: String(p.mimeType ?? '') });
    for (const c of Array.isArray(p.parts) ? p.parts : []) walk(c);
  };
  walk(payload);
  return out;
}
const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/** Pulls the list of messages out of whatever shape the provider answered with. */
function parseList(data: any): MailSummary[] {
  const rows: any[] = Array.isArray(data) ? data : (data?.messages ?? data?.items ?? data?.emails ?? data?.results ?? []);
  const out: MailSummary[] = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const id = text(r.messageId ?? r.id ?? r.message_id);
    if (!id) continue;
    const labels: string[] = Array.isArray(r.labelIds ?? r.labels) ? (r.labelIds ?? r.labels).map(String) : [];
    const from = text(r.sender ?? r.from ?? r.From);
    const at = num(r.messageTimestamp ?? r.internalDate ?? r.date ?? r.receivedAt) || Date.parse(text(r.messageTimestamp ?? r.date ?? r.receivedAt ?? '')) || 0;
    // The short text shown in the list: the provider's own preview when it has one, else the first words of the message.
    const previewText = typeof r.preview === 'object' && r.preview ? text(r.preview.body ?? r.preview.text ?? r.preview.snippet) : text(r.preview);
    const raw = previewText || text(r.snippet ?? r.bodyPreview ?? r.messageText ?? r.body ?? '');
    out.push({
      id,
      threadId: text(r.threadId ?? r.thread_id ?? id),
      from: from.replace(/<[^>]*>/g, '').trim() || from,
      to: text(r.to ?? r.To),
      subject: text(r.subject ?? r.Subject) || '(no subject)',
      // Invisible characters are used to pad previews: they must not show in the list.
      snippet: raw.replace(/[\u034F\u00AD\u200B-\u200F\u2060\uFEFF]/g, '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 200),
      at,
      unread: labels.includes('UNREAD') || r.unread === true,
      labels,
    });
  }
  return out.sort((a, b) => b.at - a.at);
}

const TRANSPARENT_PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const TRANSPARENT_DATA = `data:image/png;base64,${TRANSPARENT_PIXEL.toString('base64')}`;
const MAIL_CSS = `<meta charset="utf-8"><base target="_blank"><style>html,body{margin:0!important;padding:0!important;max-width:100%!important;overflow-x:hidden!important}body{word-wrap:break-word;overflow-wrap:anywhere}img{max-width:100%!important;height:auto!important}table{max-width:100%!important}a{color:#2563eb}</style>`;

/**
 * Make raw marketing HTML safe and quiet inside the reader: no scripts, inline images work, remote
 * images go through the authenticated image proxy (so HTTP-only and dead pictures do not break the
 * page), and an extra stylesheet keeps wide email tables inside the pane.
 */
function renderMailHtml(html: string, cids: Map<string, string>): string {
  let out = html;
  out = out.replace(/<script\b[\s\S]*?<\/script\s*>/gi, '').replace(/<script\b[^>]*\/?>/gi, '');
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?(?:refresh|content-security-policy)[^>]*>/gi, '');
  out = out.replace(/<meta\b[^>]*charset\s*=\s*[^>]*>/gi, '');
  out = out.replace(/<base\b[^>]*>/gi, '');
  out = out.replace(/<link\b[^>]*rel\s*=\s*["']?stylesheet[^>]*>/gi, '');
  out = out.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"');
  for (const [cid, data] of cids) {
    const escaped = cid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`cid:${escaped}`, 'gi'), data);
  }
  out = out.replace(/cid:[^"'\s)>]+/gi, TRANSPARENT_DATA);
  const proxied = (u: string) => `/api/mail/image?url=${encodeURIComponent(u.startsWith('//') ? `https:${u}` : u)}`;
  out = out.replace(/url\(\s*(['"]?)(https?:\/\/[^)'"]+)\1\s*\)/gi, (_m, q, u) => `url(${q}${proxied(u)}${q})`);
  out = out.replace(/url\(\s*(['"]?)(\/\/[^)'"]+)\1\s*\)/gi, (_m, q, u) => `url(${q}${proxied(u)}${q})`);
  out = out.replace(/(\s(?:src|background)\s*=\s*)(["'])(https?:\/\/[^"']+)\2/gi, (_m, p, q, u) => `${p}${q}${proxied(u)}${q}`);
  out = out.replace(/(\s(?:src|background)\s*=\s*)(["'])(\/\/[^"']+)\2/gi, (_m, p, q, u) => `${p}${q}${proxied(u)}${q}`);
  out = out.replace(/<img\b(?![^>]*\bloading\s*=)([^>]*)>/gi, '<img loading="lazy" decoding="async"$1>');
  if (/<head[^>]*>/i.test(out)) return out.replace(/<head[^>]*>/i, (m) => `${m}${MAIL_CSS}`);
  if (/<html[^>]*>/i.test(out)) return out.replace(/<html[^>]*>/i, (m) => `${m}<head>${MAIL_CSS}</head>`);
  return `${MAIL_CSS}${out}`;
}

function parseMessage(data: any, id: string): MailMessage {
  const r = Array.isArray(data) ? data[0] : (data?.message ?? data);
  const base = parseList([{ ...r, messageId: id }])[0] ?? { id, threadId: id, from: '', to: '', subject: '(no subject)', snippet: '', at: 0, unread: false, labels: [] };
  const raw = text(r?.messageText ?? r?.body ?? r?.text ?? r?.plainText ?? r?.snippet ?? '');
  const plainPart = partOf(r?.payload, 'text/plain').text;
  const htmlPart = partOf(r?.payload, 'text/html').text;
  // A message can be plain text, HTML, or both: show the HTML as a page, keep the text for search and fallback.
  const html = htmlPart || text(r?.messageHtml ?? r?.html) || (looksLikeHtml(raw) ? raw : null);
  const body = plainPart || (html && looksLikeHtml(raw) ? raw.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : raw);
  const rendered = html ? renderMailHtml(html, inlineImages(r?.payload)) : null;
  return { ...base, body, html: rendered, attachments: attachmentsOf(r?.payload) };
}

/** The folders shown on the left: the standard ones, then the account's own labels. */
const FOLDERS: { id: string; label: string; query: string }[] = [
  { id: 'INBOX', label: 'Inbox', query: 'in:inbox' },
  { id: 'UNREAD', label: 'Unread', query: 'is:unread' },
  { id: 'STARRED', label: 'Starred', query: 'is:starred' },
  { id: 'SENT', label: 'Sent', query: 'in:sent' },
  { id: 'DRAFT', label: 'Drafts', query: 'in:drafts' },
  { id: 'ARCHIVE', label: 'Archive', query: '-in:inbox -in:sent -in:drafts -in:trash -in:spam' },
  { id: 'TRASH', label: 'Trash', query: 'in:trash' },
];

const notConnected = { error: 'No mail account is connected. Connect Gmail in the apps, then come back.' };

/**
 * The provider answers in seconds, not milliseconds: coming back to a folder, opening a message twice
 * or switching between two of them must not wait for it again. Answers are kept for a short while, and
 * a request can ask for a fresh one (`?fresh=1`), which is what the refresh button does.
 */
const TTL = { connected: 300_000, folders: 900_000, list: 300_000, message: 900_000 };
const cache = new Map<string, { at: number; value: unknown }>();
const pendingLoads = new Map<string, Promise<unknown>>();

function remember<T>(key: string, ttl: number, fresh: boolean, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.value as T);
  // A background prefetch and a click asking for the same thing wait on one provider call.
  if (!fresh) {
    const inFlight = pendingLoads.get(key);
    if (inFlight) return inFlight as Promise<T>;
  }
  let p: Promise<T>;
  p = load().then((value) => {
    cache.set(key, { at: Date.now(), value });
    if (cache.size > 400) for (const [k, v] of cache) if (Date.now() - v.at > 600_000) cache.delete(k);
    return value;
  }).finally(() => { if (pendingLoads.get(key) === p) pendingLoads.delete(key); });
  if (!fresh) pendingLoads.set(key, p);
  return p;
}
/** What this person changed is theirs alone: drop what was kept for them. */
const forget = (prefix: string) => { for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k); };

/** Remote pictures shown in the reader: fetched once, checked, and never allowed to reach this machine. */
const imageCache = new Map<string, { at: number; ttl: number; value: { type: string; bytes: Buffer } | null }>();
function privateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|192\.0\.0\.|198\.1[8-9]\.|22[4-9]\.|2[3-5]\d\.)/.test(ip);
  if (net.isIPv6(ip)) {
    const s = ip.toLowerCase();
    if (s === '::1' || s === '::') return true;
    if (s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe8') || s.startsWith('fe9') || s.startsWith('fea') || s.startsWith('feb')) return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    return mapped ? privateAddress(mapped[1]) : false;
  }
  return true;
}
async function publicImageUrl(raw: string): Promise<URL | null> {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null;
  if (net.isIP(host)) return privateAddress(host) ? null : u;
  const addresses = await lookup(host, { all: true, verbatim: true }).catch(() => []);
  if (!addresses.length || addresses.some((a) => privateAddress(a.address))) return null;
  return u;
}
async function fetchMailImage(raw: string): Promise<{ type: string; bytes: Buffer } | null> {
  const hit = imageCache.get(raw);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
  let current = raw;
  let value: { type: string; bytes: Buffer } | null = null;
  for (let hop = 0; hop < 4; hop++) {
    const u = await publicImageUrl(current);
    if (!u) break;
    let res: Response;
    try {
      res = await fetch(u, {
        redirect: 'manual',
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CorbotMail/1.0)', Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' },
        signal: AbortSignal.timeout(6_000),
      });
    } catch { break; }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) break;
      try { current = new URL(loc, u).toString(); } catch { break; }
      continue;
    }
    if (!res.ok) break;
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!type.startsWith('image/')) break;
    if (Number(res.headers.get('content-length') || 0) > 6_000_000) break;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length <= 6_000_000) value = { type, bytes };
    break;
  }
  imageCache.set(raw, { at: Date.now(), ttl: value ? 3_600_000 : 300_000, value });
  if (imageCache.size > 400) for (const [k, v] of imageCache) if (Date.now() - v.at > 3_600_000) imageCache.delete(k);
  return value;
}

export function registerMail(api: Hono<AuthVars>) {
  const run = (userId: string, name: string, args: Record<string, unknown>) => executeComposio(userId, name, args);
  /** Nothing is asked of the mail provider until an account is connected to it. */
  const ready = async (userId: string) => {
    if (!composioOn) return false;
    const hit = cache.get(`connected:${userId}`);
    if (hit && Date.now() - hit.at < TTL.connected) return true;
    const ok = (await connectedToolkits(userId).catch(() => new Set<string>())).has('gmail');
    // Only a connected account is kept: a fresh connection must be seen at once.
    if (ok) cache.set(`connected:${userId}`, { at: Date.now(), value: true });
    return ok;
  };

  /** The folders of one account: the standard ones, then its own labels. */
  const foldersOf = (userId: string, fresh: boolean) => remember(`folders:${userId}`, TTL.folders, fresh, async () => {
    let custom: { id: string; label: string; query: string }[] = [];
    try {
      const r = await run(userId, 'GMAIL_LIST_LABELS', {});
      const labels: any[] = Array.isArray(r.data) ? r.data : ((r.data as any)?.labels ?? []);
      custom = labels.filter((l) => l?.type === 'user' && l?.id && l?.name).map((l) => {
        const name = String(l.name);
        // The provider looks a label up by its name, and a name with spaces, slashes or accents has to be quoted.
        return { id: String(l.id), label: name, query: `label:"${name.replace(/["\\]/g, '')}"` };
      });
    } catch { /* the standard folders are enough */ }
    return [...FOLDERS, ...custom];
  });

  api.get('/mail/folders', async (c) => {
    const userId = c.get('user').id;
    if (!(await ready(userId))) return c.json(notConnected, 409);
    const fresh = c.req.query('fresh') === '1';
    return c.json({ folders: await foldersOf(userId, fresh) });
  });

  api.get('/mail/messages', async (c) => {
    const userId = c.get('user').id;
    if (!(await ready(userId))) return c.json(notConnected, 409);
    const fresh = c.req.query('fresh') === '1';
    // A label of the account is a folder like any other: it must be looked up among them, or its messages would be the inbox's.
    // The standard folders already know their query: opening INBOX must not wait for the label list.
    const wanted = c.req.query('folder') ?? 'INBOX';
    const folder = FOLDERS.find((f) => f.id === wanted) ?? (await foldersOf(userId, fresh)).find((f) => f.id === wanted) ?? FOLDERS[0];
    const q = (c.req.query('q') ?? '').trim();
    const limit = Math.min(Math.max(Number(c.req.query('limit')) || 30, 1), 100);
    try {
      const messages = await remember(`list:${userId}:${folder.id}:${q}:${limit}`, TTL.list, fresh, async () => {
        const r = await run(userId, 'GMAIL_FETCH_EMAILS', { query: [folder.query, q].filter(Boolean).join(' '), max_results: limit, include_payload: false });
        if (r.error) throw new Error('The mail account refused: ' + (typeof r.error === 'string' ? r.error : JSON.stringify(r.error)).slice(0, 200));
        return parseList(r.data);
      });
      return c.json({ messages });
    } catch (e: any) {
      return c.json({ error: String(e?.message ?? e).slice(0, 200) }, 502);
    }
  });

  api.get('/mail/messages/:id', async (c) => {
    const userId = c.get('user').id;
    if (!(await ready(userId))) return c.json(notConnected, 409);
    const id = c.req.param('id');
    const fresh = c.req.query('fresh') === '1';
    try {
      const message = await remember(`message:${userId}:${id}`, TTL.message, fresh, async () => {
        const r = await run(userId, 'GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID', { message_id: id, format: 'full' });
        if (r.error) throw new Error('The mail account refused: ' + (typeof r.error === 'string' ? r.error : JSON.stringify(r.error)).slice(0, 200));
        return parseMessage(r.data, id);
      });
      return c.json({ message });
    } catch (e: any) {
      return c.json({ error: String(e?.message ?? e).slice(0, 200) }, 502);
    }
  });

  /** Pictures in a message: proxied so HTTPS pages can show HTTP pictures and dead pictures stay quiet. */
  api.get('/mail/image', async (c) => {
    const raw = String(c.req.query('url') ?? '');
    const img = /^https?:\/\//i.test(raw) ? await fetchMailImage(raw).catch(() => null) : null;
    if (!img) return c.body(new Uint8Array(TRANSPARENT_PIXEL), 200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=300' });
    return c.body(new Uint8Array(img.bytes), 200, { 'Content-Type': img.type, 'Cache-Control': 'private, max-age=3600' });
  });

  api.post('/mail/send', async (c) => {
    const userId = c.get('user').id;
    if (!(await ready(userId))) return c.json(notConnected, 409);
    const p: { to?: string; subject?: string; body?: string; threadId?: string } = await c.req.json<{ to?: string; subject?: string; body?: string; threadId?: string }>().catch(() => ({}));
    const to = String(p.to ?? '').trim();
    const body = String(p.body ?? '');
    if (!to || !body) return c.json({ error: 'A recipient and a message are needed.' }, 400);
    try {
      const r = p.threadId
        ? await run(userId, 'GMAIL_REPLY_TO_THREAD', { thread_id: p.threadId, recipient_email: to, message_body: body, is_html: false })
        : await run(userId, 'GMAIL_SEND_EMAIL', { recipient_email: to, subject: String(p.subject ?? ''), body, is_html: false });
      if (r.error) return c.json({ error: 'The mail account refused: ' + (typeof r.error === 'string' ? r.error : JSON.stringify(r.error)).slice(0, 200) }, 502);
      // What was just sent changes the folders: what was kept for them is no longer the truth.
      forget(`list:${userId}:`);
      return c.json({ ok: true });
    } catch (e: any) {
      return c.json({ error: String(e?.message ?? e).slice(0, 200) }, 502);
    }
  });

  api.post('/mail/messages/:id/read', async (c) => {
    const userId = c.get('user').id;
    if (!(await ready(userId))) return c.json(notConnected, 409);
    const id = c.req.param('id');
    const { threadId }: { threadId?: string } = await c.req.json<{ threadId?: string }>().catch(() => ({}));
    try { await run(userId, 'GMAIL_MODIFY_THREAD_LABELS', { thread_id: threadId ?? id, remove_label_ids: ['UNREAD'] }); } catch { /* it stays unread there */ }
    forget(`list:${userId}:`);
    return c.json({ ok: true });
  });
}
