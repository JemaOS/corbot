import { useEffect, useMemo, useState } from 'react';
import { api, type Workflow, type WorkflowField, type WorkflowRun, type WorkflowVersion } from '../../lib/api';
import { useT } from '../../i18n';
import { toast } from '../../lib/toast';

const TYPES: WorkflowField['type'][] = ['string', 'number', 'boolean'];
const when = (ts: number) => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));

/** Everything about one workflow: its steps, the fields a run answers, how it starts, what happened. */
export function WorkflowPanel({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const t = useT();
  const [wf, setWf] = useState<Workflow | null>(null);
  const [runs, setRuns] = useState<WorkflowRun[] | null>(null);
  const [versions, setVersions] = useState<WorkflowVersion[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'steps' | 'fields' | 'triggers' | 'runs' | 'versions'>('steps');

  const load = () => api.workflow(id).then((r) => { setWf(r.workflow); setAnswers(Object.fromEntries(r.workflow.fields.map((f) => [f.name, f.defaultValue ?? '']))); }).catch((e) => setError((e as Error).message));
  useEffect(() => { load(); }, [id]);
  useEffect(() => { api.workflowRuns(id).then((r) => setRuns(r.runs)).catch(() => setRuns([])); }, [id]);
  useEffect(() => { api.workflowVersions(id).then((r) => setVersions(r.versions)).catch(() => setVersions([])); }, [id]);

  const prompts = useMemo(() => (wf?.steps ?? []).map((s) => s.prompt), [wf]);
  const used = useMemo(() => { const out: string[] = []; for (const p of prompts) for (const m of p.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)) if (!out.includes(m[1])) out.push(m[1]); return out; }, [prompts]);

  if (!wf) return <aside className="rt-panel"><div className="rt-panel__body"><div className="cfg-empty">{error ?? t('Loading…')}</div></div></aside>;

  const save = async (patch: Record<string, unknown>) => {
    setBusy(true); setError(null);
    try { const r = await api.updateWorkflow(id, patch); setWf(r.workflow); onChanged(); toast(t('Saved')); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const run = async () => {
    setBusy(true); setError(null);
    try { await api.runWorkflow(id, answers); toast(t('Running now')); setTimeout(() => api.workflowRuns(id).then((r) => setRuns(r.runs)).catch(() => {}), 1500); onChanged(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const setStep = (i: number, prompt: string) => setWf({ ...wf, steps: wf.steps.map((s, j) => (j === i ? { ...s, prompt } : s)) });
  const move = (i: number, d: number) => { const next = [...wf.steps]; const j = i + d; if (j < 0 || j >= next.length) return; [next[i], next[j]] = [next[j], next[i]]; setWf({ ...wf, steps: next }); };
  const setField = (i: number, patch: Partial<WorkflowField>) => setWf({ ...wf, fields: wf.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  const schedule = wf.triggers.find((x) => x.kind === 'schedule');
  const hook = wf.triggers.find((x) => x.kind === 'webhook');

  return (
    <aside className="rt-panel" aria-label={wf.name}>
      <header className="rt-panel__head">
        <input className="text-input rt-panel__name" value={wf.name} onChange={(e) => setWf({ ...wf, name: e.target.value })} onBlur={() => save({ name: wf.name })} aria-label={t('Name')} />
        <button type="button" className="cfg-icon-btn" onClick={onClose} aria-label={t('Close')}>×</button>
      </header>
      <div className="rt-panel__body">
        {error && <div className="card__error">{error}</div>}
        <div className="segmented" role="tablist">
          {([['steps', t('Steps')], ['fields', t('Fields')], ['triggers', t('Triggers')], ['runs', t('Runs')], ['versions', t('Versions')]] as const).map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'is-active' : ''} onClick={() => setTab(k)}>{label}</button>
          ))}
        </div>

        {tab === 'steps' && (
          <section className="cfg-section">
            {wf.steps.map((s, i) => (
              <div key={s.id ?? i} className="wf-step">
                <div className="wf-step__head">
                  <span className="cfg-section__label">{t('Step {n}', { n: i + 1 })}</span>
                  <button type="button" className="cfg-icon-btn" onClick={() => move(i, -1)} disabled={i === 0} aria-label={t('Move up')}>↑</button>
                  <button type="button" className="cfg-icon-btn" onClick={() => move(i, 1)} disabled={i === wf.steps.length - 1} aria-label={t('Move down')}>↓</button>
                  <button type="button" className="cfg-icon-btn" onClick={() => setWf({ ...wf, steps: wf.steps.filter((_, j) => j !== i) })} aria-label={t('Remove')}>×</button>
                </div>
                <textarea className="text-input cfg-textarea" rows={4} value={s.prompt} onChange={(e) => setStep(i, e.target.value)} aria-label={t('Step {n}', { n: i + 1 })} />
                {used.length > 0 && (
                  <div className="wf-step__fields">
                    <span className="cfg-row__sub">{t('Insert a field')}</span>
                    {used.map((name) => (
                      <button key={name} type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setStep(i, `${s.prompt}{{${name}}}`)}>{`{{${name}}}`}</button>
                    ))}
                  </div>
                )}
              </div>
            ))}
            <div className="rt-panel__actions">
              <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setWf({ ...wf, steps: [...wf.steps, { kind: 'agent', prompt: '' } as any] })}>{t('Add a step')}</button>
              <button type="button" className="cfg-btn" disabled={busy} onClick={() => save({ steps: wf.steps.map((s) => ({ kind: 'agent' as const, prompt: s.prompt })) })}>{t('Save')}</button>
            </div>
          </section>
        )}

        {tab === 'fields' && (
          <section className="cfg-section">
            <div className="cfg-row__sub">{t('A field is written {{name}} in a step. Whoever starts the run answers it.')}</div>
            {wf.fields.map((f, i) => (
              <div key={f.name} className="cfg-row">
                <div className="cfg-row__text">
                  <div className="cfg-row__title">{`{{${f.name}}}`}</div>
                  <div className="cfg-row__sub">{f.required ? t('Required') : t('Optional')}</div>
                </div>
                <select className="text-input" value={f.type} onChange={(e) => setField(i, { type: e.target.value as WorkflowField['type'] })} aria-label={t('Type')}>
                  {TYPES.map((ty) => <option key={ty} value={ty}>{ty}</option>)}
                </select>
                <input className="text-input" value={f.defaultValue ?? ''} placeholder={t('Default')} onChange={(e) => setField(i, { defaultValue: e.target.value })} aria-label={t('Default')} />
                <button type="button" className="cfg-icon-btn" onClick={() => setWf({ ...wf, fields: wf.fields.filter((_, j) => j !== i) })} aria-label={t('Remove')}>×</button>
              </div>
            ))}
            <div className="rt-panel__actions">
              <input className="text-input" placeholder={t('new_field')} onKeyDown={(e) => { if (e.key === 'Enter' && /^[a-z][a-z0-9_]{0,39}$/.test(e.currentTarget.value)) { setWf({ ...wf, fields: [...wf.fields, { name: e.currentTarget.value, type: 'string', required: false, defaultValue: '' }] }); e.currentTarget.value = ''; } }} aria-label={t('New field')} />
              <button type="button" className="cfg-btn" disabled={busy} onClick={() => save({ fields: wf.fields })}>{t('Save')}</button>
            </div>
          </section>
        )}

        {tab === 'triggers' && (
          <section className="cfg-section">
            <div className="cfg-row">
              <div className="cfg-row__text"><div className="cfg-row__title">{t('On a schedule')}</div><div className="cfg-row__sub">{t('A 5-field cron expression.')}</div></div>
              <input className="text-input" value={schedule?.schedule ?? ''} placeholder="0 8 * * *" onChange={(e) => setWf({ ...wf, triggers: [...wf.triggers.filter((x) => x.kind !== 'schedule'), ...(e.target.value ? [{ kind: 'schedule' as const, schedule: e.target.value, timezone: schedule?.timezone ?? 'UTC' }] : [])] })} aria-label={t('On a schedule')} />
            </div>
            <div className="cfg-row">
              <div className="cfg-row__text"><div className="cfg-row__title">{t('Time zone')}</div></div>
              <input className="text-input" value={schedule?.timezone ?? 'UTC'} onChange={(e) => setWf({ ...wf, triggers: [...wf.triggers.filter((x) => x.kind !== 'schedule'), { kind: 'schedule' as const, schedule: schedule?.schedule ?? '', timezone: e.target.value }] })} aria-label={t('Time zone')} />
            </div>
            <div className="cfg-row">
              <div className="cfg-row__text"><div className="cfg-row__title">{t('By a webhook')}</div><div className="cfg-row__sub">{t('What the call sends fills the fields and is shown as data.')}</div></div>
              {hook ? <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setWf({ ...wf, triggers: wf.triggers.filter((x) => x.kind !== 'webhook') })}>{t('Remove')}</button>
                : <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setWf({ ...wf, triggers: [...wf.triggers, { kind: 'webhook' as const }] })}>{t('Add')}</button>}
            </div>
            {hook?.token && <input className="text-input" readOnly value={`${location.origin}/hooks/${hook.token}`} onFocus={(e) => e.currentTarget.select()} aria-label={t('Webhook')} />}
            <div className="rt-panel__actions"><button type="button" className="cfg-btn" disabled={busy} onClick={() => save({ triggers: wf.triggers.map(({ token, ...rest }) => rest) })}>{t('Save')}</button></div>
          </section>
        )}

        {tab === 'runs' && (
          <section className="cfg-section">
            {runs === null && <div className="cfg-empty">{t('Loading…')}</div>}
            {runs && runs.length === 0 && <div className="cfg-empty">{t('It has not run yet.')}</div>}
            {runs?.map((r) => (
              <div key={r.id} className={`wf-runbox is-${r.status}`}>
                <div className="wf-runbox__head">
                  <span>{when(r.createdAt)}</span>
                  <span className="wf-runbox__status">{r.status}</span>
                  <span className="rt-run__source">{r.source}</span>
                  {r.status === 'running' && <button type="button" className="link-btn" onClick={() => api.stopWorkflowRun(r.id).then(() => api.workflowRuns(id).then((x) => setRuns(x.runs)))}>{t('Stop')}</button>}
                  {r.status === 'failed' && <button type="button" className="link-btn" onClick={() => api.retryWorkflowRun(r.id).then(() => setTimeout(() => api.workflowRuns(id).then((x) => setRuns(x.runs)), 1500))}>{t('Retry')}</button>}
                </div>
                {r.error && <div className="rt-run__reason">{r.error}</div>}
                {r.steps.map((s, i) => (
                  <div key={s.id} className="wf-runstep is-{s.status}">
                    <span className="wf-runstep__n">{i + 1}</span>
                    <span className="wf-runstep__status">{s.status}</span>
                    {s.error && <span className="rt-run__reason">{s.error}</span>}
                    {s.output && <details className="wf-runstep__out"><summary>{t('Output')}</summary><pre>{s.output}</pre></details>}
                  </div>
                ))}
              </div>
            ))}
          </section>
        )}

        {tab === 'versions' && (
          <section className="cfg-section">
            <div className="cfg-row__sub">{t('Every save keeps a version. The last fifty stay.')}</div>
            {versions.map((v) => (
              <div key={v.version} className="cfg-row">
                <div className="cfg-row__text"><div className="cfg-row__title">{t('Version {n}', { n: v.version })}</div><div className="cfg-row__sub">{when(v.createdAt)} · {v.snapshot.steps?.length ?? 0} {t('steps')}</div></div>
                <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => api.restoreWorkflowVersion(id, v.version).then(() => { load(); onChanged(); toast(t('Restored')); })}>{t('Restore')}</button>
              </div>
            ))}
            <div className="rt-panel__actions">
              <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => api.exportWorkflow(id).then((r) => { const blob = new Blob([JSON.stringify(r.workflow, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${wf.name.replace(/[^\w-]+/g, '-')}.workflow.json`; a.click(); })}>{t('Export')}</button>
              <label className="cfg-btn cfg-btn--secondary">
                {t('Import')}
                <input type="file" accept="application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (!f) return; f.text().then((txt) => api.importWorkflow(JSON.parse(txt)).then(() => { onChanged(); toast(t('Imported')); }).catch((err) => setError((err as Error).message))); }} />
              </label>
            </div>
          </section>
        )}
      </div>
      <footer className="rt-panel__foot">
        {wf.fields.length > 0 && (
          <div className="wf-answers">
            {wf.fields.map((f) => (
              <input key={f.name} className="text-input" value={answers[f.name] ?? ''} placeholder={f.name} onChange={(e) => setAnswers({ ...answers, [f.name]: e.target.value })} aria-label={f.name} />
            ))}
          </div>
        )}
        <button type="button" className="cfg-btn" onClick={run} disabled={busy || wf.steps.length === 0}>{t('Run now')}</button>
      </footer>
    </aside>
  );
}
