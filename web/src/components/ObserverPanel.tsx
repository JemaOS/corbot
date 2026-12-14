import { useEffect, useMemo, useState } from 'react';
import type { EngineInfo } from '@shared/types';
import { configApi } from '../lib/configApi';
import { useT } from '../i18n';
import { useStore } from '../store';
import { Icon } from './Icon';
import { Select } from './Select';
import { Switch } from './config/ui';

/** One empty list, so a selector never hands React a new array on every render. */
const NO_LINES: { text: string; at: number; error?: boolean }[] = [];

/**
 * The observer: a second, tiny agent that watches what the main one does and says it in one sentence.
 * What it says lands here. It can fail (the model is down, the key is wrong): the panel says so in a
 * quiet line, and the agent it watches is never disturbed.
 */
export function ObserverPanel() {
  const t = useT();
  const open = useStore((s) => s.observerOpen);
  const botId = useStore((s) => s.selectedBotId);
  const byBot = useStore((s) => s.observer);
  const lines = useMemo(() => (botId ? byBot[botId] ?? NO_LINES : NO_LINES), [byBot, botId]);
  const [cfg, setCfg] = useState<{ enabled: boolean; model: string | null } | null>(null);
  const [engine, setEngine] = useState<EngineInfo | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !botId) return;
    configApi.observer(botId).then(setCfg).catch(() => setCfg(null));
    configApi.engine(botId).then((r) => setEngine(r.engine)).catch(() => setEngine(null));
  }, [open, botId]);

  const options = useMemo(() => {
    const out: { value: string; label: string; group?: string }[] = [];
    for (const p of engine?.providers ?? []) {
      if (!p.connected) continue;
      for (const m of p.models) out.push({ value: m, label: m, group: p.name });
    }
    const current = cfg?.model ?? engine?.model ?? '';
    if (current && !out.some((o) => o.value === current)) out.unshift({ value: current, label: current });
    return out;
  }, [engine, cfg?.model]);

  if (!open || !botId) return null;

  const save = async (p: { enabled?: boolean; model?: string | null }) => {
    setBusy(true);
    try { setCfg(await configApi.setObserver(botId, p)); }
    catch { /* the switch stays as it was */ }
    finally { setBusy(false); }
  };

  return (
    <aside className="observer-panel" aria-label={t('Observer')}>
      <div className="observer-panel__head">
        <span className="observer-panel__title">{t('Observer')}</span>
        <Switch on={!!cfg?.enabled} onChange={(v) => save({ enabled: v })} label={t('Observer')} disabled={busy || !cfg} />
        <button type="button" className="modal__close" onClick={() => useStore.setState({ observerOpen: false })} aria-label={t('Close')}>
          <Icon name="close" size={14} opacity={0.68} />
        </button>
      </div>

      <div className="observer-panel__body">
        <div className="observer-panel__hint">{t('What this Bot is doing')}</div>
        {!lines.length ? (
          <div className="observer-panel__empty">{t('Nothing to report yet.')}</div>
        ) : lines.map((l, i) => (
          <div key={`${l.at}-${i}`} className={`observer-panel__line${l.error ? ' is-error' : ''}`}>
            {l.error ? t('The observer could not answer.') : l.text}
            <span className="observer-panel__time">{new Date(l.at).toLocaleTimeString()}</span>
          </div>
        ))}
      </div>

      <div className="observer-panel__foot">
        <Select
          label={t('Model')}
          value={cfg?.model ?? engine?.model ?? ''}
          options={options}
          onChange={(v) => save({ model: v })}
          disabled={busy || !cfg}
        />
      </div>
    </aside>
  );
}
