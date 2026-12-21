import { useCallback, useEffect, useState } from 'react';
import type { Bot } from '@shared/types';
import { configApi } from '../../lib/configApi';
import { useStore } from '../../store';
import { tx, useT } from '../../i18n';

type Project = Awaited<ReturnType<typeof configApi.botProjects>>['projects'][number];

/** What a task's state is called, in the language of the app. */
const STATE_LABEL: Record<string, string> = {
  open: tx('open'),
  working: tx('working'),
  done: tx('done'),
  blocked: tx('blocked'),
  stopped: tx('stopped'),
};

/** The projects this Bot takes part in: what has to be done, who does it, and the way to stop it all. */
export function BotProjectsTab({ bot }: { bot: Bot }) {
  const t = useT();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useStore((s) => s.live);

  const load = useCallback(() => {
    configApi.botProjects(bot.id).then((r) => { setProjects(r.projects); setError(null); }).catch((e) => setError((e as Error).message));
  }, [bot.id]);
  useEffect(() => { load(); }, [load]);

  const stop = async (id: string) => {
    setBusy(id);
    try { await configApi.stopProject(id); load(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(null); }
  };

  return (
    <section className="cfg-section">
      <div className="cfg-section__label">{t('Tasks')}</div>
      {projects && !projects.length && (
        <div className="cfg-card"><div className="cfg-row"><div className="cfg-row__text"><div className="cfg-row__sub">{t('No task yet.')}</div></div></div></div>
      )}
      {(projects ?? []).map((p) => (
        <div key={p.id} className="cfg-card" style={{ marginBottom: 10 }}>
          <div className="cfg-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title">{p.name}</div>
              <div className="cfg-row__sub">{t('Lead: {name}', { name: p.leadName })}</div>
            </div>
            {p.closedAt ? <span className="cfg-badge">{STATE_LABEL.stopped}</span> : (
              <button type="button" className="cfg-btn cfg-btn--ghost-danger" onClick={() => stop(p.id)} disabled={busy === p.id}>{t('Stop the project')}</button>
            )}
          </div>
          {p.tasks.map((task) => {
            // "In progress" only while the Bot really works on it; an idle Bot leaves the task paused.
            const running = task.botId ? !!live[task.botId]?.isRunning : false;
            const paused = task.state === 'working' && !running;
            return (
            <div key={task.id} className="cfg-row">
              <div className="cfg-row__text">
                <div className="cfg-row__title">{task.title}</div>
                <div className="cfg-row__sub">{task.botName ?? '—'}</div>
              </div>
              <span className={`cfg-badge${paused ? ' is-paused' : ''}`}>{paused ? t('Paused') : (task.state === 'working' && running ? t('Working on it') : (STATE_LABEL[task.state] ?? task.state))}</span>
            </div>
            );
          })}
        </div>
      ))}
      {error && <div className="cfg-error cfg-error--small">{error}</div>}
    </section>
  );
}
