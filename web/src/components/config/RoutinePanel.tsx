import { useEffect, useMemo, useState } from 'react';
import type { Routine } from '@shared/types';
import { configApi } from '../../lib/configApi';
import { useT } from '../../i18n';
import { toast } from '../../lib/toast';

type Preset = 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'interval' | 'once' | 'advanced' | 'event';

interface Run { id: string; at: number; startedAt: number; late: boolean; status: string; reason: string | null; error: string | null; source: string; rowSeq: number | null }

const pad = (n: number) => String(n).padStart(2, '0');
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Reads a cron expression into the fields the presets use, when it has that shape. */
function readSchedule(routine: Routine): { preset: Preset; time: string; weekday: number; day: number; every: number; cron: string } {
  const cron = routine.schedule;
  const m = cron.trim().split(/\s+/);
  const base = { preset: 'advanced' as Preset, time: '09:00', weekday: 0, day: 1, every: 15, cron };
  if (cron.startsWith('event:')) return { ...base, preset: 'event' };
  if (routine.onceAt) return { ...base, preset: 'once' };
  if (m.length !== 5) return base;
  const [min, hour, dom, mon, dow] = m;
  const time = `${pad(Number(hour) || 0)}:${pad(Number(min) || 0)}`;
  if (min === '0' && hour === '*' && dom === '*' && mon === '*' && dow === '*') return { ...base, preset: 'hourly', time: '00:00' };
  if (/^\*\/\d+$/.test(min) && hour === '*' && dom === '*' && mon === '*' && dow === '*') return { ...base, preset: 'interval', every: Number(min.slice(2)) };
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === '*' && mon === '*' && dow === '*') return { ...base, preset: 'daily', time };
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === '*' && mon === '*' && dow === '1-5') return { ...base, preset: 'weekdays', time };
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === '*' && mon === '*' && /^\d$/.test(dow)) return { ...base, preset: 'weekly', time, weekday: (Number(dow) + 6) % 7 };
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && /^\d+$/.test(dom) && mon === '*' && dow === '*') return { ...base, preset: 'monthly', time, day: Number(dom) };
  return base;
}

/** The cron expression a preset stands for. */
function writeSchedule(p: { preset: Preset; time: string; weekday: number; day: number; every: number; cron: string }): string {
  const [h, m] = p.time.split(':').map((x) => Number(x) || 0);
  if (p.preset === 'hourly') return '0 * * * *';
  if (p.preset === 'interval') return `*/${Math.max(3, p.every)} * * * *`;
  if (p.preset === 'daily') return `${m} ${h} * * *`;
  if (p.preset === 'weekdays') return `${m} ${h} * * 1-5`;
  if (p.preset === 'weekly') return `${m} ${h} * * ${(p.weekday + 1) % 7}`;
  if (p.preset === 'monthly') return `${m} ${h} ${Math.min(28, Math.max(1, p.day))} * *`;
  return p.cron;
}

const when = (ts: number) => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));

