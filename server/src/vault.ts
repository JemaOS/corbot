import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.js';
import { env } from './env.js';
import { ensureBotDir, ensureBotUser, ownFile, primaryOsUser } from './sandbox.js';

/**
 * The vault keeps what a Bot must never read: logins and API keys. Values are encrypted at rest with a
 * key derived from the server's own secret, and no route ever returns them. A Bot only asks for a
 * value to be typed into its screen, and the answer it gets says nothing about the value.
 */

const key = () => crypto.createHash('sha256').update(`corbot-vault:${env.sessionSecret}`).digest();

export function seal(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}

export function openVault(sealed: string): string {
  const [iv, tag, data] = sealed.split('.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

// ---------- the vault as the Bots use it ----------
// Logins, cards and contacts are typed into the page by fill_secret (the Bot never sees them).
// API keys are also written as files in the folder of each Bot they are shared with, so a command
// or a script can read a key without it ever passing through the chat. The folder is not the
// Library: nothing there shows up in the files view or in any route that returns content.

export const VAULT_FILES_ROOT = process.env.CORBOT_VAULT_ROOT ?? '/root/corbot/vault';

/** The folder of API key files for this Bot. */
export function vaultDirFor(botId: string): string {
  return path.join(VAULT_FILES_ROOT, botId);
}

/** A file name for an item: the name in lower case, letters and digits joined by dashes. */
export function vaultSlug(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || 'secret';
}

/** Is this item shared with this Bot? No Bot chosen means every Bot of the account. */
export function vaultItemFor(row: { bots?: string | null }, botId: string): boolean {
  let list: string[] = [];
  try { list = JSON.parse(row.bots ?? '[]'); } catch { list = []; }
  return !Array.isArray(list) || list.length === 0 || list.includes(botId);
}

/** Write every API key of the account to the folders of the Bots it is shared with; remove the rest. */
export function syncVaultFiles(userId: string): void {
  try {
    const bots = db.prepare("SELECT id, engine FROM bots WHERE user_id=? AND COALESCE(kind,'agent') <> 'room' AND deleted_at IS NULL").all(userId) as { id: string; engine: string | null }[];
    const keys = db.prepare("SELECT name, secret, bots FROM vault_items WHERE user_id=? AND kind='api_key'").all(userId) as { name: string; secret: string; bots: string | null }[];
    const live = new Set(bots.map((b) => b.id));
    for (const b of bots) {
      const osUser = b.engine === 'primary' ? primaryOsUser() : ensureBotUser(b.id, path.join(env.enginesDir, b.id));
      const dir = vaultDirFor(b.id);
      const wanted = new Map<string, string>();
      for (const k of keys) {
        if (!vaultItemFor(k, b.id)) continue;
        try { wanted.set(`${vaultSlug(k.name)}.key`, openVault(k.secret)); } catch { /* unreadable item */ }
      }
      if (!wanted.size) { fs.rmSync(dir, { recursive: true, force: true }); continue; }
      ensureBotDir(dir, osUser);
      for (const f of fs.readdirSync(dir)) if (!wanted.has(f)) fs.rmSync(path.join(dir, f), { force: true });
      for (const [f, v] of wanted) {
        const file = path.join(dir, f);
        fs.writeFileSync(file, v.endsWith('\n') ? v : `${v}\n`, { mode: 0o640 });
        try { fs.chmodSync(file, 0o640); } catch { /* mode is already set on creation */ }
        ownFile(file, osUser);
      }
      try { fs.chmodSync(dir, 0o2770); } catch { /* best effort */ }
    }
    // Folders left by Bots that no longer exist.
    try {
      for (const name of fs.readdirSync(VAULT_FILES_ROOT)) {
        if (!live.has(name)) fs.rmSync(path.join(VAULT_FILES_ROOT, name), { recursive: true, force: true });
      }
    } catch { /* no folder yet */ }
  } catch { /* the vault files are a convenience: the vault itself still works */ }
}

/** Refresh the vault files of every account (called once when the app starts). */
export function syncAllVaultFiles(): void {
  try {
    for (const u of db.prepare('SELECT DISTINCT user_id FROM vault_items').all() as { user_id: string }[]) syncVaultFiles(u.user_id);
  } catch { /* nothing to sync */ }
}
