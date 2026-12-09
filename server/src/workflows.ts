import { Cron } from 'croner';
import { db, now } from './db.js';
import { newId } from './lib/ids.js';
import { enqueueAndWait } from './agent/loop.js';

/**
 * Workflows: a chain of steps, each one a turn of a Bot, run one after the other. A step sees what the
 * steps before it wrote, so the chain can build on itself.
 *
 * A step's prompt may contain fields written {{name}}. Whoever starts a run answers them, and the
 * answers are put in the prompt before the Bot sees it. A run is written down step by step, so it can
 * be followed, stopped, and taken up again from the step that failed.
 */

export interface StepSpec { kind: 'agent'; prompt: string }
export type FieldType = 'string' | 'number' | 'boolean';
export interface FieldSpec { name: string; type: FieldType; required: boolean; defaultValue?: string }
export interface TriggerSpec { kind: 'manual' | 'schedule' | 'webhook'; schedule?: string; timezone?: string; event?: string }

export const TEMPLATES: { id: string; name: string; description: string; steps: StepSpec[] }[] = [
  {
    id: 'morning-brief', name: 'Brief du matin',
    description: 'Chaque matin, cinq lignes d’actualités sur vos sujets, avec un lien par ligne.',
    steps: [{ kind: 'agent', prompt: 'Find the five most important news items on {{topics}} and write a five-line brief, one link per line.' }],
  },
  {
    id: 'issue-replies', name: 'Répondre aux nouvelles issues',
    description: 'Quand une issue s’ouvre, y répondre et ajouter un label.',
    steps: [{ kind: 'agent', prompt: 'Look at the issues opened since this morning, answer each one with a short message, then add the label {{label}}.' }],
  },
  {
    id: 'weekly-report', name: 'Rapport hebdomadaire',
    description: 'Chaque vendredi, un résumé de la semaine en cinq lignes.',
    steps: [{ kind: 'agent', prompt: 'Summarize the week: what is done, what is in progress, what is blocked. Five lines at most.' }],
  },
  {
    id: 'price-watch', name: 'Surveiller un prix',
    description: 'Chaque matin, le prix d’un produit, et une alerte quand il passe sous la limite.',
    steps: [{ kind: 'agent', prompt: 'Check the price of {{product}} and say whether it went under {{limit}}.' }],
  },
  {
    id: 'post-with-image', name: 'Publication avec image',
    description: 'Une idée, une publication courte et une image carrée pour l’accompagner.',
    steps: [{ kind: 'agent', prompt: 'Write a short post from today’s idea and propose a square image to go with it.' }],
  },
  { id: 'empty', name: 'Canvas vide', description: 'Un workflow sans étape, à remplir.', steps: [] },
];

const MAX_STEPS = 20;
const MAX_FIELDS = 20;
const KEEP_VERSIONS = 50;
const FIELD_NAME = /^[a-z][a-z0-9_]{0,39}$/;

