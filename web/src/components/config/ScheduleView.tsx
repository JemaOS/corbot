import { useEffect, useMemo, useState } from 'react';
import { NavButton } from '../NavButton';
import { api, type ScheduleEntry } from '../../lib/api';
import { configApi } from '../../lib/configApi';
import type { Routine } from '@shared/types';
import { useConfigUI } from '../../configStore';
import { locale, tx, useT } from '../../i18n';
import { useStore } from '../../store';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { BotAvatarFor } from '../../avatar/BotAvatar';
import { RoutinePanel } from './RoutinePanel';
import '../../styles/config.css';

type Mode = 'day' | 'week' | 'month';
const MODES: [Mode, string][] = [['day', tx('Day')], ['week', tx('Week')], ['month', tx('Month')]];

const dayKey = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const clock = (t: number) => new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(new Date(t));
const dayShort = (t: number) => new Intl.DateTimeFormat(locale(), { weekday: 'short' }).format(new Date(t));
const dayNum = (t: number) => new Date(t).getDate();
const rangeLabel = (from: number, to: number) => new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short' }).formatRange(new Date(from), new Date(to - 1));
const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The days a mode shows, starting at midnight: today, the week from Monday, or the month from the 1st. */
function windowFor(mode: Mode, shift: number) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  if (mode === 'day') start.setDate(start.getDate() + shift);
  if (mode === 'week') start.setDate(start.getDate() - ((start.getDay() + 6) % 7) + shift * 7);
  if (mode === 'month') { start.setDate(1); start.setMonth(start.getMonth() + shift); }
  const count = mode === 'day' ? 1 : mode === 'week' ? 7 : new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
  const days = Array.from({ length: count }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d.getTime(); });
  return { from: days[0], to: days[days.length - 1] + 86_400_000, days };
}

/** Full Schedule view in the main column: what ran, what will run, and the routines behind it. */
export function ScheduleView() {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const [mode, setMode] = useState<Mode>('week');
  const [shift, setShift] = useState(0);
  const [data, setData] = useState<{ runs: ScheduleEntry[]; upcoming: ScheduleEntry[]; routines: Routine[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Routine | null>(null);
  const [tick, setTick] = useState(0);
  const win = useMemo(() => windowFor(mode, shift), [mode, shift]);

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
      const list = map.get(k) ?? [];
      list.push(e);
      list.sort((a, b) => a.at - b.at);
      map.set(k, list);
    }
    return map;
  }, [data]);
  const today = dayKey(Date.now());
  const next = (data?.upcoming ?? []).slice(0, 8);
  const cap = mode === 'month' ? 4 : 12;
  const botOf = (id: string) => bots.find((b) => b.id === id);
  const openRoutine = (id?: string) => { if (id) configApi.routine(id).then((x) => setOpen(x.routine)).catch(() => {}); };

  return (
    <main className="chat tasks-view">
      <header className="tasks-view__header">
        <NavButton />
        <div className="tasks-view__title">{t('Schedule')}</div>
        <div className="sc__tz">{t('Times in {zone}', { zone: tz() })}</div>
      </header>
      <div className="tasks-view__scroll">
        <div className="sc__inner">
          <div className="sc__bar">
            <div className="sc__nav">
              <button type="button" className="sc__arrow" onClick={() => setShift((n) => n - 1)} aria-label={t('Previous')}><ChevronLeft size={16} strokeWidth={1.8} aria-hidden /></button>
              <button type="button" className="sc__today" onClick={() => setShift(0)} disabled={shift === 0}>{t('Today')}</button>
              <button type="button" className="sc__arrow" onClick={() => setShift((n) => n + 1)} aria-label={t('Next')}><ChevronRight size={16} strokeWidth={1.8} aria-hidden /></button>
              <span className="sc__range">{rangeLabel(win.from, win.to)}</span>
            </div>
            <div className="segmented" role="tablist" aria-label={t('Schedule')}>
              {MODES.map(([m, label]) => (
                <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? 'is-active' : ''} onClick={() => { setMode(m); setShift(0); }}>{t(label)}</button>
              ))}
            </div>
          </div>

          {error && <div className="card__error">{error}</div>}
          {data === null && !error && <div className="cfg-empty">{t('Loading…')}</div>}
          {data && (
            <>
              <div className={`sc-grid sc-grid--${mode}`}>
                {win.days.map((d) => {
                  const list = byDay.get(dayKey(d)) ?? [];
                  const isToday = dayKey(d) === today;
                  return (
                    <div key={d} className={`sc-day${isToday ? ' is-today' : ''}`}>
                      <div className="sc-day__name"><span>{dayShort(d)}</span><b>{dayNum(d)}</b></div>
                      {list.length === 0 && <div className="sc-day__empty">·</div>}
                      {list.slice(0, cap).map((e) => {
                        const done = e.status === 'succeeded';
                        const failed = e.status === 'failed' || e.status === 'skipped' || e.status === 'interrupted';
                        const bot = botOf(e.botId);
                        return (
                          <button key={e.id} type="button" className={`sc-item${done ? ' is-done' : failed ? ' is-failed' : ''}`} onClick={() => openRoutine(e.routineId)} title={e.name ?? e.status ?? ''}>
                            <span className="sc-item__mark" aria-hidden>{done ? '✓' : ''}</span>
                            <span className="sc-item__time">{clock(e.at)}</span>
                            {bot && <BotAvatarFor bot={bot} size={18} />}
                            <span className="sc-item__name">{e.name ?? e.botName}</span>
                          </button>
                        );
                      })}
                      {list.length > cap && <div className="sc-day__more">+{list.length - cap}</div>}
                    </div>
                  );
                })}
              </div>

              <section className="sc__section">
                <div className="section-label">{t('Next runs')}</div>
                {next.length === 0 ? <div className="cfg-empty cfg-empty--flat">{t('Nothing is scheduled.')}</div> : (
                  <div className="sc-next">
                    {next.map((e) => {
                      const bot = botOf(e.botId);
                      return (
                        <button key={e.id} type="button" className="sc-next__row sc-next__row--button" onClick={() => openRoutine(e.routineId)}>
                          <span className="sc-item__mark" aria-hidden />
                          <span className="sc-next__body">
                            <span className="sc-next__name">{e.name}</span>
                            <span className="sc-next__meta">{new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(e.at))}{e.description ? ` · ${e.description}` : ''}</span>
                          </span>
                          {bot && <BotAvatarFor bot={bot} size={22} />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="sc__section">
                <div className="section-label">{t('Routines')}</div>
                {(data.routines ?? []).length === 0 ? <div className="cfg-empty cfg-empty--flat">{t('No routine yet.')}</div> : (
                  <div className="sc-next">
                    {data.routines.map((r) => (
                      <button key={r.id} type="button" className="sc-next__row sc-next__row--button" onClick={() => setOpen(r)}>
                        <span className="sc-item__mark" aria-hidden />
                        <span className="sc-next__body">
                          <span className="sc-next__name">{r.name}</span>
                          <span className="sc-next__meta">{r.description}{r.hasWebhook ? ` · ${t('webhook')}` : ''}{r.busyPolicy === 'skip' ? ` · ${t('skips when busy')}` : ''}</span>
                        </span>
                        {botOf(r.botId) && <BotAvatarFor bot={botOf(r.botId)!} size={22} />}
                      </button>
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
      <span className="sidebar-island__icon"><CalendarDays size={18} strokeWidth={1.7} aria-hidden /></span>
      <span className="sidebar-island__label">{t('Schedule')}</span>
    </button>
  );
}
