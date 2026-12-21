import { useEffect, useRef, useState } from 'react';
import { configApi, type ProviderLoginState } from '../../lib/configApi';
import { useT } from '../../i18n';
import { Icon } from '../Icon';
import { Modal } from './Modal';

/**
 * Signing in to a provider's subscription (Claude, ChatGPT, Grok…) in a modal of the app, without a
 * Bot's screen: the server runs Hermes' own sign-in, this modal shows its page (and device code when
 * there is one), lets the person paste whatever Hermes asks back, and closes once the tokens are in
 * place for every Bot of the account.
 */
export function ProviderLoginModal({ provider, name, onClose, onDone }: { provider: string; name: string; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const [state, setState] = useState<ProviderLoginState | null>(null);
  const [id, setId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const done = useRef(false);
  const closed = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    let alive = true;
    configApi.accountLogin(provider)
      .then((r) => { if (alive) setId(r.id); })
      .catch((e) => { if (alive) setError((e as Error).message || t('The sign-in did not start.')); });
    return () => { alive = false; };
  }, [provider, t]);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    const poll = () => {
      configApi.accountLoginState(id)
        .then((s) => {
          if (!alive) return;
          setState(s);
          if (s.status === 'success' && !done.current) {
            done.current = true;
            onDoneRef.current();
            setTimeout(() => { if (alive && !closed.current) onCloseRef.current(); }, 900);
          }
        })
        .catch(() => { /* a poll miss: the next one will tell */ });
    };
    poll();
    const timer = setInterval(poll, 800);
    return () => { alive = false; clearInterval(timer); };
  }, [id]);

  const close = () => {
    if (closed.current) return;
    closed.current = true;
    if (id && state && (state.status === 'starting' || state.status === 'waiting')) {
      configApi.accountLoginCancel(id).catch(() => {});
    }
    onClose();
  };

  const send = () => {
    const text = input.trim();
    if (!id || !text || sending) return;
    setSending(true);
    configApi.accountLoginInput(id, text).then(() => setInput('')).catch(() => {}).finally(() => setSending(false));
  };

  const waiting = !state || state.status === 'starting' || state.status === 'waiting';
  const logTail = state?.log ? state.log.trim().slice(-1200) : '';

  return (
    <Modal onClose={close} className="login-modal" label={t('Sign in to {name}', { name })}>
      <div className="modal__header">
        <div className="modal__title">{t('Sign in to {name}', { name })}</div>
        <button type="button" className="modal__close" onClick={close} aria-label={t('Close')}><Icon name="close" size={14} opacity={0.68} /></button>
      </div>
      <div className="login-body">
        {error && <div className="voice-error" role="alert">{error}</div>}
        {!state && !error && (
          <div className="login-wait"><span className="login-spin" aria-hidden />{t('Starting the sign-in…')}</div>
        )}
        {state && waiting && (
          <>
            {state.code && (
              <div className="login-code">
                <div className="login-code__label">{t('Copy this code and paste it on the sign-in page:')}</div>
                <code className="login-code__value">{state.code}</code>
              </div>
            )}
            {state.url && (
              <a className="btn btn--primary btn--sm login-open" href={state.url} target="_blank" rel="noreferrer noopener">{t('Open the sign-in page')}</a>
            )}
            {state.url && <div className="login-url">{state.url}</div>}
            <div className="login-wait"><span className="login-spin" aria-hidden />{t('Waiting for you to approve in the browser…')}</div>
            <div className="login-input">
              <label htmlFor="provider-login-input">{t('If the page gives you a code to paste, put it here:')}</label>
              <div className="login-input__row">
                <input
                  id="provider-login-input"
                  className="text-input"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } }}
                  placeholder={t('Paste the code')}
                  autoComplete="off"
                />
                <button type="button" className="btn btn--primary btn--sm" disabled={!input.trim() || sending} onClick={send}>{t('Send')}</button>
              </div>
            </div>
            {logTail && <pre className="login-log" aria-label={t('Sign-in messages')}>{logTail}</pre>}
          </>
        )}
        {state && state.status === 'success' && (
          <div className="login-ok"><Icon name="check" size={16} opacity={0.8} /> {t('{name} is connected. Every Bot can use it now.', { name })}</div>
        )}
        {state && state.status === 'error' && (
          <div className="voice-error" role="alert">{state.error || t('The sign-in did not finish.')}</div>
        )}
        {state && state.status === 'cancelled' && <div className="cfg-field__hint">{t('Sign-in cancelled.')}</div>}
      </div>
      <div className="modal__footer">
        <button type="button" className="btn btn--secondary btn--sm" onClick={close}>{state?.status === 'success' ? t('Close') : t('Cancel')}</button>
      </div>
    </Modal>
  );
}
