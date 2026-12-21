import { useEffect, useState } from 'react';
import { Select } from './Select';
import { BotAvatar } from '../avatar/BotAvatar';
import { api } from '../lib/api';
import { useT } from '../i18n';
import { useStore } from '../store';
import { LanguagePicker } from './LanguagePicker';
import { GuestSignIn } from './GuestSignIn';

export function SignIn() {
  const t = useT();
  const devLogin = useStore((s) => s.devLogin);
  const googleLogin = useStore((s) => s.googleLogin);
  const checkAuth = useStore((s) => s.checkAuth);
  const [email, setEmail] = useState(() => new URLSearchParams(location.search).get('email') ?? '');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(() => (new URLSearchParams(location.search).get('login') === 'failed' ? t('Sign-in didn’t finish. Try again.') : null));
  const [accounts, setAccounts] = useState<{ id: string; name: string; email: string; project: string; kind: 'client' | 'personal' | null }[]>([]);

  useEffect(() => {
    if (!devLogin) return;
    let alive = true;
    api.accounts().then((r) => { if (alive) setAccounts(r.accounts ?? []); }).catch(() => undefined);
    return () => { alive = false; };
  }, [devLogin]);

  const pickAccount = async (id: string) => {
    if (!id || busy) return;
    setBusy(true); setError(null);
    try { await api.devAccount(id); await checkAuth(); } catch (err) { setError((err as Error).message); setBusy(false); }
  };

  const dev = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.includes('@')) { setError(t('Enter an email address')); return; }
    setBusy(true); setError(null);
    try { await api.devLogin(email.trim(), name.trim() || undefined); await checkAuth(); } catch (err) { setError((err as Error).message); setBusy(false); }
  };

  return (
    <div className="signin">
      <div className="signin__lang"><LanguagePicker compact /></div>
      <div className="signin__card">
        <div className="signin__hero">
          <BotAvatar shape="disc" color="black" size={84} />
        </div>
        <h1 className="signin__title">Corbot</h1>
        <p className="signin__sub">{t('AI teammates with their own computers. Hand them a task and they get it done.')}</p>
        {googleLogin && (
          <a className="btn btn--primary signin__google" href="/api/auth/google/start">
            <GoogleG /> {t('Sign in with Google')}
          </a>
        )}
        {devLogin && accounts.length > 0 && (
          <div className="signin__accounts">
            <Select<string>
              label={t('Existing account')}
              value=""
              display={busy ? t('Signing in…') : t('Sign in to an existing account')}
              className="text-input signin__select"
              disabled={busy}
              options={accounts.map((a) => ({ value: a.id, label: a.name, hint: a.email }))}
              onChange={(id) => void pickAccount(id)}
            />
          </div>
        )}
        {devLogin && (
          <form className="signin__dev" onSubmit={dev}>
            <div className="signin__divider"><span>{t('Sign in or create your client / personal project')}</span></div>
            <input className="text-input" type="email" placeholder={t('Email')} value={email} onChange={(e) => setEmail(e.target.value)} aria-label={t('Email')} />
            <input className="text-input" placeholder={t('Name (optional)')} value={name} onChange={(e) => setName(e.target.value)} aria-label={t('Name')} />
            <button type="submit" className="btn btn--secondary" disabled={busy}>{busy ? t('Signing in…') : t('Continue with email')}</button>
          </form>
        )}
        <GuestSignIn />
        <a className="signin__tour" href="/visite">{t('Take the guided tour')}</a>
        {error && <div className="card__error signin__error">{error}</div>}
        <p className="signin__foot">{t('Your team. Their own computers.')}</p>
      </div>
    </div>
  );
}

function GoogleG() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2c-2 1.5-4.5 2.4-7.2 2.4-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}
