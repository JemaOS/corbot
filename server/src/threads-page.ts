import { db } from './db.js';
import './db-config.js';
import { allLive, listBots } from './store.js';
import { roomMembers } from './agent/rooms.js';

/**
 * What the Threads page shows: every conversation with its last words and what it owes, the items
 * waiting for the person, and what is running right now.
 */

export function threadsPage(userId: string) {
  const bots = listBots(userId);
  const live = new Map(allLive(userId).map((l) => [l.botId, l]));
  const names = new Map(bots.map((b) => [b.id, b.name]));

  const threads = bots.map((b) => {
    const l = live.get(b.id);
    const members = b.kind === 'room' ? roomMembers(b.id).map((m: any) => ({ id: m.id, name: names.get(m.id) ?? m.name ?? '' })).slice(0, 4) : [];
    return {
      botId: b.id, name: b.name, label: b.label ?? '', mode: b.mode, kind: b.kind ?? 'agent',
      avatarShape: b.avatarShape, avatarColor: b.avatarColor,
      unread: b.unread ?? 0, lastActivityAt: b.lastActivityAt ?? 0, preview: b.lastPreview ?? '', task: l?.task ?? null,
      running: !!l?.isRunning, steps: l?.steps ?? 0, activity: l?.activity?.detail ?? null,
      activityKind: l?.activity?.kind ?? null, caption: l?.caption ?? null,
      awaiting: l?.awaiting ? { reason: l.awaiting.reason, since: l.awaiting.since } : null,
      members,
    };
  }).sort((a, b) => b.lastActivityAt - a.lastActivityAt);

  // What waits for the person: a task that needs an answer, and a card that is still pending.
  const toHandle: { id: string; botId: string; botName: string; kind: 'task' | 'card'; title: string; note: string; since: number }[] = [];
  for (const t of db.prepare("SELECT t.* FROM tasks t JOIN bots b ON b.id=t.bot_id WHERE t.state='needs_input' AND b.deleted_at IS NULL ORDER BY t.updated_at DESC LIMIT 50").all() as any[]) {
    const b = bots.find((x) => x.id === t.bot_id);
    if (b) toHandle.push({ id: `task:${t.id}`, botId: t.bot_id, botName: b.name, kind: 'task', title: t.title, note: t.note ?? '', since: t.updated_at });
  }
  for (const b of bots) {
    const l = live.get(b.id);
    if (!l?.awaiting) continue;
    const row = db.prepare("SELECT seq, body, created_at FROM rows WHERE bot_id=? AND generation=? AND kind='card' ORDER BY seq DESC LIMIT 6").all(b.id, b.generation) as any[];
    for (const r of row) {
      let body: any;
      try { body = JSON.parse(r.body); } catch { continue; }
      if (body.status && body.status !== 'pending') continue;
      toHandle.push({ id: `card:${b.id}:${r.seq}`, botId: b.id, botName: b.name, kind: 'card', title: String(body.title ?? 'A question'), note: String(body.detail ?? ''), since: r.created_at });
      break;
    }
  }
  toHandle.sort((a, b) => b.since - a.since);

  // What is running: the task it is on, when there is one, and what the Bot is doing right now.
  const inProgress = threads.filter((t) => t.running).map((t) => {
    const task = db.prepare("SELECT t.title, t.note FROM tasks t JOIN bots b ON b.id=t.bot_id WHERE t.bot_id=? AND t.state='working' AND b.deleted_at IS NULL ORDER BY t.updated_at DESC LIMIT 1").get(t.botId) as any;
    return { botId: t.botId, botName: t.name, title: task?.title || t.task || '', note: task?.note ?? '', detail: t.activity ?? '', activityKind: t.activityKind, caption: t.caption, steps: t.steps, since: live.get(t.botId)?.startedAt ?? 0 };
  });

  // What was finished lately, so the page says what became of the work.
  const done: { id: string; botId: string; botName: string; title: string; note: string; since: number }[] = [];
  for (const t of db.prepare("SELECT t.* FROM tasks t JOIN bots b ON b.id=t.bot_id WHERE t.state='done' AND b.deleted_at IS NULL ORDER BY t.updated_at DESC LIMIT 6").all() as any[]) {
    const b = bots.find((x) => x.id === t.bot_id);
    if (b) done.push({ id: `task:${t.id}`, botId: t.bot_id, botName: b.name, title: t.title, note: t.note ?? '', since: t.updated_at });
  }

  return { threads, toHandle, inProgress, done };
}
