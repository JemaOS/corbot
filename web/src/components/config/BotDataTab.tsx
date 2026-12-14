import { useRef, useState } from 'react';
import type { Bot } from '@shared/types';
import { configApi } from '../../lib/configApi';
import { useT } from '../../i18n';
import { useStore } from '../../store';

/**
 * What a person can do with a Bot's data: keep a backup of everything it is and has, restore one,
 * hand what it knows to another Bot, and empty its library.
 */
export function BotDataTab({ bot }: { bot: Bot }) {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const others = bots.filter((b) => b.id !== bot.id && !b.shared);
  const [toBotId, setToBotId] = useState(others[0]?.id ?? '');
  const [skills, setSkills] = useState(true);
  const [memories, setMemories] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const transfer = async () => {
    setBusy(true); setResult(null);
    try {
      const r = await configApi.transfer(bot.id, { toBotId, skills, memories });
      setResult(t('{n} skills and {m} memories added.', { n: r.skills, m: r.memories }));
    } catch (e) { setResult((e as Error).message); }
    finally { setBusy(false); }
  };

  const restore = async (file: File) => {
    setBusy(true); setResult(null);
    try {
      const r = await configApi.importBackup(file);
      await useStore.getState().loadBots();
      setResult(t('Backup restored as {name}.', { name: r.bot.name }));
    } catch (e) { setResult((e as Error).message); }
    finally { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  };

  const reset = async () => {
    setBusy(true); setResult(null);
    try {
      const r = await configApi.resetLibrary(bot.id);
      setConfirmReset(false);
      setResult(t('{n} files deleted.', { n: r.files }));
    } catch (e) { setResult((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <>
      <section className="cfg-section">
        <div className="cfg-section__label">{t('Backup')}</div>
        <div className="cfg-card">
          <div className="cfg-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title">{t('Download a backup')}</div>
              <div className="cfg-row__sub">{t('Everything this Bot is and has, in one file: its settings, skills, memories, conversations, tasks, routines and library files.')}</div>
            </div>
            <a className="cfg-btn cfg-btn--secondary" href={`/api/bots/${bot.id}/export`} download>{t('Download a backup')}</a>
          </div>
          <div className="cfg-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title">{t('Restore a backup')}</div>
              <div className="cfg-row__sub">{t('A backup file becomes a new Bot, with everything it had.')}</div>
            </div>
            <label className="cfg-btn cfg-btn--secondary">
              {t('Restore a backup')}
              <input ref={fileRef} type="file" accept=".zip,application/zip" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void restore(f); }} />
            </label>
          </div>
        </div>
      </section>

      <section className="cfg-section">
        <div className="cfg-section__label">{t('Transfer to another Bot')}</div>
        <div className="cfg-card">
          <div className="cfg-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title">{t('Transfer to another Bot')}</div>
              <div className="cfg-row__sub">{t('Nothing is replaced: what the other Bot already has is kept, and what it has word for word is skipped.')}</div>
            </div>
          </div>
          <div className="cfg-row">
            <select className="text-input" value={toBotId} onChange={(e) => setToBotId(e.target.value)} aria-label={t('Choose a Bot')}>
              {others.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
            <label className="cfg-check"><input type="checkbox" checked={skills} onChange={(e) => setSkills(e.target.checked)} /> {t('Skills')}</label>
            <label className="cfg-check"><input type="checkbox" checked={memories} onChange={(e) => setMemories(e.target.checked)} /> {t('Memories')}</label>
            <button type="button" className="cfg-btn cfg-btn--primary" onClick={transfer} disabled={busy || !toBotId || (!skills && !memories)}>{t('Transfer')}</button>
          </div>
        </div>
      </section>

      <section className="cfg-section">
        <div className="cfg-section__label">{t('Library')}</div>
        <div className="cfg-card">
          <div className="cfg-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title">{t('Empty the library')}</div>
              <div className="cfg-row__sub">{t('Deletes every file and folder this Bot saved. This cannot be undone.')}</div>
            </div>
            {confirmReset ? (
              <>
                <button type="button" className="cfg-btn cfg-btn--danger" onClick={reset} disabled={busy}>{t('Delete')}</button>
                <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setConfirmReset(false)}>{t('Cancel')}</button>
              </>
            ) : (
              <button type="button" className="cfg-btn cfg-btn--ghost-danger" onClick={() => setConfirmReset(true)}>{t('Empty the library')}</button>
            )}
          </div>
        </div>
      </section>

      {result && <div className="cfg-hint">{result}</div>}
    </>
  );
}
