import { Hono } from 'hono';
import { audit } from './access.js';
import { db, now } from './db.js';
import './db-config.js';
import { hub } from './lib/hub.js';
import type { AuthVars } from './lib/auth.js';
import { emitBot, getBotRow, getRow, updateRow } from './store.js';
import type { MessageBody, RowReaction } from './types.js';

/** Reactions a person can add with one click. Anything else is refused: a reaction is a small label, not free text. */
const EMOJIS = new Set(['👍', '❤️', '😂', '🎉', '👀', '🙏', '🔥', '✅']);
const SEARCH_MAX = 60;
const SNIPPET = 70;

export interface RowMeta { reactions: RowReaction[]; pinned: boolean }

const reactionsOf = (botId: string, generation: number, seq: number): RowReaction[] => {
  const rows = db.prepare('SELECT emoji, COUNT(*) n, SUM(by_id=\'user\') mine FROM row_reactions WHERE bot_id=? AND generation=? AND row_seq=? GROUP BY emoji ORDER BY MIN(created_at)').all(botId, generation, seq) as any[];
  return rows.map((r) => ({ emoji: r.emoji, count: Number(r.n), mine: Number(r.mine) > 0 }));
};

/** Reactions and pin state for every row of a conversation that has any. */
export function metaFor(botId: string, generation: number): Record<number, RowMeta> {
  const out: Record<number, RowMeta> = {};
  for (const r of db.prepare('SELECT row_seq, emoji, COUNT(*) n, SUM(by_id=\'user\') mine FROM row_reactions WHERE bot_id=? AND generation=? GROUP BY row_seq, emoji ORDER BY row_seq, MIN(created_at)').all(botId, generation) as any[]) {
    (out[r.row_seq] ??= { reactions: [], pinned: false }).reactions.push({ emoji: r.emoji, count: Number(r.n), mine: Number(r.mine) > 0 });
  }
  for (const p of db.prepare('SELECT row_seq FROM pinned_rows WHERE bot_id=? AND generation=?').all(botId, generation) as any[]) {
    (out[p.row_seq] ??= { reactions: [], pinned: false }).pinned = true;
  }
  return out;
}

function emitMeta(botId: string, generation: number, seq: number) {
  const b = getBotRow(botId);
  if (!b) return;
  hub.emit(b.user_id, { type: 'row-meta', botId, generation, seq, reactions: reactionsOf(botId, generation, seq), pinned: !!db.prepare('SELECT 1 FROM pinned_rows WHERE bot_id=? AND generation=? AND row_seq=?').get(botId, generation, seq) });
}

/** A short piece of a message around the searched words. */
function snippet(text: string, q: string): string {
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  const from = Math.max(0, (i < 0 ? 0 : i) - SNIPPET);
  const cut = text.slice(from, from + SNIPPET * 2).replace(/\s+/g, ' ').trim();
  return `${from > 0 ? '…' : ''}${cut}${from + SNIPPET * 2 < text.length ? '…' : ''}`;
}

function searchRows(botId: string, generation: number, q: string, limit: number) {
  const rows = db.prepare("SELECT seq, body, created_at FROM rows WHERE bot_id=? AND generation=? AND kind='message' AND body LIKE ? ORDER BY seq DESC LIMIT ?").all(botId, generation, `%${q}%`, limit) as any[];
  const out: { seq: number; createdAt: number; role: string; snippet: string }[] = [];
  for (const r of rows) {
    let b: MessageBody;
    try { b = JSON.parse(r.body); } catch { continue; }
    if (b.deleted || !b.text || !b.text.toLowerCase().includes(q.toLowerCase())) continue;
    out.push({ seq: r.seq, createdAt: r.created_at, role: b.role, snippet: snippet(b.text, q) });
  }
  return out;
}

