import { useState } from 'react';
import { api } from '../lib/api';
import { useT } from '../i18n';
import { useStore } from '../store';

/** While a task is being taught on a Bot's screen: the line that ends it. */
export function TeachBar() {
  const t = useT();
  const teaching = useStore((s) => s.teaching);
  const bots = useStore((s) => s.bots);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (!teaching) return null;
  const bot = bots.find((b) => b.id === teaching.botId);

  const finish = async () => {
    setBusy(true);
    try {
      const r = await api.teachStop(teaching.botId);
      setNote(r.steps ? t('The steps were sent to {name}.', { name: bot?.name ?? '' }) : t('Nothing was shown, so nothing was sent.'));
    } catch (e) {
      setNote((e as Error).message);
    }
    setBusy(false);
    useStore.getState().set({ viewerOpen: false });
    // The line stays long enough to be read, then goes away on its own.
    setTimeout(() => { if (useStore.getState().teaching?.botId === teaching.botId) useStore.getState().set({ teaching: null }); }, 3000);
  };

  return (
    <div className="teach-bar" role="status">
      <span>{note ?? t('Show the task on the screen, then press Finish.')}</span>
      {!note && <button type="button" className="teach-bar__btn" onClick={finish} disabled={busy}>{t('Finish')}</button>}
    </div>
  );
}
