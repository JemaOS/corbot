import { db, now } from './db.js';
import './db-config.js';
import { newId } from './lib/ids.js';
import { hub } from './lib/hub.js';
import { audit } from './access.js';
import { createRoom } from './agent/rooms.js';
import type { Task } from './types.js';

/**
 * A project: several Bots working on the same thing, together.
 *
 * A project is a group chat (the room, where they talk) and a task list they share. One Bot leads it:
 * it decides who does what and reports. The rules that keep it from running away are here, in one
 * place: nobody hands work to themselves, a task changes hands only a few times, a pair of Bots waits
 * before talking again, and when a limit is reached the question goes to the person, not to another Bot.
 */

/** How many times one task may change hands before the person decides. */
export const MAX_HANDOFFS = 3;
/** How long two Bots wait before one can hand work to the other again. */
const COOLDOWN_MS = 30_000;

export interface ProjectTask { id: string; title: string; note: string; state: string; botId: string | null; botName: string | null; handoffs: number }
export interface Project { id: string; name: string; leadBotId: string; leadName: string; roomId: string | null; createdAt: number; closedAt: number | null; tasks: ProjectTask[] }

const projectTaskUser = (projectId: string) => db.prepare('SELECT p.user_id, p.lead_bot_id FROM projects p WHERE p.id=?').get(projectId) as { user_id: string; lead_bot_id: string } | undefined;

const cooldown = new Map<string, number>();

export function createProject(userId: string, name: string, leadBotId: string, memberIds: string[]): { id: string; roomId: string } {
  const members = [...new Set([leadBotId, ...memberIds])];
  const roomId = members.length > 1 ? createRoom(userId, name, members) : '';
  const id = newId('prj');
  db.prepare('INSERT INTO projects(id,user_id,name,lead_bot_id,room_id,created_at) VALUES (?,?,?,?,?,?)')
    .run(id, userId, name.slice(0, 80), leadBotId, roomId || null, now());
  audit(leadBotId, userId, 'project', `created "${name}" with ${members.length} Bots`);
  hub.emit(userId, { type: 'roster' });
  return { id, roomId };
}

