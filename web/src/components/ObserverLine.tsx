import { useEffect, useMemo, useRef, useState } from 'react';
import type { EngineInfo } from '@shared/types';
import { configApi } from '../lib/configApi';
import { useLang, useT } from '../i18n';
import { useStore } from '../store';
import { Icon } from './Icon';
import { Select } from './Select';
import { Switch } from './config/ui';

/** One empty list, so a selector never hands React a new array on every render. */
const NO_LINES: { text: string; at: number; error?: boolean }[] = [];

/**
 * The observer, as one line above what you type: the last thing the observer said about your Bot.
 * Clicking the line opens a small card with the last sentences, the On/Off switch and the model.
 * It never takes a column of its own and never covers the panel on the right.
 */
export function ObserverLine({ botId }: { botId: string }) {
  const t = useT();
  const byBot = useStore((s) => s.observer);
  const on = useStore((s) => s.observerOn[botId] ?? false);
  const lines = useMemo(() => byBot[botId] ?? NO_LINES, [byBot, botId]);
  const [open, setOpen] = useState(false);
  const [engine, setEngine] = useState<EngineInfo | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const lang = useLang((s) => s.lang);

  // The observer writes in the language of the app: it is told again whenever that changes.
  useEffect(() => { configApi.setObserver(botId, { lang }).catch(() => {}); }, [botId, lang]);

  // The switch in the header changes the state; this reads it once per Bot.
  useEffect(() => {
    configApi.observer(botId)
      .then((c) => { useStore.setState((s) => ({ observerOn: { ...s.observerOn, [botId]: c.enabled } })); setModel(c.model); })
      .catch(() => {});
  }, [botId]);

  useEffect(() => {
    if (!open) return;
    configApi.engine(botId).then((r) => setEngine(r.engine)).catch(() => setEngine(null));
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open, botId]);

  const save = async (p: { enabled?: boolean; model?: string | null }) => {
    try {
      const c = await configApi.setObserver(botId, p);
      useStore.setState((s) => ({ observerOn: { ...s.observerOn, [botId]: c.enabled } }));
      setModel(c.model);
    } catch { /* it stays as it was */ }
  };

  const options = useMemo(() => {
    const out: { value: string; label: string; group?: string }[] = [];
    for (const p of engine?.providers ?? []) {
      if (!p.connected) continue;
      for (const m of p.models) out.push({ value: m, label: m, group: p.name });
    }
    const current = model ?? engine?.model ?? '';
    if (current && !out.some((o) => o.value === current)) out.unshift({ value: current, label: current });
    return out;
  }, [engine, model]);

  if (!on) return null;
  const last = lines[lines.length - 1];
  const say = (l?: { text: string; error?: boolean }) => (l ? (l.error ? `${t('The observer could not answer.')} ${l.text.replace(/^Observer unavailable:\s*/i, '')}` : l.text) : t('The observer will explain here what the Bot is doing.'));

  return (
    <div className="observer" ref={box}>
      {open && (
        <div className="observer__card" role="dialog" aria-label={t('Observer')}>
          <div className="observer__head">
            <span className="observer__title">{t('Observer')}</span>
            <Switch on={on} onChange={(v) => save({ enabled: v })} label={t('Observer')} />
            <button type="button" className="modal__close" onClick={() => setOpen(false)} aria-label={t('Close')}>
              <Icon name="close" size={13} opacity={0.68} />
            </button>
          </div>
          <div className="observer__hint">{t('The observer follows the Bot and tells you in one sentence what it is doing. It never interferes.')}</div>
          <div className="observer__list">
            {!lines.length ? <div className="observer__empty">{t('The observer will explain here what the Bot is doing.')}</div> : lines.slice(-20).map((l, i) => (
              <div key={`${l.at}-${i}`} className={`observer__line${l.error ? ' is-error' : ''}`}>
                {say(l)}
                <span className="observer__time">{new Date(l.at).toLocaleTimeString()}</span>
              </div>
            ))}
          </div>
          <div className="observer__foot">
            <Select label={t('Model')} value={model ?? engine?.model ?? ''} options={options} onChange={(v) => save({ model: v })} />
          </div>
        </div>
      )}
      <button type="button" className="observer__bar" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <Icon name="eye" size={13} opacity={0.75} />
        <span className="observer__bar-text">{say(last)}</span>
      </button>
    </div>
  );
}
