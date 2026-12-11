import { Hono } from 'hono';
import { canAdmin } from './access.js';
import { db, now } from './db.js';
import './db-config.js';
import { hub } from './lib/hub.js';
import type { AuthVars } from './lib/auth.js';
import { allLive, clearConversation, emitBot, getBotRow } from './store.js';

/**
 * Threads: the conversations a Bot has had. A thread is one generation of the Bot's rows, the same
 * number the engine uses for its own side of the conversation, so opening an old thread puts the
 * Bot back in it with its history.
 */

export interface Thread {
  generation: number;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: number;
  archived: boolean;
  deleted: boolean;
  current: boolean;
}

const TITLE_MAX = 60;

/** The first words of every conversation, in one query: an account may hold thousands of them. */
function firstWords(botId: string): Map<number, string> {
  const out = new Map<number, string>();
  const rows = db.prepare(`
    SELECT r.generation, r.body FROM rows r
    JOIN (SELECT generation, MIN(seq) seq FROM rows WHERE bot_id=? AND kind='message' GROUP BY generation) f
      ON f.generation = r.generation AND f.seq = r.seq
    WHERE r.bot_id=?`).all(botId, botId) as any[];
  for (const r of rows) {
    let b: any;
    try { b = JSON.parse(r.body); } catch { continue; }
    if (!b.text || b.deleted) continue;
    const line = String(b.text).replace(/\s+/g, ' ').trim();
    out.set(r.generation, line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line);
  }
  return out;
}

/** How many conversations one page of the list holds. */
export const THREAD_PAGE = 1000;

export function listThreads(botId: string, withDeleted = false): { current: number; threads: Thread[]; more: boolean } {
  const bot = getBotRow(botId);
  if (!bot) return { current: 0, threads: [], more: false };
  const seen = new Map<number, { createdAt: number; updatedAt: number; messages: number }>();
  for (const r of db.prepare('SELECT generation, MIN(created_at) c0, MAX(created_at) c1, COUNT(*) n FROM rows WHERE bot_id=? GROUP BY generation').all(botId) as any[]) {
    seen.set(r.generation, { createdAt: r.c0, updatedAt: r.c1, messages: r.n });
  }
  const titles = firstWords(botId);
  const meta = new Map<number, any>();
  for (const t of db.prepare('SELECT * FROM threads WHERE bot_id=?').all(botId) as any[]) meta.set(t.generation, t);
  for (const [gen, t] of meta) if (!seen.has(gen)) seen.set(gen, { createdAt: t.created_at, updatedAt: t.updated_at, messages: 0 });
  if (!seen.has(bot.generation)) seen.set(bot.generation, { createdAt: bot.updated_at, updatedAt: bot.updated_at, messages: 0 });
  const threads: Thread[] = [];
  for (const [generation, s] of seen) {
    const t = meta.get(generation);
    if (t?.deleted_at && !withDeleted) continue;
    threads.push({
      generation,
      title: t?.title || titles.get(generation) || '',
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      messages: s.messages,
      archived: !!t?.archived_at,
      deleted: !!t?.deleted_at,
      current: generation === bot.generation,
    });
  }
  threads.sort((a, b) => b.generation - a.generation);
  const more = threads.length > THREAD_PAGE;
  return { current: bot.generation, threads: more ? threads.slice(0, THREAD_PAGE) : threads, more };
}

function touch(botId: string, generation: number, patch: { title?: string; archived?: boolean; deleted?: boolean }) {
  const t = now();
  const cur = db.prepare('SELECT * FROM threads WHERE bot_id=? AND generation=?').get(botId, generation) as any;
  const title = patch.title !== undefined ? String(patch.title).replace(/[\0\n\r]/g, ' ').trim().slice(0, TITLE_MAX) : cur?.title ?? null;
  const archived = patch.archived !== undefined ? (patch.archived ? t : null) : cur?.archived_at ?? null;
  const deleted = patch.deleted !== undefined ? (patch.deleted ? t : null) : cur?.deleted_at ?? null;
  if (cur) db.prepare('UPDATE threads SET title=?, archived_at=?, deleted_at=?, updated_at=? WHERE bot_id=? AND generation=?').run(title, archived, deleted, t, botId, generation);
  else db.prepare('INSERT INTO threads(bot_id,generation,title,archived_at,deleted_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(botId, generation, title, archived, deleted, t, t);
}

/** Starts a new conversation: the Bot forgets the current one and begins another. */
export function newConversation(botId: string): number {
  const before = getBotRow(botId)?.generation ?? 0;
  clearConversation(botId);
  const gen = getBotRow(botId)?.generation ?? before + 1;
  touch(botId, gen, {});
  return gen;
}

export function registerThreads(api: Hono<AuthVars>, ownBot: (userId: string, id: string) => any) {
  api.get('/bots/:id/threads', (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    return c.json(listThreads(b.id, c.req.query('deleted') === '1'));
  });

  api.post('/bots/:id/threads', (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    if (allLive(c.get('user').id).some((l: any) => l.botId === b.id && l.isRunning)) return c.json({ error: 'busy' }, 409);
    return c.json({ generation: newConversation(b.id) });
  });

  api.post('/bots/:id/threads/:gen/select', (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    const gen = Number(c.req.param('gen'));
    const known = listThreads(b.id, true).threads.find((t) => t.generation === gen);
    if (!known || known.deleted) return c.json({ error: 'not found' }, 404);
    // A turn in progress belongs to the conversation it started in.
    if (allLive(c.get('user').id).some((l: any) => l.botId === b.id && l.isRunning)) return c.json({ error: 'busy' }, 409);
    const nextSeq = Number((db.prepare('SELECT COALESCE(MAX(seq),0) m FROM rows WHERE bot_id=? AND generation=?').get(b.id, gen) as any).m) + 1;
    db.prepare('UPDATE bots SET generation=?, next_seq=?, updated_at=? WHERE id=?').run(gen, nextSeq, now(), b.id);
    touch(b.id, gen, { archived: false });
    hub.emit(b.user_id, { type: 'cleared', botId: b.id, generation: gen });
    emitBot(b.id);
    return c.json({ generation: gen });
  });

  api.patch('/bots/:id/threads/:gen', async (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    // Renaming a conversation is for the owner and the administrators.
    if (b.user_id !== c.get('user').id && !canAdmin(c.get('user').id, b.id)) return c.json({ error: 'Only the owner can rename a conversation.' }, 403);
    const gen = Number(c.req.param('gen'));
    if (!listThreads(b.id, true).threads.some((t) => t.generation === gen)) return c.json({ error: 'not found' }, 404);
    const p: { title?: string; archived?: boolean; deleted?: boolean } = await c.req.json<{ title?: string; archived?: boolean; deleted?: boolean }>().catch(() => ({}));
    // The conversation in use cannot be thrown away: open another one first.
    if (p.deleted && gen === b.generation) return c.json({ error: 'current' }, 409);
    touch(b.id, gen, p);
    return c.json(listThreads(b.id, true));
  });
}
