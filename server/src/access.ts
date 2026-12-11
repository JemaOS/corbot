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

/** May this person set the Bot up: its owner, or an administrator it was shared with. */
export const canAdmin = (userId: string, botId: string) => { const r = roleOf(userId, botId); return r === 'owner' || r === 'admin'; };

/** The Bot this person may set up, or null. */
export function adminBot(userId: string, id: string) {
  return canAdmin(userId, id) ? botRow(id) : null;
}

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

// ---------- the person who comes from an invitation ----------

/**
 * The account of someone who opened an invitation without having one. No email, no password: the
 * link is what lets them in, and the account only ever sees the Bot of that invitation.
 */
/** The account of the person who opened this invitation, with the name they gave. Null when the address already has an account. */
export function guestAccount(inviteId: string, name: string, email: string): string | null {
  const mail = email.trim().toLowerCase();
  const mine = `invite-${inviteId}@guest.invalid`;
  const found = db.prepare('SELECT id FROM users WHERE email=?').get(mine) as { id: string } | undefined;
  if (found) {
    // The same invitation opened again: the name is kept up to date.
    db.prepare('UPDATE users SET name=? WHERE id=?').run(name, found.id);
    return found.id;
  }
  if (mail) {
    const other = db.prepare('SELECT id, guest_invite FROM users WHERE lower(email)=lower(?)').get(mail) as { id: string; guest_invite: string | null } | undefined;
    // The same person, from another invitation: they keep the account they already have. An address
    // that belongs to a real account is left alone: that person signs in.
    if (other) {
      if (!other.guest_invite) return null;
      db.prepare('UPDATE users SET name=? WHERE id=?').run(name, other.id);
      return other.id;
    }
  }
  const id = `usr_${crypto.randomBytes(9).toString('base64url')}`;
  db.prepare('INSERT INTO users(id,email,name,created_at,guest_invite) VALUES (?,?,?,?,?)').run(id, mail || mine, name, Date.now(), inviteId);
  return id;
}

export const isGuest = (userId: string) => !!db.prepare('SELECT 1 FROM users WHERE id=? AND guest_invite IS NOT NULL').get(userId);

// ---------- what was done, and by whom ----------

/** A line for the trail. It must never be the reason an action fails. */
export function audit(botId: string, userId: string, action: string, detail = '') {
  try {
    db.prepare('INSERT INTO bot_audit(id,bot_id,user_id,action,detail,created_at) VALUES (?,?,?,?,?,?)')
      .run(`aud_${crypto.randomBytes(9).toString('base64url')}`, botId, userId, action, String(detail).slice(0, 300), Date.now());
  } catch { /* the trail is a record, not a gate */ }
}

/** The last lines of the trail, newest first. */
export function auditOf(botId: string, limit = 40) {
  return db.prepare(`SELECT a.id, a.action, a.detail, a.created_at AS createdAt, u.email, u.name
    FROM bot_audit a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.bot_id=? ORDER BY a.created_at DESC LIMIT ?`).all(botId, limit) as {
    id: string; action: string; detail: string; createdAt: number; email: string | null; name: string | null;
  }[];
}

// ---------- what a guest may spend ----------

/** The monthly allowance of a person on a Bot, in tokens. 0 means no limit. */
export function quotaOf(botId: string, userId: string): number {
  const row = db.prepare('SELECT monthly_tokens FROM bot_quotas WHERE bot_id=? AND user_id=?').get(botId, userId) as { monthly_tokens: number } | undefined;
  return row?.monthly_tokens ?? 0;
}

export function setQuota(botId: string, userId: string, monthlyTokens: number) {
  db.prepare(`INSERT INTO bot_quotas(bot_id,user_id,monthly_tokens,updated_at) VALUES (?,?,?,?)
    ON CONFLICT(bot_id,user_id) DO UPDATE SET monthly_tokens=excluded.monthly_tokens, updated_at=excluded.updated_at`).run(botId, userId, Math.max(0, Math.round(monthlyTokens)), Date.now());
}

/** What a person made the Bot spend since the start of the month, in tokens. */
export function spentThisMonth(botId: string, userId: string): number {
  const start = new Date();
  start.setDate(1); start.setHours(0, 0, 0, 0);
  const row = db.prepare('SELECT COALESCE(SUM(total_tokens),0) AS n FROM turn_usage WHERE bot_id=? AND by_user=? AND created_at >= ?').get(botId, userId, start.getTime()) as { n: number };
  return row.n;
}
