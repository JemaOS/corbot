import crypto from 'node:crypto';
import { db } from './db.js';
import { hub } from './lib/hub.js';
import type { ServerEvent } from './types.js';

export type ShareRole = 'collaborator' | 'admin';

const botRow = (id: string) => db.prepare('SELECT * FROM bots WHERE id=?').get(id) as any;

/** What this person may do with a Bot: its owner, someone it was shared with, or nobody. */
export function roleOf(userId: string, botId: string): 'owner' | ShareRole | null {
  const b = botRow(botId);
  if (!b || b.deleted_at) return null;
  if (b.user_id === userId) return 'owner';
  const share = db.prepare("SELECT role FROM bot_shares WHERE bot_id=? AND user_id=? AND revoked_at IS NULL").get(botId, userId) as { role: ShareRole } | undefined;
  return share?.role ?? null;
}

export const canUse = (userId: string, botId: string) => roleOf(userId, botId) !== null;

/** The Bot this person may use, or null. The guard for everything a shared Bot offers. */
export function usableBot(userId: string, id: string) {
  return canUse(userId, id) ? botRow(id) : null;
}

/** Everyone who follows a Bot: its owner first, then the people it was shared with. */
export function participants(botId: string): string[] {
  const b = botRow(botId);
  if (!b) return [];
  const rows = db.prepare("SELECT user_id FROM bot_shares WHERE bot_id=? AND revoked_at IS NULL").all(botId) as { user_id: string }[];
  return [b.user_id, ...rows.map((r) => r.user_id)];
}

/** Tell everyone who follows a Bot. */
export function emitToBot(botId: string, ev: ServerEvent) {
  for (const u of participants(botId)) hub.emit(u, ev);
}

/** Who a Bot is shared with, for its owner. */
export function sharesOf(botId: string) {
  return db.prepare(`SELECT s.id, s.user_id AS userId, s.role, s.created_at AS createdAt, u.email, u.name
    FROM bot_shares s JOIN users u ON u.id = s.user_id
    WHERE s.bot_id=? AND s.revoked_at IS NULL ORDER BY s.created_at ASC`).all(botId) as {
    id: string; userId: string; role: ShareRole; createdAt: number; email: string; name: string;
  }[];
}

/** The invitations of a Bot that can still be opened. */
export function openInvites(botId: string) {
  return db.prepare(`SELECT id, role, expires_at AS expiresAt, max_uses AS maxUses, used_count AS usedCount, created_at AS createdAt
    FROM bot_invites WHERE bot_id=? AND used_count < max_uses AND expires_at > ? ORDER BY created_at DESC`).all(botId, Date.now()) as {
    id: string; role: ShareRole; expiresAt: number; maxUses: number; usedCount: number; createdAt: number;
  }[];
}

export const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
