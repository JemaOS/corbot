import { useEffect, useState } from 'react';
import { useT } from '../i18n';
import { useStore } from '../store';

/**
 * Says when the app has lost the server, instead of leaving a person to guess. The usual guess is
 * "it froze", and the usual fix is to close the app and open it again.
 *
 * While the connection is down it also asks the server who we are: a lost app password or session
 * then brings its own screen back on its own.
 */
export function ConnectionBanner() {
  const t = useT();
  const connected = useStore((s) => s.sseConnected);
  const [lost, setLost] = useState(false);

  useEffect(() => {
    if (connected) { setLost(false); return; }
    // A short gap is normal (the server restarts, the network blinks): wait before saying anything.
    const timer = setTimeout(() => setLost(true), 3000);
    return () => clearTimeout(timer);
  }, [connected]);

  useEffect(() => {
    if (connected) return;
    const timer = setTimeout(() => { void useStore.getState().checkAuth(); }, 4000);
    return () => clearTimeout(timer);
  }, [connected]);

  if (!lost) return null;
  return (
    <div className="conn-banner" role="status">
      <span className="conn-banner__dot" aria-hidden />
      <span>{t('Connection lost')}</span>
      <span className="conn-banner__sub">{t('Reconnecting…')}</span>
      <button type="button" className="link-btn" onClick={() => { void useStore.getState().checkAuth(); }}>{t('Try again')}</button>
    </div>
  );
}
