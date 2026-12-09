import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useT } from '../i18n';

type Version = { current: string; latest: string | null; updateAvailable: boolean; heldBack?: boolean; rollout?: number | null; url: string | null; updating: boolean };

/**
 * A strip at the top of the app when a newer Corbot is published: it says which version, links to
 * the release notes, and can run the update from here. It disappears on its own once the app runs
 * the new version.
 */
export function UpdateBanner() {
  const t = useT();
  const [state, setState] = useState<Version | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const v = await api.version();
        if (alive) setState(v);
      } catch { /* not signed in yet, or offline */ }
    };
    poll();
    // While an update runs the app restarts: keep asking, and stop asking once it is on the new version.
    const timer = setInterval(poll, state?.updating ? 5000 : 10 * 60_000);
    return () => { alive = false; clearInterval(timer); };
  }, [state?.updating]);

  if (!state?.updateAvailable && !state?.updating) return null;

  const update = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.update();
      setState((s) => (s ? { ...s, updating: true } : s));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="update-banner" role="status">
      <span className="update-banner__text">
        {state?.updating ? t('Updating Corbot…') : t('Corbot {version} is available', { version: state?.latest ?? '' })}
      </span>
      {error && <span className="update-banner__error">{error}</span>}
      {!state?.updating && (
        <span className="update-banner__actions">
          {state?.url && (
            <a className="link-btn link-btn--small" href={state.url} target="_blank" rel="noreferrer">{t('What’s new')}</a>
          )}
          <button className="btn btn--sm btn--secondary" onClick={update} disabled={busy}>
            {busy ? t('Starting…') : t('Update')}
          </button>
        </span>
      )}
    </div>
  );
}
