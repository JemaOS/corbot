import crypto from 'node:crypto';
import { db, now } from './db.js';
import type { User } from './types.js';

/**
 * Per-tab client view: the owner of the install opens a client's account in a new browser tab
 * without replacing their own session cookie. The tab gets a token (kept in the database, sent as
 * X-Corbot-Client on each API call and as ?client= on the event stream). It has NO time limit: it
 * stays valid until the owner leaves the view ("Quitter cette vue"), deletes the client, or revokes
 * the view; it survives server restarts, so an open tab keeps working. The owner's other tabs are
 * untouched.
 */

/** Persist the view tokens so a deploy or restart never signs a client-view tab out. */
db.exec(`
CREATE TABLE IF NOT EXISTS client_view_tokens (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`);

export function createClientViewToken(userId: string, ownerId: string): string {
  const t = crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO client_view_tokens(token, user_id, owner_id, created_at) VALUES (?,?,?,?)').run(t, userId, ownerId, now());
  return t;
}

export function userFromClientViewToken(token: string | undefined): User | null {
  if (!token) return null;
  const v = db.prepare('SELECT user_id FROM client_view_tokens WHERE token=?').get(token) as { user_id: string } | undefined;
  if (!v) return null;
  const r = db.prepare('SELECT id, email, name, avatar_url FROM users WHERE id=?').get(v.user_id) as any;
  if (!r) { db.prepare('DELETE FROM client_view_tokens WHERE token=?').run(token); return null; }
  return { id: r.id, email: r.email, name: r.name, avatarUrl: r.avatar_url };
}

export function clientViewValid(token: string | undefined): boolean {
  if (!token) return false;
  return !!db.prepare('SELECT 1 FROM client_view_tokens WHERE token=?').get(token);
}

export function dropClientViewToken(token: string | undefined) {
  if (token) db.prepare('DELETE FROM client_view_tokens WHERE token=?').run(token);
}

/** Forget every open view of a client (when that account is deleted). */
export function dropClientViewsOf(userId: string) {
  db.prepare('DELETE FROM client_view_tokens WHERE user_id=?').run(userId);
  db.prepare('DELETE FROM client_view_tokens WHERE owner_id=?').run(userId);
}
