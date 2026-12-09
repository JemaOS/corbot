import { useEffect, useState } from 'react';
import { configApi } from '../lib/configApi';
import { useT } from '../i18n';
import { useStore } from '../store';

/** After a Bot is deleted: one line with the way back, until the undo window closes. */
export function UndoDelete() {
  const t = useT();
  const deleted = useStore((s) => s.deletedBot);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    if (!deleted) return;
    const timer = setTimeout(() => useStore.getState().set({ deletedBot: null }), Math.max(0, deleted.until - Date.now()));
    return () => clearTimeout(timer);
  }, [deleted]);

  if (!deleted) return null;

  const undo = async () => {
    try {
      const { bot } = await configApi.undeleteBot(deleted.id);
      const st = useStore.getState();
      st.set({ deletedBot: null });
      await st.loadBots();
      st.selectBot(bot.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="undo-bar" role="status">
      <span>{t('{name} was deleted.', { name: deleted.name })}</span>
      {error ? <span className="undo-bar__error">{error}</span> : <button type="button" className="undo-bar__btn" onClick={undo}>{t('Undo')}</button>}
    </div>
  );
}
