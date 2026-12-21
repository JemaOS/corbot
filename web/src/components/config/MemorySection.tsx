import { useEffect, useState } from 'react';
import { configApi, type AccountMemorySettings } from '../../lib/configApi';
import { useT } from '../../i18n';
import { Icon } from '../Icon';
import { Select } from '../Select';
import { Switch } from './ui';

const clampMemories = (n: number) => Math.min(512, Math.max(16, Math.round(n)));

/**
 * "Memory" settings of the account: how many memories each Bot keeps, how often it reviews what it
 * learned, whether it turns what it learns into skills, and whether it learns the sites used when
 * the person drives its browser. Applied to every Bot's Hermes config on save.
 */
export function MemorySection() {
  const t = useT();
  const [mem, setMem] = useState<AccountMemorySettings | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    configApi.accountMemory()
      .then((r) => { if (alive) { setMem(r.memory); setDraft(String(r.memory.maxMemories)); setError(null); } })
      .catch((e) => { if (alive) setError(String((e as Error)?.message ?? e)); });
    return () => { alive = false; };
  }, []);

  const commit = async (patch: Partial<AccountMemorySettings>) => {
    setError(null);
    setSaving(true);
    try {
      const r = await configApi.setAccountMemory(patch);
      setMem(r.memory);
      setDraft(String(r.memory.maxMemories));
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setSaving(false);
    }
  };

  const commitCount = (raw: string) => {
    if (!mem) return;
    const parsed = Number(raw);
    if (!raw.trim() || !Number.isFinite(parsed)) { setDraft(String(mem.maxMemories)); return; }
    const n = clampMemories(parsed);
    setDraft(String(n));
    if (n !== mem.maxMemories) void commit({ maxMemories: n });
  };

  const step = (delta: number) => {
    if (!mem || saving) return;
    const n = clampMemories(mem.maxMemories + delta);
    if (n !== mem.maxMemories) { setDraft(String(n)); void commit({ maxMemories: n }); }
  };

  return (
    <>
      <div className="app-settings__head">
        <h1>{t('Memory')}</h1>
        <p>{t('What each Bot remembers between conversations, and how it learns.')}</p>
      </div>

      <section className="cfg-section">
        <div className="cfg-section__label">{t('Agents')}</div>
        <div className="cfg-card">
          <div className="cfg-row mem-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title mem-row__title">{t('Memories per Bot')}</div>
              <div className="cfg-row__sub mem-row__sub">{t('Number of memories each Bot of this server can keep.')}</div>
            </div>
            <div className="mem-num">
              <input
                type="number" inputMode="numeric" min={16} max={512} step={8}
                value={draft} disabled={!mem || saving} aria-label={t('Memories per Bot')}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={(e) => commitCount(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitCount((e.target as HTMLInputElement).value); (e.target as HTMLInputElement).blur(); } }}
              />
              <span className="mem-num__steps">
                <button type="button" aria-label={t('Increase')} title={t('Increase')} disabled={!mem || saving} onClick={() => step(8)}><Icon name="arrow_up" size={9} opacity={0.7} /></button>
                <button type="button" aria-label={t('Decrease')} title={t('Decrease')} disabled={!mem || saving} onClick={() => step(-8)}><Icon name="arrow_down" size={9} opacity={0.7} /></button>
              </span>
            </div>
          </div>
          <div className="cfg-row mem-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title mem-row__title">{t('Memory review')}</div>
              <div className="cfg-row__sub mem-row__sub">{t('How often each Bot of this server saves durable facts from its conversations in the background.')}</div>
            </div>
            {mem && (
              <Select<number>
                label={t('Memory review')}
                value={mem.reviewTurns}
                className="mem-select"
                disabled={saving}
                onChange={(v) => { if (v !== mem.reviewTurns) void commit({ reviewTurns: v }); }}
                options={[
                  ...[5, 10, 20, 50].map((n) => ({ value: n, label: t('Every {n} turns', { n }) })),
                  { value: 0, label: t('Never') },
                ]}
              />
            )}
          </div>
        </div>
      </section>

      <section className="cfg-section">
        <div className="cfg-section__label">{t('Learning')}</div>
        <div className="cfg-card">
          <div className="cfg-row mem-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title mem-row__title">{t('Learning skills')}</div>
              <div className="cfg-row__sub mem-row__sub">{t('Whether each Bot of this server saves what it learns as skills.')}</div>
            </div>
            {mem && (
              <Select<AccountMemorySettings['skillLearning']>
                label={t('Learning skills')}
                value={mem.skillLearning}
                className="mem-select"
                disabled={saving}
                onChange={(v) => { if (v !== mem.skillLearning) void commit({ skillLearning: v }); }}
                options={[
                  { value: 'auto', label: t('Automatic') },
                  { value: 'manual', label: t('Manual') },
                  { value: 'off', label: t('Off') },
                ]}
              />
            )}
          </div>
          <div className="cfg-row mem-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title mem-row__title">{t('Learn from my browsing')}</div>
              <div className="cfg-row__sub mem-row__sub">{t("When you control a Bot's browser, the Bot learns how the sites work from the pages and buttons you use. Text you type is never kept.")}</div>
            </div>
            {mem && (
              <Switch
                on={mem.learnNavigation}
                disabled={saving}
                label={t('Learn from my browsing')}
                onChange={(v) => void commit({ learnNavigation: v })}
              />
            )}
          </div>
        </div>
      </section>

      {error && <div className="cfg-error">{error}</div>}
    </>
  );
}
