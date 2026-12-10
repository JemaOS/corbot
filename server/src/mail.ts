import { Hono } from 'hono';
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
/** Gmail stores bodies in base64url: this is the text they hold. */
const decode = (b64: string) => { try { return Buffer.from(b64.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { return ''; } };
/** The first part of a message with this type, decoded. */
function partOf(payload: any, mime: string): string {
  if (!payload) return '';
  if (payload.mimeType === mime && typeof payload.body?.data === 'string') return decode(payload.body.data);
  for (const p of Array.isArray(payload.parts) ? payload.parts : []) { const found = partOf(p, mime); if (found) return found; }
  return '';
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

function parseMessage(data: any, id: string): MailMessage {
  const r = Array.isArray(data) ? data[0] : (data?.message ?? data);
  const base = parseList([{ ...r, messageId: id }])[0] ?? { id, threadId: id, from: '', to: '', subject: '(no subject)', snippet: '', at: 0, unread: false, labels: [] };
  const raw = text(r?.messageText ?? r?.body ?? r?.text ?? r?.plainText ?? r?.snippet ?? '');
  const plainPart = partOf(r?.payload, 'text/plain');
  const htmlPart = partOf(r?.payload, 'text/html');
  // A message can be plain text, HTML, or both: show the HTML as a page, keep the text for search and fallback.
  const html = htmlPart || text(r?.messageHtml ?? r?.html) || (looksLikeHtml(raw) ? raw : null);
  const body = plainPart || (html && looksLikeHtml(raw) ? raw.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : raw);
  return { ...base, body, html, attachments: attachmentsOf(r?.payload) };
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
const TTL = { connected: 60_000, folders: 300_000, list: 120_000, message: 300_000 };
const cache = new Map<string, { at: number; value: unknown }>();

function remember<T>(key: string, ttl: number, fresh: boolean, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.value as T);
  return load().then((value) => {
    cache.set(key, { at: Date.now(), value });
    if (cache.size > 400) for (const [k, v] of cache) if (Date.now() - v.at > 600_000) cache.delete(k);
    return value;
  });
}
/** What this person changed is theirs alone: drop what was kept for them. */
const forget = (prefix: string) => { for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k); };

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
    const folders = await foldersOf(userId, fresh);
    const folder = folders.find((f) => f.id === c.req.query('folder')) ?? FOLDERS[0];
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
