import crypto from 'node:crypto';
import { db, now } from './db.js';
import type { User } from './types.js';

/**
 * Per-tab client view: the owner of the install opens a client's account in a new browser tab
 * without replacing their own session cookie. The tab gets a short-lived token (kept in memory,
 * sent as X-Corbot-Client on each API call and as ?client= on the event stream). Closing the
 * token (or the tab leaving the view) drops it; the owner's other tabs are untouched.
 */
const TTL_MS = 12 * 3600_000;

const tokens = new Map<string, { userId: string; ownerId: string; expires: number }>();

export function createClientViewToken(userId: string, ownerId: string): string {
  const t = crypto.randomBytes(24).toString('base64url');
  tokens.set(t, { userId, ownerId, expires: now() + TTL_MS });
  return t;
}

export function userFromClientViewToken(token: string | undefined): User | null {
  if (!token) return null;
  const v = tokens.get(token);
  if (!v) return null;
  if (v.expires < now()) { tokens.delete(token); return null; }
  const r = db.prepare('SELECT id, email, name, avatar_url FROM users WHERE id=?').get(v.userId) as any;
  if (!r) { tokens.delete(token); return null; }
  return { id: r.id, email: r.email, name: r.name, avatarUrl: r.avatar_url };
}

export function clientViewValid(token: string | undefined): boolean {
  if (!token) return false;
  const v = tokens.get(token);
  if (!v || v.expires < now()) { if (v) tokens.delete(token); return false; }
  return true;
}

export function dropClientViewToken(token: string | undefined) {
  if (token) tokens.delete(token);
}
