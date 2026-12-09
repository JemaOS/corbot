import { useEffect, useState } from 'react';
import { NavButton } from '../NavButton';
import { api, type Workflow, type WorkflowTemplate } from '../../lib/api';
import { useConfigUI } from '../../configStore';
import { useT } from '../../i18n';
import { WorkflowPanel } from './WorkflowPanel';
import '../../styles/config.css';
import { SideIcon } from './SideIcon';

/** Full Workflows view in the main column: the chains a Bot runs, and the models to start from. */
export function WorkflowsView() {
  const t = useT();
  const [workflows, setWorkflows] = useState<Workflow[] | null>(null);
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const load = () => api.workflows().then((r) => { setWorkflows(r.workflows); setTemplates(r.templates); });
  useEffect(() => {
    let alive = true;
    api.workflows()
      .then((r) => { if (alive) { setWorkflows(r.workflows); setTemplates(r.templates); } })
      .catch((e) => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
  }, []);

  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await job(); await load(); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };

  return (
    <main className="chat tasks-view">
      <header className="tasks-view__header">
        <NavButton />
        <div className="tasks-view__title">{t('Workflows')}</div>
      </header>
      <div className="tasks-view__scroll">
        <div className="wf__inner">
          {error && <div className="card__error">{error}</div>}
          {workflows === null && !error && <div className="cfg-empty">{t('Loading…')}</div>}
          {workflows && workflows.length === 0 && <div className="cfg-empty">{t('No workflow yet.')}</div>}
          {workflows && workflows.length > 0 && (
            <section className="wf__section">
              {workflows.map((w) => (
                <div key={w.id} className="wf-card">
                  <div className="wf-card__head">
                    <div className="wf-card__name">{w.name}</div>
                    <div className="wf-card__actions">
                      <button type="button" className="wf-btn wf-btn--primary" disabled={busy} onClick={() => setOpen(w.id)}>{t('Open')}</button>
                      <button type="button" className="wf-btn" disabled={busy} onClick={() => void run(() => api.deleteWorkflow(w.id))}>{t('Delete')}</button>
                    </div>
                  </div>
                  {w.description && <div className="wf-card__desc">{w.description}</div>}
                  <ol className="wf-steps">
                    {w.steps.map((s) => <li key={s.id}>{s.prompt}</li>)}
                  </ol>
                  {w.lastRun && (
                    <div className={`wf-run is-${w.lastRun.status}`}>
                      {t('Last run')}: {w.lastRun.status}{w.lastRun.error ? ` · ${w.lastRun.error}` : ''}
                    </div>
                  )}
                </div>
              ))}
            </section>
          )}

          <section className="wf__section">
            <div className="section-label">{t('Start from a template')}</div>
            <div className="wf-grid">
              {templates.map((tpl) => (
                <button key={tpl.id} type="button" className="wf-tpl" disabled={busy} onClick={() => void run(() => api.createWorkflow({ templateId: tpl.id }))}>
                  <span className="wf-tpl__name">{tpl.name}</span>
                  <span className="wf-tpl__desc">{tpl.description}</span>
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
      {open && <WorkflowPanel id={open} onClose={() => setOpen(null)} onChanged={() => { void load(); }} />}
    </main>
  );
}

/** Sidebar entry for the Workflows view. */
export function WorkflowsIsland() {
  const t = useT();
  const view = useConfigUI((s) => s.view);
  return (
    <button type="button" className={`sidebar-island${view === 'workflows' ? ' is-active' : ''}`} onClick={() => useConfigUI.getState().setView(view === 'workflows' ? 'chat' : 'workflows')} title={t('Workflows')} aria-pressed={view === 'workflows'}>
      <span className="sidebar-island__icon"><SideIcon name="workflows" /></span>
      <span className="sidebar-island__label">{t('Workflows')}</span>
    </button>
  );
}
