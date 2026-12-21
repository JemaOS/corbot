import fs from 'node:fs';
import os from 'node:os';
import { Hono } from 'hono';
import { db } from './db.js';
import './db-config.js';
import type { AuthVars } from './lib/auth.js';
import { mask } from './lib/mask.js';
import { env } from './env.js';
import { allLive, listBots } from './store.js';
import { updateState } from './update.js';
import { isAdminUser } from './clients.js';

/**
 * One file that says how this install is doing: versions, what is running, how much there is, and
 * the last lines of the logs. Everything goes through the same mask as the logs, so a key or a
 * token can never be in it.
 */

function tail(file: string, lines = 120): string {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return mask(text.split('\n').slice(-lines).join('\n'));
  } catch { return ''; }
}

function count(table: string, where = ''): number {
  try { return Number((db.prepare(`SELECT COUNT(*) n FROM ${table}${where ? ` WHERE ${where}` : ''}`).get() as any)?.n ?? 0); } catch { return -1; }
}

export function diagnostics(userId: string) {
  const bots = listBots(userId);
  const live = allLive(userId);
  let free = 0, total = 0;
  try { const s = fs.statfsSync(env.dbPath); free = s.bavail * s.bsize; total = s.blocks * s.bsize; } catch { /* not this filesystem */ }
  return {
    generatedAt: new Date().toISOString(),
    app: { version: updateState().current, latest: updateState().latest, updateAvailable: updateState().updateAvailable, node: process.version, platform: `${os.platform()} ${os.release()}`, uptimeSeconds: Math.round(process.uptime()) },
    features: { connectedApps: !!env.composioKey, voice: !!env.xaiKey, devLogin: env.devLogin, scheduler: process.env.CORBOT_NO_SCHEDULER !== '1' },
    bots: bots.map((b) => ({ id: b.id, name: b.name, access: b.access, running: !!live.find((l) => l.botId === b.id)?.isRunning, waiting: live.find((l) => l.botId === b.id)?.awaiting?.reason ?? null })),
    data: {
      conversations: count('rows'),
      messages: count('rows', "kind='message'"),
      skills: count('skills'),
      routines: count('routines'),
      routineRuns: count('routine_runs'),
      workflowRuns: count('workflow_runs'),
      memories: count('memories'),
      vaultItems: count('vault_items'),
      files: (() => { try { return Number((db.prepare('SELECT COUNT(*) n FROM library_placements').get() as any).n); } catch { return -1; } })(),
    },
    disk: { database: (() => { try { return fs.statSync(env.dbPath).size; } catch { return 0; } })(), free, total },
    logs: { app: tail('/var/log/corbot/app.log'), update: tail('/var/log/corbot/update.log', 60) },
  };
}

export function registerDiagnostics(api: Hono<AuthVars>) {
  api.get('/diagnostics', (c) => {
    const user = c.get('user');
    // Only the owner of the install may take a copy of its logs.
    if (!isAdminUser(user.id, user.email)) return c.json({ error: 'only an administrator of this install can export its diagnostics' }, 403);
    return c.json(diagnostics(user.id));
  });
}
