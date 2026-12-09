import { useEffect, useMemo, useState } from 'react';
import type { Bot, Task } from '@shared/types';
import { NavButton } from '../NavButton';
import { BotAvatarFor } from '../../avatar/BotAvatar';
import { api } from '../../lib/api';
import { useConfigUI } from '../../configStore';
import { locale, useT } from '../../i18n';
import { displayName, useStore } from '../../store';
import { Glyph } from './glyphs';
import '../../styles/config.css';

const clock = (t: number) => new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(new Date(t));

function ThreadList({ bots, onOpen }: { bots: Bot[]; onOpen: (id: string) => void }) {
  const t = useT();
  const groups: [string, Bot[]][] = [
    [t('Personal'), bots.filter((b) => b.mode !== 'teammate')],
    [t('Team'), bots.filter((b) => b.mode === 'teammate')],
  ];
  return (
    <>
      {groups.map(([label, list]) => list.length === 0 ? null : (
        <section key={label} className="th__group">
          <div className="section-label">{label}</div>
          {list.map((b) => (
            <button key={b.id} type="button" className="th-item" onClick={() => onOpen(b.id)}>
              <BotAvatarFor bot={b} size={34} />
              <span className="th-item__body">
                <span className="th-item__top">
                  <span className="th-item__name">{displayName(b)}</span>
                  <span className="th-item__time">{b.lastActivityAt ? clock(b.lastActivityAt) : ''}</span>
                </span>
                <span className="th-item__preview">{b.lastPreview ?? ''}</span>
              </span>
              {b.unread > 0 && <span className="th-item__unread">{b.unread}</span>}
            </button>
          ))}
        </section>
      ))}
    </>
  );
}

/** Full Threads view in the main column: the conversations on the left, the work they owe on the right. */
export function ThreadsView() {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.tasks()
      .then((r) => { if (alive) setTasks(r.tasks); })
      .catch((e) => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
  }, []);

  const agents = useMemo(
    () => bots.filter((b) => b.kind !== 'room').sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)),
    [bots],
  );
  const names = new Map(bots.map((b) => [b.id, b.name]));
  const columns: [string, Task[]][] = [
    [t('To handle'), (tasks ?? []).filter((x) => x.state === 'needs_input')],
    [t('In progress'), (tasks ?? []).filter((x) => x.state === 'working')],
    [t('Done'), (tasks ?? []).filter((x) => x.state === 'done')],
  ];

  const open = (id: string) => {
    useStore.getState().selectBot(id);
    useConfigUI.getState().setView('chat');
  };

  return (
    <main className="chat tasks-view">
      <header className="tasks-view__header">
        <NavButton />
        <div className="tasks-view__title">{t('Threads')}</div>
      </header>
      <div className="tasks-view__scroll">
        <div className="th">
          <aside className="th__side">
            <ThreadList bots={agents} onOpen={open} />
          </aside>
          <section className="th__main">
            <h2 className="th__headline">{t('Hand the work over. Come back to an answer.')}</h2>
            {error && <div className="card__error">{error}</div>}
            {tasks === null && !error && <div className="cfg-empty">{t('Loading…')}</div>}
            {tasks && columns.map(([label, list]) => (
              <div key={label} className="th__col">
                <div className="section-label">{label} · {list.length}</div>
                {list.length === 0 ? (
                  <div className="cfg-empty cfg-empty--flat">{t('No task yet.')}</div>
                ) : list.map((x) => (
                  <button key={x.id} type="button" className="th-task" onClick={() => open(x.botId)}>
                    <span className="th-task__title">{x.title}</span>
                    <span className="th-task__meta">{names.get(x.botId) ?? ''}{x.note ? ` · ${x.note}` : ''}</span>
                  </button>
                ))}
              </div>
            ))}
          </section>
        </div>
      </div>
    </main>
  );
}

/** Sidebar entry for the Threads view. */
export function ThreadsIsland() {
  const t = useT();
  const view = useConfigUI((s) => s.view);
  return (
    <button type="button" className={`sidebar-island${view === 'threads' ? ' is-active' : ''}`} onClick={() => useConfigUI.getState().setView(view === 'threads' ? 'chat' : 'threads')} title={t('Threads')} aria-pressed={view === 'threads'}>
      <span className="sidebar-island__icon"><Glyph name="tasks" size={18} /></span>
      <span className="sidebar-island__label">{t('Threads')}</span>
    </button>
  );
}