export function addTask(userId: string, projectId: string, title: string, note = '', botId: string | null = null): string {
  const id = newId('ptk');
  const at = now();
  db.prepare('INSERT INTO project_tasks(id,project_id,title,note,state,bot_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, projectId, String(title).slice(0, 200), String(note).slice(0, 1000), botId ? 'working' : 'open', botId, at, at);
  // The Tasks page (all of the account's work) follows project tasks live.
  hub.emit(userId, { type: 'tasks', botId: botId || projectOf(userId, projectId)?.lead_bot_id || '' });
  return id;
}

export function updateTask(projectId: string, taskId: string, patch: { state?: string; botId?: string | null; note?: string; title?: string }) {
  const row = db.prepare('SELECT * FROM project_tasks WHERE id=? AND project_id=?').get(taskId, projectId) as any;
  if (!row) return false;
  db.prepare('UPDATE project_tasks SET title=?, note=?, state=?, bot_id=?, updated_at=? WHERE id=?')
    .run(patch.title ?? row.title, patch.note ?? row.note, patch.state ?? row.state, patch.botId === undefined ? row.bot_id : patch.botId, now(), taskId);
  const u = projectTaskUser(projectId);
  if (u) hub.emit(u.user_id, { type: 'tasks', botId: patch.botId === undefined ? row.bot_id : patch.botId ?? u.lead_bot_id });
  return true;
}

export function projectOf(userId: string, projectId: string): any {
  return db.prepare('SELECT * FROM projects WHERE id=? AND user_id=?').get(projectId, userId);
}

export function listProjects(userId: string, botId?: string): Project[] {
  const rows = (botId
    ? db.prepare(`SELECT DISTINCT p.* FROM projects p LEFT JOIN project_tasks t ON t.project_id=p.id
                  WHERE p.user_id=? AND (p.lead_bot_id=? OR t.bot_id=?) ORDER BY p.created_at DESC LIMIT 20`).all(userId, botId, botId)
    : db.prepare('SELECT * FROM projects WHERE user_id=? ORDER BY created_at DESC LIMIT 20').all(userId)) as any[];
  return rows.map((p) => {
    const lead = db.prepare('SELECT name FROM bots WHERE id=?').get(p.lead_bot_id) as any;
    const tasks = (db.prepare('SELECT * FROM project_tasks WHERE project_id=? ORDER BY created_at').all(p.id) as any[]).map((t) => {
      const b = t.bot_id ? (db.prepare('SELECT name FROM bots WHERE id=?').get(t.bot_id) as any) : null;
      return { id: t.id, title: t.title, note: t.note, state: t.state, botId: t.bot_id ?? null, botName: b?.name ?? null, handoffs: t.handoffs };
    });
    return { id: p.id, name: p.name, leadBotId: p.lead_bot_id, leadName: lead?.name ?? '', roomId: p.room_id ?? null, createdAt: p.created_at, closedAt: p.closed_at ?? null, tasks };
  });
}

/** The project stops: its tasks are closed, and nobody is handed anything else. */
export function stopProject(userId: string, projectId: string): boolean {
  const p = projectOf(userId, projectId);
  if (!p) return false;
  db.prepare('UPDATE projects SET closed_at=? WHERE id=?').run(now(), projectId);
  db.prepare("UPDATE project_tasks SET state='stopped', updated_at=? WHERE project_id=? AND state<>'done'").run(now(), projectId);
  audit(p.lead_bot_id, userId, 'project', `stopped "${p.name}"`);
  hub.emit(userId, { type: 'tasks', botId: p.lead_bot_id });
  return true;
}

/**
 * Hand a task to a Bot of the project. Returns what happened, never throws: the Bot that asks is
 * told why a hand-over was refused, and the person is told when a limit was reached.
 */
export function handoff(userId: string, projectId: string, taskId: string, fromBotId: string, toBotId: string): { ok: boolean; say: string; escalate?: boolean } {
  const p = projectOf(userId, projectId);
  if (!p || p.closed_at) return { ok: false, say: 'This project is closed.' };
  const task = db.prepare('SELECT * FROM project_tasks WHERE id=? AND project_id=?').get(taskId, projectId) as any;
  if (!task) return { ok: false, say: 'This task does not exist.' };
  if (toBotId === fromBotId) return { ok: false, say: 'You cannot hand a task to yourself.' };
  if (task.bot_id === toBotId) return { ok: false, say: 'That Bot already has this task.' };
  if (task.handoffs >= MAX_HANDOFFS) {
    audit(fromBotId, userId, 'handoff-refused', `task "${task.title}" reached ${MAX_HANDOFFS} hand-overs`);
    return { ok: false, say: `This task already changed hands ${MAX_HANDOFFS} times. Ask the user what to do instead of passing it on.`, escalate: true };
  }
  const pair = [fromBotId, toBotId].sort().join(':');
  const until = cooldown.get(pair) ?? 0;
  if (Date.now() < until) return { ok: false, say: `You just talked to that Bot. Wait ${Math.ceil((until - Date.now()) / 1000)} seconds before handing it another task.` };
  cooldown.set(pair, Date.now() + COOLDOWN_MS);
  db.prepare('UPDATE project_tasks SET bot_id=?, state=?, handoffs=handoffs+1, updated_at=? WHERE id=?').run(toBotId, 'working', now(), taskId);
  audit(fromBotId, userId, 'handoff', `task "${task.title}" to ${toBotId}`);
  hub.emit(userId, { type: 'tasks', botId: toBotId });
  return { ok: true, say: 'Handed over.' };
}

/** What the lead is told about the other Bots: who they are and what they are good at. */
export function rosterFor(userId: string, botId: string, full: boolean): string {
  const rows = db.prepare("SELECT id, name, label, description, is_primary FROM bots WHERE user_id=? AND id<>? AND COALESCE(hidden,0)=0 AND COALESCE(kind,'agent')<>'room' AND deleted_at IS NULL ORDER BY created_at").all(userId, botId) as any[];
  return rows.map((b) => {
    const skills = (db.prepare('SELECT name FROM skills WHERE bot_id=? ORDER BY created_at LIMIT 4').all(b.id) as any[]).map((s) => s.name);
    const head = `- ${b.name}${b.label ? ` (${b.label})` : ''}${b.is_primary ? ' [main point of contact]' : ''}`;
    if (!full) return head;
    const about = b.description ? `\n  about: ${String(b.description).slice(0, 160)}` : '';
    const can = skills.length ? `\n  can do: ${skills.join(', ')}` : '';
    return head + about + can;
  }).join('\n');
}

/** Is this Bot the lead of at least one open project? */
export function leadsProject(botId: string): boolean {
  return !!db.prepare('SELECT 1 FROM projects WHERE lead_bot_id=? AND closed_at IS NULL LIMIT 1').get(botId);
}

/** Every project task of the account, as rows of the unified Tasks list (the Tasks page). */
export function projectTasksForUser(userId: string): Task[] {
  const rows = db.prepare(
    `SELECT t.id, t.project_id, t.title, t.note, t.state, t.bot_id, t.updated_at, p.name AS project_name, p.lead_bot_id
       FROM project_tasks t JOIN projects p ON p.id=t.project_id
      WHERE p.user_id=? ORDER BY t.updated_at DESC LIMIT 200`,
  ).all(userId) as any[];
  return rows.map((r) => ({
    id: r.id, botId: r.bot_id ?? r.lead_bot_id, title: r.title, state: r.state, note: r.note ?? '', updatedAt: r.updated_at,
    projectId: r.project_id, projectName: r.project_name,
  }));
}

/** The project tasks a Bot has: those assigned to it, and the unassigned ones of the projects it leads. */
export function projectTasksForBot(userId: string, botId: string): Task[] {
  const rows = db.prepare(
    `SELECT t.id, t.project_id, t.title, t.note, t.state, t.bot_id, t.updated_at, p.name AS project_name, p.lead_bot_id
       FROM project_tasks t JOIN projects p ON p.id=t.project_id
      WHERE p.user_id=? AND (t.bot_id=? OR (t.bot_id IS NULL AND p.lead_bot_id=?))
      ORDER BY t.updated_at DESC LIMIT 200`,
  ).all(userId, botId, botId) as any[];
  return rows.map((r) => ({
    id: r.id, botId: r.bot_id ?? r.lead_bot_id, title: r.title, state: r.state, note: r.note ?? '', updatedAt: r.updated_at,
    projectId: r.project_id, projectName: r.project_name,
  }));
}
