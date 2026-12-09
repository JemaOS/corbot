import crypto from 'node:crypto';
import { Hono, type Context } from 'hono';
import { db, now } from './db.js';
import './db-config.js';
import { hub } from './lib/hub.js';
import type { AuthVars } from './lib/auth.js';
import { listRoutines, toRoutine } from './store.js';
import { MIN_GAP_MIN, runHistory, runRoutine, scheduleProblem, scheduleRoutine, unscheduleRoutine } from './routines.js';
import { deleteEventTrigger } from './triggers.js';
import { runByToken } from './workflows.js';
import { receiveSigned } from './app-access.js';

/** How many calls one webhook accepts in a minute. */
const HOOK_RATE = 30;
const hits = new Map<string, { at: number; n: number }>();

function limited(token: string): boolean {
  const t = Date.now();
  const cur = hits.get(token);
  if (!cur || t - cur.at > 60_000) { hits.set(token, { at: t, n: 1 }); return false; }
  cur.n += 1;
  return cur.n > HOOK_RATE;
}

/** Routine routes: editing a routine, its history, and the webhooks that can start it. */
export function registerRoutines(api: Hono<AuthVars>) {
  const own = (userId: string, id: string) => db.prepare('SELECT r.* FROM routines r JOIN bots b ON b.id=r.bot_id WHERE r.id=? AND b.user_id=?').get(id, userId) as any;

  api.get('/routines/:id', (c) => {
    const r = own(c.get('user').id, c.req.param('id'));
    return r ? c.json({ routine: toRoutine(r) }) : c.json({ error: 'not found' }, 404);
  });

  api.get('/routines/:id/runs', (c) => {
    const r = own(c.get('user').id, c.req.param('id'));
    return r ? c.json({ runs: runHistory(r.id, Number(c.req.query('limit') ?? 10)) }) : c.json({ error: 'not found' }, 404);
  });

  /** Everything about a routine except its prompt can be changed here. */
  api.patch('/routines/:id/edit', async (c) => {
    const r = own(c.get('user').id, c.req.param('id'));
    if (!r) return c.json({ error: 'not found' }, 404);
    const p: { name?: string; prompt?: string; schedule?: string; timezone?: string; onceAt?: number | null; busyPolicy?: string; missedPolicy?: string; maxDailyTokens?: number | null; enabled?: boolean } =
      await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const next = {
      name: p.name !== undefined ? String(p.name).trim().slice(0, 80) || r.name : r.name,
      prompt: p.prompt !== undefined ? String(p.prompt).slice(0, 8000) || r.prompt : r.prompt,
      schedule: p.schedule !== undefined ? String(p.schedule).trim() : r.schedule,
      timezone: p.timezone !== undefined ? String(p.timezone).trim() || 'UTC' : r.timezone,
      onceAt: p.onceAt !== undefined ? (p.onceAt ? Number(p.onceAt) : null) : r.once_at,
      busy: p.busyPolicy !== undefined ? (p.busyPolicy === 'skip' ? 'skip' : 'wait') : r.busy_policy,
      missed: p.missedPolicy !== undefined ? (p.missedPolicy === 'run_once' ? 'run_once' : 'skip') : r.missed_policy,
      limit: p.maxDailyTokens !== undefined ? (p.maxDailyTokens ? Number(p.maxDailyTokens) : null) : r.max_daily_tokens,
      enabled: p.enabled !== undefined ? (p.enabled ? 1 : 0) : r.enabled,
    };
    if (next.onceAt) {
      if (!(next.onceAt > Date.now())) return c.json({ error: 'A routine that runs once needs a moment in the future.' }, 400);
    } else {
      const problem = scheduleProblem(next.schedule);
      if (problem) return c.json({ error: problem }, 400);
    }
    db.prepare('UPDATE routines SET name=?, prompt=?, schedule=?, timezone=?, once_at=?, busy_policy=?, missed_policy=?, max_daily_tokens=?, enabled=? WHERE id=?')
      .run(next.name, next.prompt, next.schedule, next.timezone, next.onceAt, next.busy, next.missed, next.limit, next.enabled, r.id);
    const updated = toRoutine(db.prepare('SELECT * FROM routines WHERE id=?').get(r.id));
    next.enabled ? scheduleRoutine({ ...updated, onceAt: updated.onceAt }) : unscheduleRoutine(r.id);
    hub.emit(c.get('user').id, { type: 'routines', botId: r.bot_id });
    return c.json({ routine: updated });
  });

  api.post('/routines/:id/webhook', async (c) => {
    const r = own(c.get('user').id, c.req.param('id'));
    if (!r) return c.json({ error: 'not found' }, 404);
    const { event }: { event?: string } = await c.req.json<{ event?: string }>().catch(() => ({}));
    const token = crypto.randomBytes(24).toString('base64url');
    db.prepare('UPDATE routines SET webhook_token=?, webhook_event=? WHERE id=?').run(token, event ? String(event).trim().slice(0, 80) : null, r.id);
    hub.emit(c.get('user').id, { type: 'routines', botId: r.bot_id });
    return c.json({ url: `/hooks/${token}`, event: event ?? null });
  });

  api.delete('/routines/:id/webhook', (c) => {
    const r = own(c.get('user').id, c.req.param('id'));
    if (!r) return c.json({ error: 'not found' }, 404);
    db.prepare('UPDATE routines SET webhook_token=NULL, webhook_event=NULL WHERE id=?').run(r.id);
    hub.emit(c.get('user').id, { type: 'routines', botId: r.bot_id });
    return c.json({ ok: true });
  });
}

