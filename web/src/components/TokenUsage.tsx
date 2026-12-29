import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { locale, tn, useT } from '../i18n';
import { Icon } from './Icon';
import { Modal } from './modals/Modal';
import '../styles/token-usage.css';

const short = (n: number) => new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n);
const whole = (n: number) => new Intl.NumberFormat(locale()).format(n);
const pct = (n: number) => `${new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(n)} %`;
const tps = (n: number) => `${new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(n)} t/s`;

/** The tokens spent in the open conversation; click for the per-gateway and per-model breakdown. */
export function TokenUsage({ botId, generation, running }: { botId: string; generation?: number; running?: boolean }) {
  const t = useT();
  const usage = useStore((s) => s.usage[botId]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!generation) return;
    const load = () => { void useStore.getState().loadUsage(botId, generation).catch(() => {}); };
    load();
    if (running) return;
    // A turn that just ended may still be recording its usage: fetch once more.
    const timer = setTimeout(load, 700);
    return () => clearTimeout(timer);
  }, [botId, generation, running]);

  const shown = usage && (!generation || usage.conversation === generation) ? usage : null;
  if (!shown || (!shown.total && !shown.turns)) return null;

  return (
    <>
      <button
        type="button"
        className="token-pill"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={t('Token usage')}
        title={t('Token usage')}
      >
        <span className="token-pill__item">↑{short(shown.input)}</span>
        <span className="token-pill__item token-pill__cache">↑cache {short(shown.cacheRead)}</span>
        <span className="token-pill__item">↓{short(shown.output)}</span>
        {shown.tokensPerSecond > 0 && <span className="token-pill__speed">{tps(shown.tokensPerSecond)}</span>}
      </button>
      {open && (
        <Modal onClose={() => setOpen(false)} className="token-usage-modal" label={t('Token usage')}>
          <div className="modal__header">
            <div className="modal__title">{t('Token usage')}</div>
            <button type="button" className="modal__close" onClick={() => setOpen(false)} aria-label={t('Close')}>
              <Icon name="close" size={14} opacity={0.68} />
            </button>
          </div>
          <div className="tk-body">
            <div className="tk-summary">
              <div className="tk-summary__head">
                <span className="tk-summary__title">{t('This conversation')}</span>
                <span className="tk-summary__meta">{tn('{n} turn', '{n} turns', shown.turns)} · {tn('{n} step', '{n} steps', shown.steps)}</span>
              </div>
              <div className="tk-summary__stats">
                <span>{t('In')} <b>{whole(shown.input)}</b></span>
                <span>{t('Out')} <b>{whole(shown.output)}</b></span>
                <span>{t('Reason')} <b>{whole(shown.reasoning)}</b></span>
                <span>{t('Cache R')} <b>{whole(shown.cacheRead)}</b></span>
                <span>{t('Cache W')} <b>{whole(shown.cacheWrite)}</b></span>
                <span>{t('Hit Rate')} <b>{pct(shown.hitRate)}</b></span>
              </div>
            </div>
            {shown.groups.map((g) => (
              <section className="tk-group" key={g.provider ?? 'unknown'}>
                <div className="tk-group__head">
                  <span className="tk-group__name">{g.gateway || t('Unknown provider')}</span>
                  <span className="tk-group__meta">{tn('{n} step', '{n} steps', g.steps)}</span>
                </div>
                {g.models.map((m) => (
                  <article className="tk-model" key={`${m.provider ?? ''}|${m.model}`}>
                    <div className="tk-model__head">
                      <span className="tk-model__name">{m.model || t('Unknown model')}</span>
                      <span className="tk-model__steps">{tn('{n} step', '{n} steps', m.steps)}</span>
                    </div>
                    <div className="tk-model__line">
                      <span>{t('In')} {whole(m.input)}</span>
                      <span>{t('Out')} {whole(m.output)}</span>
                      <span>{t('Reason')} {whole(m.reasoning)}</span>
                    </div>
                    <div className="tk-model__line">
                      <span>{t('Cache R')} {whole(m.cacheRead)}</span>
                      <span>{t('Cache W')} {whole(m.cacheWrite)}</span>
                      <span>{t('Hit Rate')} {pct(m.hitRate)}</span>
                    </div>
                    {m.tokensPerSecond > 0 && <div className="tk-model__speed">{tps(m.tokensPerSecond)}</div>}
                  </article>
                ))}
              </section>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}