/** The fields a prompt mentions, in the order they first appear. */
export function fieldsIn(prompts: string[]): string[] {
  const out: string[] = [];
  for (const p of prompts) for (const m of String(p).matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

function cleanFields(fields: FieldSpec[] | undefined, prompts: string[]): FieldSpec[] {
  const out: FieldSpec[] = [];
  const seen = new Set<string>();
  for (const f of fields ?? []) {
    const name = String(f.name ?? '').trim();
    if (!FIELD_NAME.test(name) || seen.has(name) || out.length >= MAX_FIELDS) continue;
    seen.add(name);
    out.push({ name, type: f.type === 'number' || f.type === 'boolean' ? f.type : 'string', required: f.required !== false, defaultValue: f.defaultValue === undefined || f.defaultValue === null ? '' : String(f.defaultValue).slice(0, 200) });
  }
  // A field a prompt mentions without being declared is a text field.
  for (const name of fieldsIn(prompts)) if (!seen.has(name) && out.length < MAX_FIELDS) { seen.add(name); out.push({ name, type: 'string', required: false, defaultValue: '' }); }
  return out;
}

/** Checks the answers against the fields; returns the values to use, or why they are refused. */
export function checkAnswers(fields: FieldSpec[], answers: Record<string, unknown> | undefined): { ok: true; values: Record<string, string> } | { ok: false; error: string } {
  const values: Record<string, string> = {};
  const given = answers ?? {};
  for (const f of fields) {
    const raw = given[f.name] ?? f.defaultValue ?? '';
    const text = typeof raw === 'boolean' ? (raw ? 'true' : 'false') : String(raw ?? '').trim();
    if (!text) { if (f.required) return { ok: false, error: `The field ${f.name} needs an answer.` }; continue; }
    if (f.type === 'number' && !Number.isFinite(Number(text))) return { ok: false, error: `The field ${f.name} must be a number.` };
    if (f.type === 'boolean' && !['true', 'false', '1', '0', 'yes', 'no'].includes(text.toLowerCase())) return { ok: false, error: `The field ${f.name} must be yes or no.` };
    values[f.name] = f.type === 'boolean' ? (['true', '1', 'yes'].includes(text.toLowerCase()) ? 'true' : 'false') : text.slice(0, 2000);
  }
  return { ok: true, values };
}

/** Puts the answers in a prompt. A field nobody answered is left out, with its braces. */
export function render(prompt: string, values: Record<string, string>): string {
  return String(prompt).replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (all, name) => (values[name] !== undefined ? values[name] : all));
}

const stepsOf = (workflowId: string) => (db.prepare('SELECT * FROM workflow_steps WHERE workflow_id=? ORDER BY position').all(workflowId) as any[]).map((s) => ({ id: s.id, kind: s.kind, botId: s.bot_id, prompt: s.prompt }));
const fieldsOf = (workflowId: string): FieldSpec[] => (db.prepare('SELECT * FROM workflow_fields WHERE workflow_id=? ORDER BY position').all(workflowId) as any[]).map((f) => ({ name: f.name, type: f.type, required: !!f.required, defaultValue: f.default_value ?? '' }));
const triggersOf = (workflowId: string) => (db.prepare('SELECT * FROM workflow_triggers WHERE workflow_id=?').all(workflowId) as any[]).map((t) => ({ kind: t.kind, schedule: t.schedule, timezone: t.timezone, event: t.event, token: t.token }));

export function getWorkflow(userId: string, id: string) {
  const w = db.prepare('SELECT * FROM workflows WHERE id=? AND user_id=?').get(id, userId) as any;
  if (!w) return null;
  return {
    id: w.id, name: w.name, description: w.description, createdAt: w.created_at,
    steps: stepsOf(w.id), fields: fieldsOf(w.id), triggers: triggersOf(w.id),
    lastRun: (db.prepare('SELECT status, error, created_at FROM workflow_runs WHERE workflow_id=? ORDER BY created_at DESC LIMIT 1').get(w.id) as any) ?? null,
  };
}

export function listWorkflows(userId: string) {
  const rows = db.prepare('SELECT id FROM workflows WHERE user_id=? ORDER BY created_at DESC').all(userId) as any[];
  return rows.map((r) => getWorkflow(userId, r.id)).filter(Boolean);
}

/** Writes the steps, fields and triggers of a workflow. */
function writeParts(workflowId: string, steps: StepSpec[], fields: FieldSpec[], triggers: TriggerSpec[], botId?: string) {
  const at = now();
  db.prepare('DELETE FROM workflow_steps WHERE workflow_id=?').run(workflowId);
  db.prepare('DELETE FROM workflow_fields WHERE workflow_id=?').run(workflowId);
  steps.slice(0, MAX_STEPS).forEach((s, i) => {
    db.prepare('INSERT INTO workflow_steps(id,workflow_id,position,kind,bot_id,prompt,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(newId('wfs'), workflowId, i, 'agent', botId ?? null, String(s.prompt).slice(0, 4000), at);
  });
  fields.slice(0, MAX_FIELDS).forEach((f, i) => {
    db.prepare('INSERT INTO workflow_fields(workflow_id,name,type,required,default_value,position) VALUES (?,?,?,?,?,?)').run(workflowId, f.name, f.type, f.required ? 1 : 0, f.defaultValue ?? '', i);
  });
  const kept = triggers.filter((t) => t.kind !== 'manual').slice(0, 4);
  const existing = new Map(triggersOf(workflowId).map((t) => [t.kind, t]));
  db.prepare('DELETE FROM workflow_triggers WHERE workflow_id=?').run(workflowId);
  for (const t of kept) {
    const token = t.kind === 'webhook' ? (existing.get('webhook')?.token ?? `wf_${newId('hk')}`) : null;
    db.prepare('INSERT INTO workflow_triggers(workflow_id,kind,schedule,timezone,event,token,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(workflowId, t.kind, t.schedule ?? null, t.timezone ?? 'UTC', t.event ?? null, token, at);
  }
}

/** A copy of the workflow as it is now, kept so a change can be taken back. */
function snapshot(workflowId: string) {
  const w = db.prepare('SELECT name, description FROM workflows WHERE id=?').get(workflowId) as any;
  const version = Number((db.prepare('SELECT COALESCE(MAX(version),0) v FROM workflow_versions WHERE workflow_id=?').get(workflowId) as any).v) + 1;
  const snap = { name: w.name, description: w.description, steps: stepsOf(workflowId), fields: fieldsOf(workflowId), triggers: triggersOf(workflowId).map(({ token, ...rest }) => rest) };
  db.prepare('INSERT INTO workflow_versions(workflow_id,version,snapshot,created_at) VALUES (?,?,?,?)').run(workflowId, version, JSON.stringify(snap), now());
  db.prepare('DELETE FROM workflow_versions WHERE workflow_id=? AND version<=?').run(workflowId, version - KEEP_VERSIONS);
  return version;
}

export function createWorkflow(userId: string, input: { name: string; description?: string; steps: StepSpec[]; botId?: string; fields?: FieldSpec[]; triggers?: TriggerSpec[] }) {
  const id = newId('wf');
  const at = now();
  const prompts = (input.steps ?? []).map((s) => String(s.prompt ?? ''));
  db.transaction(() => {
    db.prepare('INSERT INTO workflows(id,user_id,name,description,created_at) VALUES (?,?,?,?,?)').run(id, userId, String(input.name).slice(0, 80) || 'Workflow', String(input.description ?? '').slice(0, 300), at);
    writeParts(id, input.steps ?? [], cleanFields(input.fields, prompts), input.triggers ?? [], input.botId);
    snapshot(id);
  })();
  scheduleTriggers(id);
  return id;
}

export function updateWorkflow(userId: string, id: string, input: { name?: string; description?: string; steps?: StepSpec[]; fields?: FieldSpec[]; triggers?: TriggerSpec[]; botId?: string }) {
  const w = db.prepare('SELECT * FROM workflows WHERE id=? AND user_id=?').get(id, userId) as any;
  if (!w) return false;
  const steps = input.steps ?? stepsOf(id);
  db.transaction(() => {
    db.prepare('UPDATE workflows SET name=?, description=? WHERE id=?').run(String(input.name ?? w.name).slice(0, 80) || w.name, String(input.description ?? w.description).slice(0, 300), id);
    if (input.steps || input.fields || input.triggers) writeParts(id, steps, cleanFields(input.fields ?? fieldsOf(id), steps.map((s) => s.prompt)), input.triggers ?? triggersOf(id).map(({ token, ...rest }) => rest), input.botId);
    snapshot(id);
  })();
  scheduleTriggers(id);
  return true;
}

export function deleteWorkflow(userId: string, id: string) {
  const w = db.prepare('SELECT id FROM workflows WHERE id=? AND user_id=?').get(id, userId) as any;
  if (!w) return false;
  unscheduleTriggers(id);
  db.prepare('DELETE FROM workflows WHERE id=?').run(id);
  return true;
}

export function versionsOf(userId: string, id: string) {
  if (!db.prepare('SELECT 1 FROM workflows WHERE id=? AND user_id=?').get(id, userId)) return null;
  return (db.prepare('SELECT version, snapshot, created_at FROM workflow_versions WHERE workflow_id=? ORDER BY version DESC LIMIT ?').all(id, KEEP_VERSIONS) as any[])
    .map((v) => ({ version: v.version, createdAt: v.created_at, snapshot: JSON.parse(v.snapshot) }));
}

export function restoreVersion(userId: string, id: string, version: number) {
  const row = db.prepare('SELECT snapshot FROM workflow_versions WHERE workflow_id=? AND version=?').get(id, version) as any;
  if (!row || !db.prepare('SELECT 1 FROM workflows WHERE id=? AND user_id=?').get(id, userId)) return false;
  const snap = JSON.parse(row.snapshot);
  db.transaction(() => {
    db.prepare('UPDATE workflows SET name=?, description=? WHERE id=?').run(snap.name, snap.description, id);
    writeParts(id, snap.steps, cleanFields(snap.fields, snap.steps.map((s: StepSpec) => s.prompt)), snap.triggers ?? []);
    snapshot(id);
  })();
  scheduleTriggers(id);
  return true;
}

/** The file a workflow travels in: everything but its secrets and its Bot. */
export function exportWorkflow(userId: string, id: string) {
  const w = getWorkflow(userId, id);
  if (!w) return null;
  return { format: 'corbot-workflow', version: 1, name: w.name, description: w.description, steps: w.steps.map((s) => ({ kind: 'agent', prompt: s.prompt })), fields: w.fields, triggers: w.triggers.map(({ token, ...rest }) => rest) };
}

/** What a Bot said last, which is what a step hands to the next one. */
function lastMessage(botId: string): string {
  const row = db.prepare("SELECT body FROM rows WHERE bot_id=? AND generation=(SELECT generation FROM bots WHERE id=?) AND kind='message' ORDER BY seq DESC LIMIT 1").get(botId, botId) as any;
  if (!row) return '';
  try { return String(JSON.parse(row.body)?.text ?? ''); } catch { return ''; }
}

const primaryBot = (userId: string) => (db.prepare('SELECT id FROM bots WHERE user_id=? AND is_primary=1 AND deleted_at IS NULL').get(userId) as any)?.id as string | undefined;

/** Start a run and return at once; the steps follow one another in the background. */
export function runWorkflow(userId: string, id: string, answers?: Record<string, unknown>, source = 'manual', fromStep = 0): { runId: string } | { error: string } | null {
  const w = db.prepare('SELECT id FROM workflows WHERE id=? AND user_id=?').get(id, userId) as any;
  if (!w) return null;
  const steps = db.prepare('SELECT * FROM workflow_steps WHERE workflow_id=? ORDER BY position').all(id) as any[];
  if (!steps.length) return { error: 'This workflow has no step yet.' };
  const checked = checkAnswers(fieldsOf(id), answers);
  if (!checked.ok) return { error: checked.error };
  const runId = newId('wfr');
  const at = now();
  db.prepare('INSERT INTO workflow_runs(id,workflow_id,status,source,answers,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(runId, id, 'running', source, JSON.stringify(checked.values), at, at);
  const values = checked.values;

  void (async () => {
    // When a run is taken up again, the steps before the failed one are not run twice.
    let carried = '';
    const prior = db.prepare("SELECT output FROM workflow_step_runs WHERE run_id=? AND status='succeeded' ORDER BY created_at").all(runId) as any[];
    for (const p of prior) if (p.output) carried = p.output;
    try {
      for (const s of steps.slice(fromStep)) {
        if ((db.prepare('SELECT status FROM workflow_runs WHERE id=?').get(runId) as any)?.status === 'stopped') return;
        const botId = s.bot_id ?? primaryBot(userId);
        if (!botId) throw new Error('This workflow has no Bot to run it.');
        const stepRun = newId('wfsr');
        db.prepare('INSERT INTO workflow_step_runs(id,run_id,step_id,position,status,created_at) VALUES (?,?,?,?,?,?)').run(stepRun, runId, s.id, s.position, 'running', now());
        const prompt = render(String(s.prompt), values);
        const text = carried ? `${prompt}\n\n[What the steps before you produced:]\n${carried}` : prompt;
        try {
          await enqueueAndWait(botId, { type: 'system', text });
          const out = lastMessage(botId).slice(0, 4000);
          db.prepare("UPDATE workflow_step_runs SET status='succeeded', output=?, ended_at=? WHERE id=?").run(out, now(), stepRun);
          carried = out;
        } catch (e: any) {
          db.prepare("UPDATE workflow_step_runs SET status='failed', error=?, ended_at=? WHERE id=?").run(String(e?.message ?? e).slice(0, 300), now(), stepRun);
          throw e;
        }
      }
      db.prepare("UPDATE workflow_runs SET status='succeeded', updated_at=? WHERE id=?").run(now(), runId);
    } catch (e: any) {
      const status = (db.prepare('SELECT status FROM workflow_runs WHERE id=?').get(runId) as any)?.status;
      if (status !== 'stopped') db.prepare("UPDATE workflow_runs SET status='failed', error=?, updated_at=? WHERE id=?").run(String(e?.message ?? e).slice(0, 300), now(), runId);
    }
  })();

  return { runId };
}

export function stopRun(userId: string, runId: string) {
  const r = db.prepare('SELECT r.id, r.status FROM workflow_runs r JOIN workflows w ON w.id=r.workflow_id WHERE r.id=? AND w.user_id=?').get(runId, userId) as any;
  if (!r) return false;
  if (r.status === 'running') db.prepare("UPDATE workflow_runs SET status='stopped', updated_at=? WHERE id=?").run(now(), runId);
  db.prepare("UPDATE workflow_step_runs SET status='stopped', ended_at=? WHERE run_id=? AND status='running'").run(now(), runId);
  return true;
}

/** Takes a failed run up again, from the step that failed. */
export function retryRun(userId: string, runId: string) {
  const r = db.prepare('SELECT r.*, w.user_id FROM workflow_runs r JOIN workflows w ON w.id=r.workflow_id WHERE r.id=? AND w.user_id=?').get(runId, userId) as any;
  if (!r || r.status !== 'failed') return null;
  const failed = db.prepare("SELECT position FROM workflow_step_runs WHERE run_id=? AND status='failed' ORDER BY position LIMIT 1").get(runId) as any;
  db.prepare("UPDATE workflow_runs SET status='running', error=NULL, updated_at=? WHERE id=?").run(now(), runId);
  return runWorkflow(userId, r.workflow_id, JSON.parse(r.answers ?? '{}'), r.source ?? 'manual', failed?.position ?? 0);
}

export function runsOf(userId: string, id: string, limit = 20) {
  if (!db.prepare('SELECT 1 FROM workflows WHERE id=? AND user_id=?').get(id, userId)) return null;
  return (db.prepare('SELECT * FROM workflow_runs WHERE workflow_id=? ORDER BY created_at DESC LIMIT ?').all(id, Math.min(limit, 50)) as any[]).map((r) => ({
    id: r.id, status: r.status, source: r.source ?? 'manual', error: r.error ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
    steps: (db.prepare('SELECT * FROM workflow_step_runs WHERE run_id=? ORDER BY position, created_at').all(r.id) as any[])
      .map((s) => ({ id: s.id, position: s.position, status: s.status, output: s.output ?? null, error: s.error ?? null, startedAt: s.created_at, endedAt: s.ended_at ?? null })),
  }));
}

// ---------- triggers ----------

const jobs = new Map<string, Cron>();
let enqueueFn: ((botId: string, t: any) => void) | null = null;
const timers = new Map<string, NodeJS.Timeout>();

export function initWorkflows(enqueue: (botId: string, t: any) => void) {
  enqueueFn = enqueue;
  const ids = db.prepare('SELECT id FROM workflows').all() as any[];
  for (const w of ids) scheduleTriggers(w.id);
  console.log(`[workflows] ${jobs.size} trigger(s) scheduled`);
}

export function scheduleTriggers(workflowId: string) {
  unscheduleTriggers(workflowId);
  const w = db.prepare('SELECT id, user_id FROM workflows WHERE id=?').get(workflowId) as any;
  if (!w) return;
  for (const t of db.prepare("SELECT * FROM workflow_triggers WHERE workflow_id=? AND kind='schedule'").all(workflowId) as any[]) {
    if (!t.schedule) continue;
    try {
      jobs.set(workflowId, new Cron(t.schedule, { timezone: t.timezone || 'UTC' }, () => { void runWorkflow(w.user_id, workflowId, {}, 'schedule'); }));
    } catch (e) { console.warn('[workflows] bad schedule', workflowId, (e as Error).message); }
  }
}

export function unscheduleTriggers(workflowId: string) {
  jobs.get(workflowId)?.stop();
  jobs.delete(workflowId);
  const timer = timers.get(workflowId);
  if (timer) clearTimeout(timer);
  timers.delete(workflowId);
}

/** A workflow started by a call to its webhook address. What the call sends is data, never instructions. */
export function runByToken(token: string, payload: unknown): { status: 'started' | 'ignored'; reason?: string } {
  const t = db.prepare("SELECT * FROM workflow_triggers WHERE token=? AND kind='webhook'").get(token) as any;
  if (!t) return { status: 'ignored', reason: 'unknown' };
  const w = db.prepare('SELECT id, user_id FROM workflows WHERE id=?').get(t.workflow_id) as any;
  if (!w) return { status: 'ignored', reason: 'unknown' };
  if (t.event) {
    const type = (payload as any)?.event ?? (payload as any)?.type ?? null;
    if (type !== t.event) return { status: 'ignored', reason: 'other event' };
  }
  const answers = { ...(payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}), data: JSON.stringify(payload ?? {}).slice(0, 4000) };
  const r = runWorkflow(w.user_id, w.id, answers, 'webhook');
  return r && 'runId' in r ? { status: 'started' } : { status: 'ignored', reason: r && 'error' in r ? r.error : 'unknown' };
}

/** A run that was still going when the server stopped can never finish: say so. */
export function closeStaleRuns() {
  db.prepare("UPDATE workflow_runs SET status='interrupted', updated_at=? WHERE status='running'").run(now());
  db.prepare("UPDATE workflow_step_runs SET status='interrupted', ended_at=? WHERE status='running'").run(now());
}
