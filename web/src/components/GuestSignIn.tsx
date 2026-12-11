import { useState } from 'react';
import { api } from '../lib/api';
import { useT } from '../i18n';
import { useStore } from '../store';

/**
 * Someone who accepted an invitation and logged out comes back here, with the email or the name they
 * gave then. No password: that is what the invitation was for.
 */
export function GuestSignIn() {
  const t = useT();
  const checkAuth = useStore((s) => s.checkAuth);
  const [who, setWho] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (who.trim().length < 2) return;
    setBusy(true); setError(null);
    try { await api.guestLogin(who.trim()); await checkAuth(); }
    catch { setError(t('No invitation was found for that name or email.')); setBusy(false); }
  };

  return (
    <form className="signin__dev" onSubmit={submit}>
      <div className="signin__divider"><span>{t('You were given a Bot')}</span></div>
      <input className="text-input" placeholder={t('The email or name you gave')} value={who} onChange={(e) => setWho(e.target.value)} aria-label={t('The email or name you gave')} />
      <button type="submit" className="btn btn--secondary" disabled={busy || who.trim().length < 2}>{busy ? t('Signing in…') : t('Come back to it')}</button>
      {error && <div className="card__error signin__error">{error}</div>}
    </form>
  );
}