/** Conversation extras: reactions, pinned messages, deleting a message, search, marking unread. */
export function registerChat(api: Hono<AuthVars>, ownBot: (userId: string, id: string) => any) {
  api.get('/bots/:id/rows-meta', (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    return c.json({ meta: metaFor(b.id, b.generation) });
  });

  api.post('/bots/:id/rows/:seq/reactions', async (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    const seq = Number(c.req.param('seq'));
    const { emoji } = await c.req.json<{ emoji?: string }>().catch(() => ({ emoji: '' }));
    if (!emoji || !EMOJIS.has(emoji)) return c.json({ error: 'unknown-emoji' }, 400);
    if (!getRow(b.id, seq)) return c.json({ error: 'not found' }, 404);
    // One click adds or takes the reaction back.
    const gone = db.prepare("DELETE FROM row_reactions WHERE bot_id=? AND generation=? AND row_seq=? AND emoji=? AND by_id='user'").run(b.id, b.generation, seq, emoji).changes;
    if (!gone) db.prepare('INSERT OR IGNORE INTO row_reactions(bot_id,generation,row_seq,emoji,by_id,created_at) VALUES (?,?,?,?,?,?)').run(b.id, b.generation, seq, emoji, 'user', now());
    emitMeta(b.id, b.generation, seq);
    return c.json({ reactions: reactionsOf(b.id, b.generation, seq) });
  });

  api.post('/bots/:id/rows/:seq/pin', (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    const seq = Number(c.req.param('seq'));
    if (!getRow(b.id, seq)) return c.json({ error: 'not found' }, 404);
    db.prepare('INSERT OR IGNORE INTO pinned_rows(bot_id,generation,row_seq,created_at) VALUES (?,?,?,?)').run(b.id, b.generation, seq, now());
    emitMeta(b.id, b.generation, seq);
    return c.json({ ok: true });
  });

  api.delete('/bots/:id/rows/:seq/pin', (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    const seq = Number(c.req.param('seq'));
    db.prepare('DELETE FROM pinned_rows WHERE bot_id=? AND generation=? AND row_seq=?').run(b.id, b.generation, seq);
    emitMeta(b.id, b.generation, seq);
    return c.json({ ok: true });
  });

  api.delete('/bots/:id/rows/:seq', (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    // Erasing what was said is the owner's call.
    if (b.user_id !== c.get('user').id) return c.json({ error: 'Only the owner can delete a message.' }, 403);
    const seq = Number(c.req.param('seq'));
    const row = getRow(b.id, seq);
    if (!row || row.kind !== 'message') return c.json({ error: 'not found' }, 404);
    // The message leaves the conversation; what the Bot was told stays, so a reply still makes sense.
    const body = row.body as MessageBody;
    updateRow(b.id, seq, { ...body, text: '', attachments: undefined, citations: undefined, streaming: false, deleted: true });
    db.prepare('DELETE FROM pinned_rows WHERE bot_id=? AND generation=? AND row_seq=?').run(b.id, b.generation, seq);
    db.prepare('DELETE FROM row_reactions WHERE bot_id=? AND generation=? AND row_seq=?').run(b.id, b.generation, seq);
    emitMeta(b.id, b.generation, seq);
    audit(b.id, c.get('user').id, 'message deleted', String(seq));
    return c.json({ ok: true });
  });

  api.get('/bots/:id/rows/search', (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    const q = (c.req.query('q') ?? '').trim();
    if (q.length < 2) return c.json({ results: [] });
    return c.json({ results: searchRows(b.id, b.generation, q, SEARCH_MAX) });
  });

  api.get('/search', (c) => {
    const q = (c.req.query('q') ?? '').trim();
    if (q.length < 2) return c.json({ results: [] });
    const bots = db.prepare('SELECT id, name, generation FROM bots WHERE user_id=? AND COALESCE(hidden,0)=0 AND deleted_at IS NULL').all(c.get('user').id) as any[];
    const results: { botId: string; botName: string; seq: number; createdAt: number; role: string; snippet: string }[] = [];
    for (const b of bots) for (const r of searchRows(b.id, b.generation, q, 20)) results.push({ botId: b.id, botName: b.name, ...r });
    results.sort((x, y) => y.createdAt - x.createdAt);
    return c.json({ results: results.slice(0, SEARCH_MAX) });
  });

  api.post('/bots/:id/unread', (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    // Marking a conversation unread is the owner's; a guest's unread count follows what they read.
    if (b.user_id === c.get('user').id) db.prepare('UPDATE bots SET unread=1 WHERE id=?').run(b.id);
    else db.prepare('DELETE FROM bot_reads WHERE bot_id=? AND user_id=?').run(b.id, c.get('user').id);
    emitBot(b.id);
    return c.json({ ok: true });
  });
}