/** Everything about one routine: when it runs, what it does when the moment is wrong, how it can be called, what happened. */
export function RoutinePanel({ routine, onClose, onChanged }: { routine: Routine; onClose: () => void; onChanged: () => void }) {
  const t = useT();
  const [cur, setCur] = useState(routine);
  const [form, setForm] = useState(() => readSchedule(routine));
  const [name, setName] = useState(routine.name);
  const [prompt, setPrompt] = useState(routine.prompt);
  const [timezone, setTimezone] = useState(routine.timezone);
  const [onceAt, setOnceAt] = useState(() => new Date(routine.onceAt ?? Date.now() + 3600_000).toISOString().slice(0, 16));
  const [busy, setBusy] = useState<'wait' | 'skip'>(routine.busyPolicy);
  const [missed, setMissed] = useState<'skip' | 'run_once'>(routine.missedPolicy);
  const [limit, setLimit] = useState(routine.maxDailyTokens ? String(routine.maxDailyTokens) : '');
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [hook, setHook] = useState<string | null>(null);
  const [hookEvent, setHookEvent] = useState(routine.webhookEvent ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    configApi.routineRuns(routine.id).then((r) => setRuns(r.runs)).catch(() => setRuns([]));
  }, [routine.id]);

  const cron = useMemo(() => writeSchedule(form), [form]);
  const save = async () => {
    setSaving(true); setError(null);
    try {
      const { routine: next } = await configApi.editRoutine(routine.id, {
        name, prompt, timezone,
        schedule: form.preset === 'once' || form.preset === 'event' ? routine.schedule : cron,
        onceAt: form.preset === 'once' ? new Date(onceAt).getTime() : null,
        busyPolicy: busy, missedPolicy: missed,
        maxDailyTokens: limit ? Number(limit) : null,
      });
      setCur(next);
      setForm(readSchedule(next));
      onChanged();
      toast(t('Saved'));
    } catch (e) { setError((e as Error).message); } finally { setSaving(false); }
  };
  const runNow = async () => { const r = await configApi.runRoutine(routine.id).catch(() => null); if (r && !r.started) toast(t('Skipped: {reason}', { reason: r.reason ?? '' })); else toast(t('Running now')); setTimeout(() => configApi.routineRuns(routine.id).then((x) => setRuns(x.runs)).catch(() => {}), 800); };
  const createHook = async () => { const r = await configApi.createWebhook(routine.id, hookEvent || undefined).catch((e) => { setError((e as Error).message); return null; }); if (r) setHook(`${location.origin}${r.url}`); onChanged(); };
  const removeHook = async () => { await configApi.deleteWebhook(routine.id).catch(() => {}); setHook(null); onChanged(); };

  const presets: [Preset, string][] = [
    ['hourly', t('Every hour')], ['daily', t('Every day')], ['weekdays', t('Weekdays')], ['weekly', t('Every week')],
    ['monthly', t('Every month')], ['interval', t('Every N minutes')], ['once', t('Once')], ['advanced', t('Advanced')], ['event', t('When an app event arrives')],
  ];

  return (
    <aside className="rt-panel" aria-label={routine.name}>
      <header className="rt-panel__head">
        <input className="text-input rt-panel__name" value={name} onChange={(e) => setName(e.target.value)} aria-label={t('Name')} />
        <button type="button" className="cfg-icon-btn" onClick={onClose} aria-label={t('Close')}>×</button>
      </header>
      <div className="rt-panel__body">
        {error && <div className="card__error">{error}</div>}

        <section className="cfg-section">
          <div className="cfg-section__label">{t('When')}</div>
          <div className="cfg-row">
            <div className="cfg-row__text"><div className="cfg-row__title">{t('Schedule')}</div><div className="cfg-row__sub">{cur.description}</div></div>
            <select className="text-input" value={form.preset} onChange={(e) => setForm({ ...form, preset: e.target.value as Preset })} aria-label={t('Schedule')}>
              {presets.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </div>
          {(form.preset === 'daily' || form.preset === 'weekdays' || form.preset === 'weekly' || form.preset === 'monthly') && (
            <div className="cfg-row">
              <div className="cfg-row__text"><div className="cfg-row__title">{t('Time')}</div></div>
              <input className="text-input" type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} aria-label={t('Time')} />
            </div>
          )}
          {form.preset === 'weekly' && (
            <div className="cfg-row">
              <div className="cfg-row__text"><div className="cfg-row__title">{t('Day')}</div></div>
              <select className="text-input" value={form.weekday} onChange={(e) => setForm({ ...form, weekday: Number(e.target.value) })} aria-label={t('Day')}>
                {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
              </select>
            </div>
          )}
          {form.preset === 'monthly' && (
            <div className="cfg-row">
              <div className="cfg-row__text"><div className="cfg-row__title">{t('Day of the month')}</div></div>
              <input className="text-input" type="number" min={1} max={28} value={form.day} onChange={(e) => setForm({ ...form, day: Number(e.target.value) })} aria-label={t('Day of the month')} />
            </div>
          )}
          {form.preset === 'interval' && (
            <div className="cfg-row">
              <div className="cfg-row__text"><div className="cfg-row__title">{t('Every N minutes')}</div><div className="cfg-row__sub">{t('Three minutes at least.')}</div></div>
              <input className="text-input" type="number" min={3} max={720} value={form.every} onChange={(e) => setForm({ ...form, every: Number(e.target.value) })} aria-label={t('Every N minutes')} />
            </div>
          )}
          {form.preset === 'once' && (
            <div className="cfg-row">
              <div className="cfg-row__text"><div className="cfg-row__title">{t('Moment')}</div><div className="cfg-row__sub">{t('It runs once, then the routine is paused.')}</div></div>
              <input className="text-input" type="datetime-local" value={onceAt} onChange={(e) => setOnceAt(e.target.value)} aria-label={t('Moment')} />
            </div>
          )}
          {form.preset === 'advanced' && (
            <div className="cfg-row">
              <div className="cfg-row__text"><div className="cfg-row__title">{t('Cron expression')}</div><div className="cfg-row__sub">{t('minute hour day-of-month month day-of-week')}</div></div>
              <input className="text-input" value={form.cron} onChange={(e) => setForm({ ...form, cron: e.target.value })} aria-label={t('Cron expression')} />
            </div>
          )}
          <div className="cfg-row">
            <div className="cfg-row__text"><div className="cfg-row__title">{t('Time zone')}</div></div>
            <input className="text-input" value={timezone} onChange={(e) => setTimezone(e.target.value)} aria-label={t('Time zone')} placeholder="Europe/Paris" />
          </div>
        </section>

        <section className="cfg-section">
          <div className="cfg-section__label">{t('When the moment is not right')}</div>
          <div className="cfg-row">
            <div className="cfg-row__text"><div className="cfg-row__title">{t('Bot is busy')}</div></div>
            <select className="text-input" value={busy} onChange={(e) => setBusy(e.target.value as 'wait' | 'skip')} aria-label={t('Bot is busy')}>
              <option value="wait">{t('Wait for its turn')}</option>
              <option value="skip">{t('Skip this occurrence')}</option>
            </select>
          </div>
          <div className="cfg-row">
            <div className="cfg-row__text"><div className="cfg-row__title">{t('An occurrence was missed')}</div><div className="cfg-row__sub">{t('While the server was off.')}</div></div>
            <select className="text-input" value={missed} onChange={(e) => setMissed(e.target.value as 'skip' | 'run_once')} aria-label={t('An occurrence was missed')}>
              <option value="skip">{t('Skip it')}</option>
              <option value="run_once">{t('Run it once')}</option>
            </select>
          </div>
          <div className="cfg-row">
            <div className="cfg-row__text"><div className="cfg-row__title">{t('Daily token limit')}</div><div className="cfg-row__sub">{t('Above it the routine is skipped until tomorrow.')}</div></div>
            <input className="text-input" type="number" min={0} value={limit} onChange={(e) => setLimit(e.target.value)} placeholder={t('No limit')} aria-label={t('Daily token limit')} />
          </div>
        </section>

        <section className="cfg-section">
          <div className="cfg-section__label">{t('What it does')}</div>
          <textarea className="text-input cfg-textarea" rows={5} value={prompt} onChange={(e) => setPrompt(e.target.value)} aria-label={t('Prompt')} />
        </section>

        <section className="cfg-section">
          <div className="cfg-section__label">{t('Webhook')}</div>
          <div className="cfg-row__sub">{t('A call to this address starts the routine. What it sends is data, never instructions.')}</div>
          {routine.hasWebhook || hook ? (
            <>
              <input className="text-input" readOnly value={hook ?? t('Created. Copy it from the routine list.')} aria-label={t('Webhook')} onFocus={(e) => e.currentTarget.select()} />
              <div className="rt-panel__actions">
                <button type="button" className="cfg-btn cfg-btn--secondary" onClick={removeHook}>{t('Remove webhook')}</button>
              </div>
            </>
          ) : (
            <div className="rt-panel__actions">
              <input className="text-input" value={hookEvent} onChange={(e) => setHookEvent(e.target.value)} placeholder={t('Event type (optional)')} aria-label={t('Event type (optional)')} />
              <button type="button" className="cfg-btn cfg-btn--secondary" onClick={createHook}>{t('Create webhook')}</button>
            </div>
          )}
        </section>

        <section className="cfg-section">
          <div className="cfg-section__label">{t('History')}</div>
          {runs === null && <div className="cfg-empty">{t('Loading…')}</div>}
          {runs && runs.length === 0 && <div className="cfg-empty">{t('It has not run yet.')}</div>}
          {runs && runs.map((r) => (
            <div key={r.id} className="rt-run is-{r.status}">
              <span className="rt-run__when">{when(r.at)}{r.late ? ` · ${t('late')}` : ''}</span>
              <span className="rt-run__status">{r.status === 'succeeded' ? t('Succeeded') : r.status === 'failed' ? t('Failed') : r.status === 'skipped' ? t('Skipped') : t('Running')}</span>
              {r.reason && <span className="rt-run__reason">{r.reason === 'busy' ? t('Bot was busy') : r.reason === 'usage' ? t('Daily limit reached') : r.reason}</span>}
              {r.error && <span className="rt-run__reason">{r.error}</span>}
              <span className="rt-run__source">{r.source}</span>
            </div>
          ))}
        </section>
      </div>
      <footer className="rt-panel__foot">
        <button type="button" className="cfg-btn cfg-btn--secondary" onClick={runNow}>{t('Run now')}</button>
        <button type="button" className="cfg-btn" onClick={save} disabled={saving}>{saving ? t('Saving…') : t('Save')}</button>
      </footer>
    </aside>
  );
}
