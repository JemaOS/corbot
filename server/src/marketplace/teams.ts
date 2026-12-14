import { db, now } from '../db.js';
import '../db-config.js';
import { newId } from '../lib/ids.js';
import { hub } from '../lib/hub.js';
import { createBot, UserError } from '../bots.js';
import { listRoutines } from '../store.js';
import { scheduleRoutine } from '../routines.js';
import { getTemplate } from '../marketplace.js';

/**
 * A team: a whole company in one click. Each pack is a list of ready-made agents; installing it adds
 * them all, as far as the account has room for, and remembers what it added so the whole thing can be
 * taken back in one click.
 */

export interface TeamPack {
  id: string;
  name: string;
  description: string;
  /** Template ids, in the order they are added. */
  members: string[];
}

export const TEAM_PACKS: TeamPack[] = [
  {
    id: 'tech',
    name: 'Tech company',
    description: 'A technical direction, a project lead, architecture, code review, tests and infrastructure.',
    members: ['cto', 'it-project-manager', 'systems-architect', 'code-reviewer', 'test-writer', 'devops-engineer'],
  },
  {
    id: 'marketing',
    name: 'Marketing agency',
    description: 'Strategy, copy, content, SEO, social media and brand.',
    members: ['marketing-manager', 'copywriter', 'content-manager', 'seo-manager', 'social-media-manager', 'brand-manager'],
  },
  {
    id: 'sales',
    name: 'Sales team',
    description: 'A sales director, field and inside sales, account management, presales and customer success.',
    members: ['sales-director', 'b2b-sales-rep', 'inside-sales-advisor', 'account-manager', 'presales-engineer', 'customer-success-manager'],
  },
  {
    id: 'support',
    name: 'Support team',
    description: 'A contact centre lead, two levels of support, after-sales and chat.',
    members: ['contact-center-manager', 'support-agent-l1', 'support-agent-l2', 'chat-support-agent', 'after-sales-manager'],
  },
  {
    id: 'finance',
    name: 'Finance and admin',
    description: 'Accounting, controlling, treasury, payroll, billing and analysis.',
    members: ['general-accountant', 'management-controller', 'treasurer', 'payroll-manager', 'billing-manager', 'financial-analyst'],
  },
  {
    id: 'people',
    name: 'HR and legal',
    description: 'Recruiting, HR, training, corporate and contract law, data protection.',
    members: ['recruiter', 'hr-generalist', 'training-officer', 'corporate-counsel', 'contract-counsel', 'data-protection-officer'],
  },
];

export interface TeamPackView extends TeamPack {
  agents: { id: string; name: string; label: string; description: string }[];
  missing: string[];
}

export function listPacks(): TeamPackView[] {
  return TEAM_PACKS.map((p) => {
    const agents: TeamPackView['agents'] = [];
    const missing: string[] = [];
    for (const id of p.members) {
      const t = getTemplate(id);
      if (t) agents.push({ id, name: t.name, label: t.label ?? '', description: t.description ?? '' });
      else missing.push(id);
    }
    return { ...p, agents, missing };
  });
}

/** Add one ready-made agent, the way the marketplace does. */
function installTemplate(userId: string, templateId: string): string {
  const t = getTemplate(templateId);
  if (!t) throw new UserError('This agent is no longer available.');
  const bot = createBot(userId, { name: t.name, label: t.label, description: t.description, instructions: t.instructions, avatarShape: t.avatarShape, avatarColor: t.avatarColor, mode: t.mode });
  const at = now();
  db.transaction(() => {
    for (const s of t.skills) db.prepare('INSERT INTO skills(id,bot_id,name,body,description,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(newId('skl'), bot.id, s.name, s.body, s.description, at, at);
    for (const r of t.routines) db.prepare('INSERT INTO routines(id,bot_id,name,prompt,schedule,timezone,enabled,created_at) VALUES (?,?,?,?,?,?,1,?)').run(newId('rt'), bot.id, r.name, r.prompt, r.schedule, r.timezone, at);
  })();
  for (const r of listRoutines(bot.id)) scheduleRoutine(r);
  hub.emit(userId, { type: 'routines', botId: bot.id });
  return bot.id;
}

/**
 * Install a pack. The account's limit is a hard stop: what fits is added, and the rest is reported,
 * so a person never ends up with half a company and no idea why.
 */
export function installPack(userId: string, packId: string, limit: number): { installId: string; created: string[]; skipped: string[]; reason?: string } {
  const pack = TEAM_PACKS.find((p) => p.id === packId);
  if (!pack) throw new UserError('This team does not exist.');
  const installId = newId('tmi');
  const created: string[] = [];
  const skipped: string[] = [];
  let reason: string | undefined;
  for (const id of pack.members) {
    if (db.prepare('SELECT COUNT(*) AS n FROM bots WHERE user_id=? AND COALESCE(kind,\'agent\')<>\'room\' AND deleted_at IS NULL').get(userId) as any as number >= limit) {
      skipped.push(id);
      reason = 'This account has no room for more Bots.';
      continue;
    }
    try { created.push(installTemplate(userId, id)); }
    catch (e: any) { skipped.push(id); reason = e?.message ?? reason; }
  }
  if (created.length) {
    db.prepare('INSERT INTO team_installs(id,user_id,pack_id,bot_ids,created_at) VALUES (?,?,?,?,?)')
      .run(installId, userId, pack.id, JSON.stringify(created), now());
  }
  hub.emit(userId, { type: 'roster' });
  return { installId, created, skipped, reason };
}

export function lastInstalls(userId: string): { id: string; packId: string; bots: number; createdAt: number }[] {
  return (db.prepare('SELECT * FROM team_installs WHERE user_id=? ORDER BY created_at DESC LIMIT 10').all(userId) as any[])
    .map((r) => ({ id: r.id, packId: r.pack_id, bots: (JSON.parse(r.bot_ids) as string[]).length, createdAt: r.created_at }));
}

export function installBots(userId: string, installId: string): string[] {
  const row = db.prepare('SELECT bot_ids FROM team_installs WHERE id=? AND user_id=?').get(installId, userId) as any;
  if (!row) throw new UserError('This installation does not exist.');
  const ids = JSON.parse(row.bot_ids) as string[];
  db.prepare('DELETE FROM team_installs WHERE id=? AND user_id=?').run(installId, userId);
  return ids;
}
