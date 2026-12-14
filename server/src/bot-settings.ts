import { Hono } from 'hono';
import { canAdmin } from './access.js';
import { db, now } from './db.js';
import './db-config.js';
import { newId } from './lib/ids.js';
import type { AuthVars } from './lib/auth.js';
import { emitBot, getBot, getBotRow } from './store.js';
import { syncPersona } from './engine.js';
import { readyScreen } from './computer.js';
import { createBot, UserError } from './bots.js';

/** What a Bot may do on its own: nothing that changes anything, only after an approval, or anything. */
export type Access = 'workspace' | 'ask' | 'full';
export const ACCESS: Access[] = ['workspace', 'ask', 'full'];
const KEEP = 20;

export const accessOf = (botId: string): Access => {
  const a = (getBotRow(botId) as any)?.access;
  return ACCESS.includes(a) ? a : 'full';
};

/** The current instructions of a Bot, with the versions before them. */
export function instructionsState(botId: string) {
  const b = getBotRow(botId) as any;
  const history = db.prepare('SELECT version, length(text) length, created_at FROM bot_instructions WHERE bot_id=? ORDER BY version DESC LIMIT ?').all(botId, KEEP) as any[];
  return { text: b?.instructions ?? '', version: b?.instructions_version ?? 0, history: history.map((h) => ({ version: h.version, length: h.length, createdAt: h.created_at })) };
}

function saveInstructions(botId: string, text: string) {
  const b = getBotRow(botId) as any;
  const version = (b?.instructions_version ?? 0) + 1;
  // The first change keeps what was there before, so even the first one can be taken back.
  if (version === 1) db.prepare('INSERT OR IGNORE INTO bot_instructions(bot_id,version,text,created_at) VALUES (?,?,?,?)').run(botId, 0, b?.instructions ?? '', now());
  db.prepare('INSERT INTO bot_instructions(bot_id,version,text,created_at) VALUES (?,?,?,?)').run(botId, version, text, now());
  db.prepare('UPDATE bots SET instructions=?, instructions_version=?, updated_at=? WHERE id=?').run(text, version, now(), botId);
  db.prepare('DELETE FROM bot_instructions WHERE bot_id=? AND version<=?').run(botId, version - KEEP);
  syncPersona(botId);
  emitBot(botId);
  return version;
}

export function registerBotSettings(api: Hono<AuthVars>, ownBot: (userId: string, id: string) => any) {
  api.get('/bots/:id/instructions', (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    return c.json(instructionsState(b.id));
  });

  /** Saving is checked against the version the editor started from, so two windows cannot overwrite each other. */
  api.put('/bots/:id/instructions', async (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    const p: { text?: string; baseVersion?: number } = await c.req.json<{ text?: string; baseVersion?: number }>().catch(() => ({}));
    if (typeof p.text !== 'string') return c.json({ error: 'bad-text' }, 400);
    const cur = instructionsState(b.id);
    if (p.baseVersion !== undefined && p.baseVersion !== cur.version) return c.json({ error: 'conflict', ...cur }, 409);
    if (p.text === cur.text) return c.json(cur);
    saveInstructions(b.id, p.text);
    return c.json(instructionsState(b.id));
  });

  api.post('/bots/:id/instructions/restore', async (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    // Changing what a Bot is allowed to do is for the owner and the administrators.
    if (b.user_id !== c.get('user').id && !canAdmin(c.get('user').id, b.id)) return c.json({ error: 'Only the owner can change this.' }, 403);
    const { version }: { version?: number } = await c.req.json<{ version?: number }>().catch(() => ({}));
    const row = db.prepare('SELECT text FROM bot_instructions WHERE bot_id=? AND version=?').get(b.id, Number(version)) as any;
    if (!row) return c.json({ error: 'not found' }, 404);
    saveInstructions(b.id, row.text);
    return c.json(instructionsState(b.id));
  });

  api.post('/bots/:id/access', async (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    // Changing what a Bot is allowed to do is the owner's call.
    if (b.user_id !== c.get('user').id) return c.json({ error: 'Only the owner can change this.' }, 403);
    const { access }: { access?: string } = await c.req.json<{ access?: string }>().catch(() => ({}));
    if (!ACCESS.includes(access as Access)) return c.json({ error: 'bad-access' }, 400);
    db.prepare('UPDATE bots SET access=?, updated_at=? WHERE id=?').run(access, now(), b.id);
    emitBot(b.id);
    return c.json({ bot: getBot(b.id) });
  });

  /** A copy of a Bot: its look, its instructions and its skills. Routines are not copied: they would run twice. */
  api.post('/bots/:id/duplicate', async (c) => {
    const b = ownBot(c.get('user').id, c.req.param('id'));
    if (!b) return c.json({ error: 'not found' }, 404);
    // Changing what a Bot is allowed to do is the owner's call.
    if (b.user_id !== c.get('user').id) return c.json({ error: 'Only the owner can change this.' }, 403);
    try {
      const copy = createBot(c.get('user').id, {
        name: `${b.name} (copy)`.slice(0, 60),
        label: b.label ?? '',
        description: b.description ?? '',
        instructions: b.instructions ?? '',
        avatarShape: b.avatar_shape,
        avatarColor: b.avatar_color,
        mode: b.mode,
      });
      for (const s of db.prepare('SELECT name, description, body FROM skills WHERE bot_id=?').all(b.id) as any[]) {
        db.prepare('INSERT INTO skills(id,bot_id,name,description,body,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(newId('skl'), copy.id, s.name, s.description ?? '', s.body, now(), now());
      }
      db.prepare('UPDATE bots SET access=? WHERE id=?').run(accessOf(b.id), copy.id);
      // A copy gets a screen of its own now, dressed as its own computer. Waiting for its first turn
      // would leave it with no screen at all, and the person would be looking at the one they left.
      await readyScreen(c.get('user').id, copy.id, { redress: true }).catch((e) => console.warn('[computer] the copy has no screen yet', e?.message ?? e));
      emitBot(copy.id);
      return c.json({ bot: getBot(copy.id) });
    } catch (e: any) {
      if (e instanceof UserError) return c.json({ error: e.message }, 409);
      throw e;
    }
  });
}
