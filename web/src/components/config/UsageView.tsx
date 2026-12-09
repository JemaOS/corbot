import { useEffect, useMemo, useState } from 'react';
import { NavButton } from '../NavButton';
import { api, type UsageReport } from '../../lib/api';
import { useConfigUI } from '../../configStore';
import { locale, tn, tx, useT } from '../../i18n';
import { Glyph } from './glyphs';
import '../../styles/config.css';

type Period = 7 | 30 | 90;
type Split = 'model' | 'agent' | 'day';

/** Periods, with their label kept as an English sentence so it is translated like any other. */
const PERIODS: [Period, string][] = [[7, tx('7 days')], [30, tx('30 days')], [90, tx('90 days')]];
const SPLITS: [Split, string][] = [['model', tx('Model')], ['agent', tx('Agent')], ['day', tx('Day')]];

const SERIES = [
  'var(--color-bot-blue)', 'var(--color-bot-pink)', 'var(--color-bot-green)', 'var(--color-bot-orange)',
  'var(--color-bot-purple)', 'var(--color-bot-teal)', 'var(--color-bot-yellow)', 'var(--color-bot-brown)', 'var(--color-bot-gray)',
];

const compact = (n: number) => new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 2 }).format(n);
const whole = (n: number) => new Intl.NumberFormat(locale()).format(n);
const usd = (n: number) => new Intl.NumberFormat(locale(), { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 3 : 2 }).format(n);
const pct = (n: number) => `${new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(n)} %`;
const dayLabel = (d: string) => new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short' }).format(new Date(`${d}T12:00:00Z`));
const stamp = (t: number | null) => (t ? new Intl.DateTimeFormat(locale(), { dateStyle: 'short', timeStyle: 'medium' }).format(new Date(t)) : '—');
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
  const [split, setSplit] = useState<Split>('model');
  const [byDay, setByDay] = useState(false);
  const [about, setAbout] = useState(false);

  useEffect(() => {
    let alive = true;
    setReport(null);
    setError(null);
    api.usage(period)
      .then((r) => { if (alive) setReport(r); })
      .catch((e) => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
  }, [period]);

  const peak = report ? Math.max(0.0001, ...report.daily.totals) : 1;
  const rows = useMemo(() => {
    if (!report) return [];
    const share = (cost: number) => (report.totals.cost > 0 ? (cost / report.totals.cost) * 100 : 0);
    if (split === 'model') return report.byModel.map((m, i) => ({ key: `${m.provider}|${m.model}`, name: m.model || t('Unknown model'), sub: m.provider ?? '', cost: m.cost, share: share(m.cost), tokens: m.total, color: SERIES[i % SERIES.length] }));
    if (split === 'agent') return report.byBot.map((b, i) => ({ key: b.botId, name: b.name ?? t('Removed Bot'), sub: tn('{n} turn', '{n} turns', b.turns), cost: b.cost, share: share(b.cost), tokens: b.total, color: SERIES[i % SERIES.length] }));
    return [...report.byDay].reverse().map((d) => ({ key: d.day, name: dayLabel(d.day), sub: tn('{n} turn', '{n} turns', d.turns), cost: d.cost, share: share(d.cost), tokens: d.total, color: SERIES[0] }));
  }, [report, split, t]);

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
          {error && <div className="card__error">{error}</div>}
          {report === null && !error && <div className="cfg-empty">{t('Loading…')}</div>}
          {report && report.totals.turns === 0 && <div className="cfg-empty">{t('No usage yet.')}</div>}
          {report && report.totals.turns > 0 && (
            <>
              <div className="us__headline">
                <div className="us__big">{usd(report.totals.cost)}</div>
                <div className="us__bigsub">
                  {tn('{n} turn', '{n} turns', report.totals.turns)} · {t('API estimate')} · {report.currency} · {t('last {n} days', { n: report.days })}
                </div>
              </div>

              <section className="us__section us__section--split">
                <div className="us-providers">
                  {report.byProvider.map((p, i) => (
                    <div key={p.provider} className="us-provider">
                      <span className="us-legend__dot" style={{ background: SERIES[i % SERIES.length] }} />
                      <span className="us-provider__body">
                        <span className="us-provider__name">{p.provider || t('Unknown provider')}</span>
                        <span className="us-provider__meta">{pct(report.totals.cost > 0 ? (p.cost / report.totals.cost) * 100 : 0)} {t('of the cost')} · {compact(p.total)} {t('tokens')}</span>
                      </span>
                      <span className="us-provider__cost">{usd(p.cost)}</span>
                    </div>
                  ))}
                </div>
                <div className="us-chartbox">
                  <div className="us-chartbox__head">
                    <span className="section-label">{t('Daily cost')}</span>
                    <button type="button" className="link-btn link-btn--small" onClick={() => setByDay((v) => !v)}>{byDay ? t('See the chart') : t('See by day')}</button>
                  </div>
                  {byDay ? (
                    <div className="us-rows">
                      {[...report.byDay].reverse().map((d) => (
                        <div key={d.day} className="us-row">
                          <span className="us-row__name">{dayLabel(d.day)}</span>
                          <span className="us-row__meta">{tn('{n} turn', '{n} turns', d.turns)}</span>
                          <span className="us-row__value">{usd(d.cost)}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <>
                      <div className="us-chart">
                        {report.daily.days.map((day, i) => (
                          <div key={day} className="us-chart__col" title={`${dayLabel(day)} · ${usd(report.daily.totals[i])}`}>
                            <div className="us-chart__bar" style={{ height: `${Math.max(2, Math.round((report.daily.totals[i] / peak) * 100))}%` }}>
                              {report.daily.providers.map((p, pi) => {
                                const v = report.daily.byProvider[pi][i];
                                return v > 0 ? <span key={p} style={{ flexGrow: v, background: SERIES[pi % SERIES.length] }} /> : null;
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="us-chart__axis">
                        <span>{report.daily.days[0] ? dayLabel(report.daily.days[0]) : ''}</span>
                        <span>{report.daily.days.length > 2 ? dayLabel(report.daily.days[Math.floor(report.daily.days.length / 2)]) : ''}</span>
                        <span>{report.daily.days.length > 1 ? dayLabel(report.daily.days[report.daily.days.length - 1]) : ''}</span>
                      </div>
                    </>
                  )}
                </div>
              </section>

              <section className="us__section">
                <div className="section-label">{t('Totals')}</div>
                <div className="us-tiles">
                  <div className="us-tile"><div className="us-tile__label">{t('Input tokens')}</div><div className="us-tile__value">{compact(report.totals.input)}</div></div>
                  <div className="us-tile"><div className="us-tile__label">{t('Output tokens')}</div><div className="us-tile__value">{compact(report.totals.output)}</div></div>
                  <div className="us-tile"><div className="us-tile__label">{t('Turns')}</div><div className="us-tile__value">{whole(report.totals.turns)}</div></div>
                  <div className="us-tile"><div className="us-tile__label">{t('Average turn')}</div><div className="us-tile__value">{length(report.totals.durationMs / Math.max(1, report.totals.turns))}</div></div>
                  <div className="us-tile"><div className="us-tile__label">{t('Tokens per turn')}</div><div className="us-tile__value">{compact(report.totals.total / Math.max(1, report.totals.turns))}</div></div>
                  <div className="us-tile"><div className="us-tile__label">{t('Cost per turn')}</div><div className="us-tile__value">{usd(report.totals.cost / Math.max(1, report.totals.turns))}</div></div>
                </div>
              </section>

              <section className="us__section">
                <div className="us-split-head">
                  <div className="section-label">{t('Breakdown')}</div>
                  <div className="segmented" role="tablist" aria-label={t('Breakdown')}>
                    {SPLITS.map(([s, label]) => (
                      <button key={s} type="button" role="tab" aria-selected={split === s} className={split === s ? 'is-active' : ''} onClick={() => setSplit(s)}>{t(label)}</button>
                    ))}
                  </div>
                </div>
                <table className="us-table">
                  <thead>
                    <tr>
                      <th>{t(split === 'model' ? 'Model' : split === 'agent' ? 'Agent' : 'Day')}</th>
                      <th className="is-num">{t('Cost')}</th>
                      <th className="is-num">{t('Share')}</th>
                      <th className="is-num">{t('Tokens')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.key}>
                        <td>
                          <span className="us-table__name"><span className="us-legend__dot" style={{ background: r.color }} />{r.name}</span>
                          {r.sub && <span className="us-table__sub">{r.sub}</span>}
                        </td>
                        <td className="is-num">{usd(r.cost)}</td>
                        <td className="is-num">{pct(r.share)}</td>
                        <td className="is-num">{compact(r.tokens)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>

              <footer className="us-foot">
                <span>{t('Collection started {date}', { date: stamp(report.collectedSince) })} · {t('updated {date}', { date: stamp(report.updatedAt) })}</span>
                <button type="button" className="link-btn link-btn--small" onClick={() => setAbout((v) => !v)} aria-expanded={about}>{t('About these estimates')}</button>
                {about && (
                  <p className="us-foot__about">
                    {t('Costs are list prices per million tokens, input and output, as the providers publish them. They are an estimate for a rough idea, not an invoice.')}
                    {report.unknownPriceTurns > 0 && ` ${t('{n} turns used a model with no listed price and are counted at an average price.', { n: report.unknownPriceTurns })}`}
                  </p>
                )}
              </footer>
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
      <span className="sidebar-island__icon"><Glyph name="chart" size={18} /></span>
      <span className="sidebar-island__label">{t('Usage')}</span>
    </button>
  );
}
