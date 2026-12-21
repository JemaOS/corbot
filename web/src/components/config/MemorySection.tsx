import { useEffect, useState } from 'react';
import { configApi, type AccountMemorySettings } from '../../lib/configApi';
import { useT } from '../../i18n';
import { Select } from '../Select';
import { Switch } from './ui';

const MEMORY_COUNTS = [64, 128, 256, 512];

/**
 * "Memory" settings of the account: how many memories each Bot keeps, how often it reviews what it
 * learned, whether it turns what it learns into skills, and whether it learns the sites used when
 * the person drives its browser. Applied to every Bot's Hermes config on save.
 */
export function MemorySection() {
  const t = useT();
  const [mem, setMem] = useState<AccountMemorySettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    configApi.accountMemory()
      .then((r) => { if (alive) { setMem(r.memory); setError(null); } })
      .catch((e) => { if (alive) setError(String((e as Error)?.message ?? e)); });
    return () => { alive = false; };
  }, []);

  const commit = async (patch: Partial<AccountMemorySettings>) => {
    setError(null);
    setSaving(true);
    try {
      const r = await configApi.setAccountMemory(patch);
      setMem(r.memory);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setSaving(false);
    }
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
            {mem && (
              <Select<number>
                label={t('Memories per Bot')}
                value={mem.maxMemories}
                className="mem-select"
                disabled={saving}
                onChange={(v) => { if (v !== mem.maxMemories) void commit({ maxMemories: v }); }}
                options={MEMORY_COUNTS.map((n) => ({ value: n, label: String(n) }))}
              />
            )}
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
