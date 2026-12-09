import { useEffect, useMemo, useState } from 'react';
import { NavButton } from '../NavButton';
import { api, type ScheduleEntry } from '../../lib/api';
import { configApi } from '../../lib/configApi';
import type { Routine } from '@shared/types';
import { RoutinePanel } from './RoutinePanel';
import { useConfigUI } from '../../configStore';
import { locale, tx, useT } from '../../i18n';
import { Glyph } from './glyphs';
import '../../styles/config.css';

type Mode = 'day' | 'week' | 'month';
const MODES: [Mode, string][] = [['day', tx('Day')], ['week', tx('Week')], ['month', tx('Month')]];

const dayKey = (t: number) => new Date(t).toISOString().slice(0, 10);
const clock = (t: number) => new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(new Date(t));
const dayName = (t: number) => new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(t));

/** The days a mode shows, starting at midnight: today, the week from Monday, or the month from the 1st. */
function windowFor(mode: Mode) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  if (mode === 'week') start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  if (mode === 'month') start.setDate(1);
  const count = mode === 'day' ? 1 : mode === 'week' ? 7 : new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
  const days = Array.from({ length: count }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d.getTime(); });
  return { from: days[0], to: days[days.length - 1] + 86_400_000, days };
}

/** Full Schedule view in the main column (sidebar → Schedule). */
export function ScheduleView() {
  const t = useT();
  const [mode, setMode] = useState<Mode>('week');
  const [data, setData] = useState<{ runs: ScheduleEntry[]; upcoming: ScheduleEntry[]; routines: Routine[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Routine | null>(null);
  const [tick, setTick] = useState(0);
  const win = useMemo(() => windowFor(mode), [mode]);

  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    api.schedule(win.from, win.to)
      .then((r) => { if (alive) setData(r); })
      .catch((e) => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
  }, [win.from, win.to, tick]);

  const byDay = useMemo(() => {
    const map = new Map<string, ScheduleEntry[]>();
    for (const e of [...(data?.runs ?? []), ...(data?.upcoming ?? [])]) {
      const k = dayKey(e.at);
      map.set(k, [...(map.get(k) ?? []), e]);
    }
    return map;
  }, [data]);

  const next = (data?.upcoming ?? []).slice(0, 6);
  const cap = mode === 'month' ? 3 : 12;

  return (
    <main className="chat tasks-view">
      <header className="tasks-view__header">
        <NavButton />
        <div className="tasks-view__title">{t('Schedule')}</div>
        <div className="segmented" role="tablist" aria-label={t('Schedule')}>
          {MODES.map(([m, label]) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? 'is-active' : ''} onClick={() => setMode(m)}>{t(label)}</button>
          ))}
        </div>
      </header>
      <div className="tasks-view__scroll">
        <div className="sc__inner">
          {error && <div className="card__error">{error}</div>}
          {data === null && !error && <div className="cfg-empty">{t('Loading…')}</div>}
          {data && (
            <>
              <div className={`sc-grid sc-grid--${mode}`}>
                {win.days.map((d) => {
                  const list = byDay.get(dayKey(d)) ?? [];
                  return (
                    <div key={d} className="sc-day">
                      <div className="sc-day__name">{dayName(d)}</div>
                      {list.length === 0 && <div className="sc-day__empty">·</div>}
                      {list.slice(0, cap).map((e) => (
                        <div key={e.id} className={`sc-item${e.status === 'failed' ? ' is-failed' : e.status ? ' is-done' : ''}`} title={e.name ?? e.status}>
                          <span className="sc-item__time">{clock(e.at)}</span>
                          <span className="sc-item__name">{e.name ?? e.botName}</span>
                        </div>
                      ))}
                      {list.length > cap && <div className="sc-day__more">+{list.length - cap}</div>}
                    </div>
                  );
                })}
              </div>
              <section className="sc__section">
                <div className="section-label">{t('Routines')}</div>
                <div className="sc-next">
                  {(data.routines ?? []).map((r) => (
                    <button key={r.id} type="button" className="sc-next__row sc-next__row--button" onClick={() => configApi.routine(r.id).then((x) => setOpen(x.routine)).catch(() => {})}>
                      <span className="sc-next__name">{r.name}</span>
                      <span className="sc-next__meta">{r.description}{r.hasWebhook ? ` · ${t('webhook')}` : ''}{r.busyPolicy === 'skip' ? ` · ${t('skips when busy')}` : ''}</span>
                    </button>
                  ))}
                </div>
              </section>
              <section className="sc__section">
                <div className="section-label">{t('Next runs')}</div>
                {next.length === 0 ? <div className="cfg-empty">{t('Nothing is scheduled.')}</div> : (
                  <div className="sc-next">
                    {next.map((e) => (
                      <div key={e.id} className="sc-next__row">
                        <span className="sc-next__when">{dayName(e.at)} · {clock(e.at)}</span>
                        <span className="sc-next__name">{e.name}</span>
                        <span className="sc-next__meta">{e.botName} · {e.description}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
      {open && <RoutinePanel routine={open} onClose={() => setOpen(null)} onChanged={() => setTick((n) => n + 1)} />}
    </main>
  );
}

/** Sidebar entry for the Schedule view. */
export function ScheduleIsland() {
  const t = useT();
  const view = useConfigUI((s) => s.view);
  return (
    <button type="button" className={`sidebar-island${view === 'schedule' ? ' is-active' : ''}`} onClick={() => useConfigUI.getState().setView(view === 'schedule' ? 'chat' : 'schedule')} title={t('Schedule')} aria-pressed={view === 'schedule'}>
      <span className="sidebar-island__icon"><Glyph name="calendar" size={18} /></span>
      <span className="sidebar-island__label">{t('Schedule')}</span>
    </button>
  );
}
