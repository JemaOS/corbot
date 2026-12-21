import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './Icon';
import { Modal } from './modals/Modal';
import { BotAvatar } from '../avatar/BotAvatar';
import { api } from '../lib/api';
import { useT } from '../i18n';
import { useStore } from '../store';
import { LanguagePicker } from './LanguagePicker';
import { GuestSignIn } from './GuestSignIn';
import { clearClientView, clientViewToken } from '../lib/clientView';

export function SignIn() {
  const t = useT();
  const devLogin = useStore((s) => s.devLogin);
  const googleLogin = useStore((s) => s.googleLogin);
  const checkAuth = useStore((s) => s.checkAuth);
  const [email, setEmail] = useState(() => new URLSearchParams(location.search).get('email') ?? '');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(() => (new URLSearchParams(location.search).get('login') === 'failed' ? t('Sign-in didn’t finish. Try again.') : null));
  type Account = { id: string; name: string; email: string; project: string; kind: 'client' | 'personal' | null; owner?: boolean };
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const accWrap = useRef<HTMLDivElement>(null);
  const [toDelete, setToDelete] = useState<Account | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadAccounts = () => api.accounts().then((r) => setAccounts(r.accounts ?? [])).catch(() => undefined);
  useEffect(() => {
    // The sign-in screen is never a client view: a tab that still carries one drops it first.
    if (clientViewToken()) void clearClientView();
    if (!devLogin) return;
    let alive = true;
    api.accounts().then((r) => { if (alive) setAccounts(r.accounts ?? []); }).catch(() => undefined);
    return () => { alive = false; };
  }, [devLogin]);

  // Clicking anywhere outside the button and its panel puts the account list away; Escape does too.
  useEffect(() => {
    if (!accountsOpen || toDelete) return;
    const down = (e: PointerEvent) => { if (accWrap.current && !accWrap.current.contains(e.target as Node)) setAccountsOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setAccountsOpen(false); };
    document.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key); };
  }, [accountsOpen, toDelete]);

  const shownAccounts = useMemo(() => {
    const w = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!w.length) return accounts;
    return accounts.filter((a) => w.every((x) => `${a.name} ${a.email} ${a.project}`.toLowerCase().includes(x)));
  }, [accounts, query]);

  /** After a sign-in request: confirm the account is really signed in, otherwise say so and unlock the buttons. */
  const confirmSignedIn = async () => {
    await checkAuth();
    if (!useStore.getState().user) { setError(t('Sign-in didn’t finish. Try again.')); setBusy(false); }
  };

  const pickAccount = async (id: string) => {
    if (!id || busy) return;
    setBusy(true); setError(null);
    try { await api.devAccount(id); await confirmSignedIn(); } catch (err) { setError((err as Error).message); setBusy(false); }
  };

  const deleteAccount = async () => {
    if (!toDelete || deleting) return;
    setDeleting(true); setError(null);
    try {
      await api.deleteClientAccount(toDelete.id);
      setToDelete(null);
      await loadAccounts();
    } catch (err) { setError((err as Error).message); }
    finally { setDeleting(false); }
  };

  const initial = (name: string) => (name.trim().split(/\s+/).map((x) => x[0]).slice(0, 2).join('') || '?').toUpperCase();

  const dev = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.includes('@')) { setError(t('Enter an email address')); return; }
    setBusy(true); setError(null);
    try { await api.devLogin(email.trim(), name.trim() || undefined); await confirmSignedIn(); } catch (err) { setError((err as Error).message); setBusy(false); }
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
        {devLogin && (
          <div className="signin__accounts" ref={accWrap}>
            <button type="button" className={`signin__acc-toggle${accountsOpen ? ' is-open' : ''}`} onClick={() => setAccountsOpen((v) => !v)} aria-expanded={accountsOpen} aria-controls="signin-accounts">
              <span>{accountsOpen ? t('My accounts') : t('Sign in to an existing account')}</span>
              <Icon name="chev_down" size={11} opacity={0.62} />
            </button>
            {accountsOpen && (
            <div className="signin__panel" id="signin-accounts">
            {error && <div className="card__error signin__error signin__error--inline" role="alert">{error}</div>}
            <div className="signin__section-head">
              <span>{t('My accounts')}{accounts.length > 0 ? ` · ${accounts.length}` : ''}</span>
              {accounts.length > 6 && (
                <span className="signin__search">
                  <Icon name="search" size={13} opacity={0.55} />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Search')} aria-label={t('Search')} autoComplete="off" />
                </span>
              )}
            </div>
            <div className="signin__acc-list" role="list">
              {shownAccounts.map((a) => (
                <div key={a.id} className="signin__acc" role="listitem">
                  <button type="button" className="signin__acc-main" disabled={busy} onClick={() => void pickAccount(a.id)}>
                    <span className={`signin__acc-avatar${a.kind === 'personal' ? ' is-personal' : ''}`} aria-hidden>{initial(a.name)}</span>
                    <span className="signin__acc-text">
                      <span className="signin__acc-name">{a.name}</span>
                      <span className="signin__acc-mail">{a.email}</span>
                    </span>
                    <span className="signin__acc-go">{busy ? t('Signing in…') : t('Sign in')}</span>
                  </button>
                  {!a.owner && (
                    <button type="button" className="signin__acc-del" disabled={busy} onClick={() => setToDelete(a)} aria-label={t('Delete {name}', { name: a.name })} title={t('Delete')}>
                      <Icon name="trash" size={14} opacity={0.75} />
                    </button>
                  )}
                </div>
              ))}
              {shownAccounts.length === 0 && accounts.length > 0 && <div className="signin__acc-empty">{t('No account matches.')}</div>}
              {accounts.length === 0 && <div className="signin__acc-empty">{t('No account yet. Create a client or personal project below.')}</div>}
            </div>
            <button type="button" className={`signin__new${creating ? ' is-open' : ''}`} onClick={() => setCreating(!creating)} aria-expanded={creating}>
              <Icon name={creating ? 'chev_down' : 'plus'} size={13} opacity={0.7} /> {creating ? t('Create a client or personal project') : t('New account')}
            </button>
            {creating && (
              <form className="signin__dev signin__dev--new" onSubmit={dev}>
                <p className="signin__new-hint">{t('Your email opens your space: a client project, or a personal one.')}</p>
                <input className="text-input" type="email" placeholder={t('Email')} value={email} onChange={(e) => setEmail(e.target.value)} aria-label={t('Email')} />
                <input className="text-input" placeholder={t('Name (optional)')} value={name} onChange={(e) => setName(e.target.value)} aria-label={t('Name')} />
                <button type="submit" className="btn btn--primary" disabled={busy}>{busy ? t('Signing in…') : t('Continue with email')}</button>
              </form>
            )}
            </div>
            )}
          </div>
        )}
        <GuestSignIn />
        <a className="signin__tour" href="/visite">{t('Take the guided tour')}</a>
        {error && <div className="card__error signin__error">{error}</div>}
        <p className="signin__foot">{t('Your team. Their own computers.')}</p>
      </div>
      {toDelete && (
        <Modal onClose={() => !deleting && setToDelete(null)} className="wipe-modal" label={t('Delete {name}', { name: toDelete.name })}>
          <div className="modal__header">
            <div className="modal__title">{t('Delete {name} completely', { name: toDelete.name })}</div>
            <button type="button" className="modal__close" onClick={() => setToDelete(null)} aria-label={t('Close')}><Icon name="close" size={14} opacity={0.68} /></button>
          </div>
          <div className="wipe">
            <div className="wipe__intro">{t('Deleting {name} erases, for good:', { name: toDelete.name })}</div>
            <ul className="wipe__list">
              <li>{t('their account ({email}) and every way to sign in to it;', { email: toDelete.email })}</li>
              <li>{t('their project and all its Bots, with their conversations, files and library;')}</li>
              <li>{t('what their Bots remember: memories, skills, routines and tasks;')}</li>
              <li>{t('their Bots’ computers, screens, browser profiles and connected apps.')}</li>
            </ul>
            <div className="wipe__warning">{t('This cannot be undone. The person will have to start from scratch with a new account if they come back.')}</div>
            <div className="modal__footer">
              <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setToDelete(null)} disabled={deleting}>{t('Cancel')}</button>
              <button type="button" className="cfg-btn cfg-btn--danger" onClick={() => void deleteAccount()} disabled={deleting}>{deleting ? t('Deleting…') : t('Yes, delete completely')}</button>
            </div>
          </div>
        </Modal>
      )}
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
