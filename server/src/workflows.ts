import { db, now } from './db.js';
import { newId } from './lib/ids.js';
import { enqueueAndWait } from './agent/loop.js';

/**
 * Workflows: a chain of steps, each one a turn of a Bot, run one after the other. A step sees what the
 * steps before it wrote, so the chain can build on itself. Runs are written down, so a run that was
 * still going when the server stopped is shown as interrupted rather than lost.
 */

export interface StepSpec { kind: 'agent'; prompt: string }

export const TEMPLATES: { id: string; name: string; description: string; steps: StepSpec[] }[] = [
  {
    id: 'morning-brief', name: 'Brief du matin',
    description: 'Chaque matin, cinq lignes d’actualités sur vos sujets, avec un lien par ligne.',
    steps: [{ kind: 'agent', prompt: 'Find the five most important news items on the topics we follow and write a five-line brief, one link per line.' }],
  },
  {
    id: 'issue-replies', name: 'Répondre aux nouvelles issues',
    description: 'Quand une issue s’ouvre, y répondre et ajouter un label.',
    steps: [{ kind: 'agent', prompt: 'Look at the issues opened since this morning, answer each one with a short message, then add a label.' }],
  },
  {
    id: 'weekly-report', name: 'Rapport hebdomadaire',
    description: 'Chaque vendredi, un résumé de la semaine en cinq lignes.',
    steps: [{ kind: 'agent', prompt: 'Summarize the week: what is done, what is in progress, what is blocked. Five lines at most.' }],
  },
  {
    id: 'price-watch', name: 'Surveiller un prix',
    description: 'Chaque matin, le prix d’un produit, et une alerte quand il passe sous la limite.',
    steps: [{ kind: 'agent', prompt: 'Check the price of the product we watch and say whether it went under the limit we set.' }],
  },
  {
    id: 'post-with-image', name: 'Publication avec image',
    description: 'Une idée, une publication courte et une image carrée pour l’accompagner.',
    steps: [{ kind: 'agent', prompt: 'Write a short post from today’s idea and propose a square image to go with it.' }],
  },
  { id: 'empty', name: 'Canvas vide', description: 'Un workflow sans étape, à remplir.', steps: [] },
];

export function listWorkflows(userId: string) {
  const rows = db.prepare('SELECT * FROM workflows WHERE user_id=? ORDER BY created_at DESC').all(userId) as any[];
  return rows.map((w) => ({
    id: w.id,
    name: w.name,
    description: w.description,
    createdAt: w.created_at,
    steps: (db.prepare('SELECT * FROM workflow_steps WHERE workflow_id=? ORDER BY position').all(w.id) as any[])
      .map((s) => ({ id: s.id, kind: s.kind, botId: s.bot_id, prompt: s.prompt })),
    lastRun: (db.prepare('SELECT status, error, created_at FROM workflow_runs WHERE workflow_id=? ORDER BY created_at DESC LIMIT 1').get(w.id) as any) ?? null,
  }));
}

export function createWorkflow(userId: string, input: { name: string; description?: string; steps: StepSpec[]; botId?: string }) {
  const id = newId('wf');
  const at = now();
  db.transaction(() => {
    db.prepare('INSERT INTO workflows(id,user_id,name,description,created_at) VALUES (?,?,?,?,?)').run(id, userId, input.name.slice(0, 80), (input.description ?? '').slice(0, 300), at);
    input.steps.slice(0, 20).forEach((s, i) => {
      db.prepare('INSERT INTO workflow_steps(id,workflow_id,position,kind,bot_id,prompt,created_at) VALUES (?,?,?,?,?,?,?)')
        .run(newId('wfs'), id, i, s.kind, input.botId ?? null, String(s.prompt).slice(0, 4000), at);
    });
  })();
  return id;
}

export function deleteWorkflow(userId: string, id: string) {
  const w = db.prepare('SELECT id FROM workflows WHERE id=? AND user_id=?').get(id, userId) as any;
  if (!w) return false;
  db.prepare('DELETE FROM workflows WHERE id=?').run(id);
  return true;
}

/** What the Bot said last, which is what a step hands to the next one. */
function lastMessage(botId: string): string {
  const row = db.prepare("SELECT body FROM rows WHERE bot_id=? AND generation=(SELECT generation FROM bots WHERE id=?) AND kind='message' ORDER BY seq DESC LIMIT 1").get(botId, botId) as any;
  if (!row) return '';
  try { return String(JSON.parse(row.body)?.text ?? ''); } catch { return ''; }
}

/** Start a run and return at once; the steps follow one another in the background. */
export function runWorkflow(userId: string, id: string): { runId: string } | null {
  const w = db.prepare('SELECT id FROM workflows WHERE id=? AND user_id=?').get(id, userId) as any;
  if (!w) return null;
  const steps = db.prepare('SELECT * FROM workflow_steps WHERE workflow_id=? ORDER BY position').all(id) as any[];
  const runId = newId('wfr');
  const at = now();
  db.prepare('INSERT INTO workflow_runs(id,workflow_id,status,created_at,updated_at) VALUES (?,?,?,?,?)').run(runId, id, 'running', at, at);

  void (async () => {
    let carried = '';
    try {
      for (const s of steps) {
        const botId = s.bot_id ?? (db.prepare('SELECT id FROM bots WHERE user_id=? AND is_primary=1').get(userId) as any)?.id;
        if (!botId) throw new Error('This workflow has no Bot to run it.');
        const stepRun = newId('wfsr');
        db.prepare('INSERT INTO workflow_step_runs(id,run_id,step_id,status,created_at) VALUES (?,?,?,?,?)').run(stepRun, runId, s.id, 'running', now());
        const text = carried ? `${s.prompt}\n\n[What the steps before you produced:]\n${carried}` : String(s.prompt);
        await enqueueAndWait(botId, { type: 'system', text });
        const out = lastMessage(botId).slice(0, 4000);
        db.prepare('UPDATE workflow_step_runs SET status=?, output=? WHERE id=?').run('succeeded', out, stepRun);
        carried = out;
      }
      db.prepare("UPDATE workflow_runs SET status='succeeded', updated_at=? WHERE id=?").run(now(), runId);
    } catch (e: any) {
      db.prepare("UPDATE workflow_runs SET status='failed', error=?, updated_at=? WHERE id=?").run(String(e?.message ?? e).slice(0, 300), now(), runId);
    }
  })();

  return { runId };
}

/** A run that was still going when the server stopped can never finish: say so. */
export function closeStaleRuns() {
  db.prepare("UPDATE workflow_runs SET status='interrupted', updated_at=? WHERE status='running'").run(now());
}
