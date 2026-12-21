import { Hono } from 'hono';
import crypto from 'node:crypto';
import { db, now } from './db.js';
import { createClientViewToken } from './client-view.js';
import { env } from './env.js';
import { newId } from './lib/ids.js';
import { requireUser, type AuthVars } from './lib/auth.js';

/**
 * Clients: one per account, and one project per client.
 *
 * The first time someone signs in, the app asks who the client is and what the project is called;
 * routes.ts saves that and creates the project's bot. A client is a single row tied to the account
 * (UNIQUE user_id), so an account cannot end up with two clients, and a second bot is refused once a
 * client exists: one client, one project.
 */
export interface Client { id: string; kind: 'client' | 'personal'; name: string; project: string; website: string; notes: string; createdAt: number }

const toClient = (r: any): Client => ({
  id: r.id, kind: r.kind === 'personal' ? 'personal' : 'client', name: r.name, project: r.project, website: r.website, notes: r.notes, createdAt: r.created_at,
});

export function clientOf(userId: string): Client | null {
  const row = db.prepare('SELECT * FROM clients WHERE user_id=?').get(userId) as any;
  return row ? toClient(row) : null;
}

export function createClientRow(userId: string, input: { kind?: 'client' | 'personal'; name: string; project: string; website?: string; notes?: string }): Client {
  const id = newId('cli');
  const kind = input.kind === 'personal' ? 'personal' : 'client';
  db.prepare('INSERT INTO clients(id,user_id,kind,name,project,website,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, userId, kind, input.name, input.project, input.website ?? '', input.notes ?? '', now(), now());
  return clientOf(userId)!;
}

/** Change a client's card. Only the fields given are touched. */
export function updateClientRow(userId: string, patch: { kind?: 'client' | 'personal'; name?: string; project?: string; website?: string; notes?: string }): Client | null {
  const current = clientOf(userId);
  if (!current) return null;
  const next = {
    kind: patch.kind ?? current.kind,
    name: (patch.name ?? current.name).trim().slice(0, 80) || current.name,
    project: (patch.project ?? current.project).trim().slice(0, 60) || current.project,
    website: (patch.website ?? current.website).trim().slice(0, 200),
    notes: (patch.notes ?? current.notes).trim().slice(0, 2000),
  };
  db.prepare('UPDATE clients SET kind=?, name=?, project=?, website=?, notes=?, updated_at=? WHERE user_id=?')
    .run(next.kind, next.name, next.project, next.website, next.notes, now(), userId);
  return clientOf(userId);
}

export function deleteClientRow(userId: string): void {
  db.prepare('DELETE FROM clients WHERE user_id=?').run(userId);
}

/** What the client form starts with: the account's own name, and the project its main bot already has. */
export function clientSuggestion(userId: string): { name: string; project: string } {
  const user = db.prepare('SELECT name, email FROM users WHERE id=?').get(userId) as any;
  const bot = db.prepare("SELECT name FROM bots WHERE user_id=? AND COALESCE(hidden,0)=0 AND COALESCE(kind,'agent')<>'room' ORDER BY is_primary DESC, created_at ASC LIMIT 1").get(userId) as any;
  return {
    name: String(user?.name ?? user?.email?.split('@')[0] ?? '').trim(),
    project: String(bot?.name ?? '').trim(),
  };
}

/** Is this the person who owns the install? The owner is always an administrator and cannot be removed. */
export const isOwner = (email: string) => !!env.ownerEmail && email.toLowerCase() === env.ownerEmail.toLowerCase();

/** Is the account named by its id an administrator (the owner, or a client promoted by an administrator)? */
export function isAdminUser(userId: string, email?: string): boolean {
  if (email && isOwner(email)) return true;
  try { return !!((db.prepare('SELECT is_admin FROM users WHERE id=?').get(userId) as any)?.is_admin); } catch { return false; }
}

/** Promote an account to administrator, or take that role away. */
export function setUserAdmin(userId: string, admin: boolean): void {
  db.prepare('UPDATE users SET is_admin=? WHERE id=?').run(admin ? 1 : 0, userId);
}

/** One-time sign-in links (also made by POST /api/auth/owner). Kept in memory: a restart drops them. */
export const signInLinks = new Map<string, { userId: string; expires: number }>();

export const clientsApi = new Hono<AuthVars>();

/** Set by routes.ts: wipes an account completely (Bots, engines, screens, files, sessions, user). */
let destroyAccount: (userId: string) => Promise<void> = async () => { throw new Error('account deletion is not wired'); };
export function setAccountDestroyer(fn: (userId: string) => Promise<void>) { destroyAccount = fn; }

/** Every client of this install. Only the owner sees this. */
clientsApi.get('/', requireUser, (c) => {
  const user = c.get('user');
  if (!isAdminUser(user.id, user.email)) return c.json({ error: 'only an administrator of this install can see every client' }, 403);
  const rows = db.prepare(
    `SELECT cl.*, u.email AS email, u.id AS user_id,
            (SELECT COUNT(*) FROM bots b WHERE b.user_id=cl.user_id AND COALESCE(b.hidden,0)=0 AND COALESCE(b.kind,'agent')<>'room') AS bots,
            (SELECT COUNT(*) FROM tasks t JOIN bots b ON b.id=t.bot_id WHERE b.user_id=cl.user_id AND t.state<>'done' AND b.deleted_at IS NULL) AS open_tasks,
            (SELECT MAX(b.updated_at) FROM bots b WHERE b.user_id=cl.user_id) AS last_activity
       FROM clients cl JOIN users u ON u.id=cl.user_id
      ORDER BY cl.created_at DESC`,
  ).all() as any[];
  return c.json({
    clients: rows.map((r) => ({
      id: r.id, kind: r.kind === 'personal' ? 'personal' : 'client', name: r.name, project: r.project, website: r.website, notes: r.notes, email: r.email,
      bots: r.bots, openTasks: r.open_tasks, lastActivity: r.last_activity ?? r.updated_at, createdAt: r.created_at,
      admin: isAdminUser(r.user_id, r.email), owner: isOwner(r.email),
    })),
  });
});

/** Open a client in a new tab of the owner's browser, without touching the owner's own session. */
clientsApi.post('/:id/open', requireUser, (c) => {
  const user = c.get('user');
  if (!isAdminUser(user.id, user.email)) return c.json({ error: 'only an administrator of this install can open a client' }, 403);
  const row = db.prepare('SELECT user_id FROM clients WHERE id=?').get(c.req.param('id')) as any;
  if (!row) return c.json({ error: 'not found' }, 404);
  const token = createClientViewToken(row.user_id, user.id);
  return c.json({ url: `${env.appUrl}/?client=${encodeURIComponent(token)}` });
});

/** Delete a client completely: the account, its Bots and everything attached to them. Owner only. */
clientsApi.delete('/:id', requireUser, async (c) => {
  const user = c.get('user');
  if (!isAdminUser(user.id, user.email)) return c.json({ error: 'only an administrator of this install can delete a client' }, 403);
  const row = db.prepare('SELECT cl.user_id, u.email FROM clients cl JOIN users u ON u.id=cl.user_id WHERE cl.id=?').get(c.req.param('id')) as any;
  if (!row) return c.json({ error: 'not found' }, 404);
  if (isOwner(row.email)) return c.json({ error: 'The owner\'s client cannot be deleted.' }, 400);
  try {
    await destroyAccount(row.user_id);
  } catch (e: any) {
    console.warn('[clients] delete failed', e?.message ?? e);
    return c.json({ error: 'Could not delete this client completely.' }, 500);
  }
  return c.json({ ok: true });
});

/** Promote a client to administrator (they then see every client and can promote others), or demote them. */
clientsApi.post('/:id/admin', requireUser, async (c) => {
  const user = c.get('user');
  if (!isAdminUser(user.id, user.email)) return c.json({ error: 'only an administrator of this install can change administrators' }, 403);
  const row = db.prepare('SELECT cl.user_id, u.email FROM clients cl JOIN users u ON u.id=cl.user_id WHERE cl.id=?').get(c.req.param('id')) as any;
  if (!row) return c.json({ error: 'not found' }, 404);
  if (isOwner(row.email)) return c.json({ error: 'The owner of this install is always an administrator.' }, 400);
  if (row.user_id === user.id) return c.json({ error: 'You cannot change your own administrator role.' }, 400);
  const body = await c.req.json<{ admin?: boolean }>().catch(() => ({} as { admin?: boolean }));
  const admin = !!body.admin;
  setUserAdmin(row.user_id, admin);
  return c.json({ ok: true, admin });
});

/** A link that signs one browser in as this client, once, for a quarter of an hour. */
clientsApi.post('/:id/link', requireUser, (c) => {
  const user = c.get('user');
  if (!isAdminUser(user.id, user.email)) return c.json({ error: 'only an administrator of this install can open a client' }, 403);
  const row = db.prepare('SELECT user_id FROM clients WHERE id=?').get(c.req.param('id')) as any;
  if (!row) return c.json({ error: 'not found' }, 404);
  const token = crypto.randomBytes(24).toString('base64url');
  signInLinks.set(token, { userId: row.user_id, expires: Date.now() + 15 * 60_000 });
  return c.json({ url: `${env.appUrl}/api/auth/link/${token}` });
});
