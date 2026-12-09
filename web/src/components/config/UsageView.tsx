import { useEffect, useState } from 'react';
import { NavButton } from '../NavButton';
import { api, type UsageReport } from '../../lib/api';
import { useConfigUI } from '../../configStore';
import { locale, tn, tx, useT } from '../../i18n';
import { Glyph } from './glyphs';
import '../../styles/config.css';

type Period = 7 | 30 | 90;

/** Periods, with their label kept as an English sentence so it is translated like any other. */
const PERIODS: [Period, string][] = [[7, tx('7 days')], [30, tx('30 days')], [90, tx('90 days')]];

const SERIES = [
  'var(--color-bot-blue)', 'var(--color-bot-pink)', 'var(--color-bot-green)', 'var(--color-bot-orange)',
  'var(--color-bot-purple)', 'var(--color-bot-teal)', 'var(--color-bot-yellow)', 'var(--color-bot-brown)', 'var(--color-bot-gray)',
];

const compact = (n: number) => new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 2 }).format(n);
const whole = (n: number) => new Intl.NumberFormat(locale()).format(n);
/** A turn length in seconds, or in minutes once it is over a minute. */
const length = (ms: number) => ms < 60_000
  ? new Intl.NumberFormat(locale(), { style: 'unit', unit: 'second', maximumFractionDigits: 1 }).format(ms / 1000)
  : new Intl.NumberFormat(locale(), { style: 'unit', unit: 'minute', maximumFractionDigits: 1 }).format(ms / 60_000);

/** Full Usage view in the main column (sidebar → Usage). */
export function UsageView() {
  const t = useT();
  const [period, setPeriod] = useState<Period>(30);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setReport(null);
    setError(null);
    api.usage(period)
      .then((r) => { if (alive) setReport(r); })
      .catch((e) => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
  }, [period]);

  const peak = report ? Math.max(1, ...report.daily.totals) : 1;

  return (
    <main className="chat tasks-view">
      <header className="tasks-view__header">
        <NavButton />
        <div className="tasks-view__title">{t('Usage')}</div>
        <div className="segmented" role="tablist" aria-label={t('Usage')}>
          {PERIODS.map(([p, label]) => (
            <button key={p} type="button" role="tab" aria-selected={period === p} className={period === p ? 'is-active' : ''} onClick={() => setPeriod(p)}>{t(label)}</button>
          ))}
        </div>
      </header>
      <div className="tasks-view__scroll">
        <div className="us__inner">
          <p className="us__sub">{t('What the Bots cost, as the engine reports it.')}</p>
          {error && <div className="card__error">{error}</div>}
          {report === null && !error && <div className="cfg-empty">{t('Loading…')}</div>}
          {report && report.totals.turns === 0 && <div className="cfg-empty">{t('No usage yet.')}</div>}
          {report && report.totals.turns > 0 && (
            <>
              <div className="us__headline">
                <div className="us__big">{compact(report.totals.total)}</div>
                <div className="us__bigsub">
                  {t('Tokens')} · {tn('{n} turn', '{n} turns', report.totals.turns)} · {t('in the last {n} days', { n: report.days })}
                </div>
              </div>

              <section className="us__section">
                <div className="section-label">{t('Per day')}</div>
                <div className="us-chart">
                  {report.daily.days.map((day, i) => (
                    <div key={day} className="us-chart__col" title={day}>
                      <div className="us-chart__bar" style={{ height: `${Math.max(2, Math.round((report.daily.totals[i] / peak) * 100))}%` }}>
                        {report.daily.providers.map((p, pi) => {
                          const v = report.daily.byProvider[pi][i];
                          return v > 0 ? <span key={p} style={{ flexGrow: v, background: SERIES[pi % SERIES.length] }} /> : null;
                        })}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="us-legend">
                  {report.daily.providers.map((p, pi) => (
                    <span key={p} className="us-legend__item">
                      <span className="us-legend__dot" style={{ background: SERIES[pi % SERIES.length] }} />
                      {p || t('Unknown provider')}
                    </span>
                  ))}
                </div>
              </section>

              <section className="us__section">
                <div className="section-label">{t('Totals')}</div>
                <div className="us-tiles">
                  <div className="us-tile"><div className="us-tile__label">{t('Input')}</div><div className="us-tile__value">{compact(report.totals.input)}</div></div>
                  <div className="us-tile"><div className="us-tile__label">{t('Output')}</div><div className="us-tile__value">{compact(report.totals.output)}</div></div>
                  <div className="us-tile"><div className="us-tile__label">{t('Turns')}</div><div className="us-tile__value">{whole(report.totals.turns)}</div></div>
                  <div className="us-tile"><div className="us-tile__label">{t('Average turn')}</div><div className="us-tile__value">{length(report.totals.durationMs / Math.max(1, report.totals.turns))}</div></div>
                </div>
              </section>

              <section className="us__section">
                <div className="section-label">{t('By provider')}</div>
                <div className="us-rows">
                  {report.byProvider.map((p, pi) => (
                    <div key={p.provider} className="us-row">
                      <span className="us-legend__dot" style={{ background: SERIES[pi % SERIES.length] }} />
                      <span className="us-row__name">{p.provider || t('Unknown provider')}</span>
                      <span className="us-row__meta">{tn('{n} turn', '{n} turns', p.turns)}</span>
                      <span className="us-row__value">{compact(p.total)}</span>
                      <span className="us-row__pct">{Math.round((p.total / Math.max(1, report.totals.total)) * 100)}%</span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="us__section">
                <div className="section-label">{t('By model')}</div>
                <div className="us-rows">
                  {report.byModel.map((m) => (
                    <div key={`${m.provider}|${m.model}`} className="us-row">
                      <span className="us-row__name">{m.model || t('Unknown model')}</span>
                      <span className="us-row__meta">{m.provider ?? ''}</span>
                      <span className="us-row__value">{compact(m.total)}</span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="us__section">
                <div className="section-label">{t('By Bot')}</div>
                <div className="us-rows">
                  {report.byBot.map((b) => (
                    <div key={b.botId} className="us-row">
                      <span className="us-row__name">{b.name ?? t('Deleted Bot')}</span>
                      <span className="us-row__meta">{tn('{n} turn', '{n} turns', b.turns)}</span>
                      <span className="us-row__value">{compact(b.total)}</span>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </main>
  );
}

/** Sidebar entry for the Usage view. */
export function UsageIsland() {
  const t = useT();
  const view = useConfigUI((s) => s.view);
  return (
    <button type="button" className={`sidebar-island${view === 'usage' ? ' is-active' : ''}`} onClick={() => useConfigUI.getState().setView(view === 'usage' ? 'chat' : 'usage')} title={t('Usage')} aria-pressed={view === 'usage'}>
      <span className="sidebar-island__icon"><Glyph name="spark" size={18} /></span>
      <span className="sidebar-island__label">{t('Usage')}</span>
    </button>
  );
}