/** The public end a webhook calls. No account is needed: the token in the URL is the proof. */
export function registerHooks(app: Hono) {
  // A signed call: the signature over the moment and the exact bytes is the proof.
  app.post('/hooks/signed/:id', async (c) => {
    const raw = await c.req.text();
    const r = receiveSigned(c.req.param('id') ?? '', c.req.header('x-corbot-timestamp') ?? null, c.req.header('x-corbot-signature') ?? null, raw);
    return c.json(r.body, r.status as any);
  });

  app.post('/hooks/:token', async (c) => {
    try { return await hook(c); } catch (e: any) {
      console.error('[hooks] call failed', e?.stack ?? e);
      return c.json({ error: 'The call could not be handled.' }, 500);
    }
  });
}

async function hook(c: Context) {
  {
    const token = c.req.param('token') ?? '';
    // A workflow's address starts with wf_: it goes to the workflow, not to a routine.
    if (token.startsWith('wf_')) {
      if (limited(token)) return c.json({ status: 'ignored', reason: 'too many calls' }, 429);
      const payload = await c.req.json<unknown>().catch(() => null);
      return c.json(runByToken(token, payload ?? {}));
    }
    const r = db.prepare('SELECT * FROM routines WHERE webhook_token=?').get(token) as any;
    if (!r) return c.json({ error: 'not found' }, 404);
    if (limited(token)) return c.json({ status: 'ignored', reason: 'too many calls' }, 429);
    const payload = await c.req.json<unknown>().catch(() => null);
    // The routine may only want one kind of event.
    if (r.webhook_event) {
      const type = (payload as any)?.event ?? (payload as any)?.type ?? null;
      if (type !== r.webhook_event) {
        db.prepare('INSERT INTO routine_runs(id,routine_id,bot_id,scheduled_for,started_at,status,reason,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
          .run(crypto.randomUUID(), r.id, r.bot_id, now(), now(), 'skipped', 'other event', 'webhook', now(), now());
        return c.json({ status: 'ignored', reason: 'other event' });
      }
    }
    const res = runRoutine(r.id, 'webhook', payload ?? {});
    return c.json(res.started ? { status: 'started' } : { status: 'ignored', reason: res.reason });
  }
}
