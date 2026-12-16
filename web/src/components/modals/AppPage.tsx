import { useEffect, useState } from 'react';
import type { Toolkit } from '@shared/types';
import { api, openPopup } from '../../lib/api';
import { useT } from '../../i18n';
import { Icon } from '../Icon';
import { ToolkitLogo } from '../ToolkitLogo';

/** One connected app: what it is, whether it is connected, which Bots may use it, what was always allowed. */
export function AppPage({ slug, onClose, onChanged }: { slug: string; onClose: () => void; onChanged: () => void }) {
  const t = useT();
  const [data, setData] = useState<{ app: Toolkit; bots: { id: string; name: string; allowed: boolean }[]; policies: { tool: string; mode: string }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState('');
  const load = () => api.app(slug).then(setData).catch((e) => setError((e as Error).message));
  useEffect(() => { load(); }, [slug]);

  const connect = async () => {
    setBusy(true); setError(null);
    const popup = openPopup('about:blank');
    try { const { redirectUrl } = await api.connect(slug); if (popup) popup.location.href = redirectUrl; else window.open(redirectUrl, '_blank'); } catch (e) { popup?.close(); setError((e as Error).message); }
    setBusy(false);
  };
  const toggle = async (botId: string, allowed: boolean) => { await api.setAppAccess(slug, botId, allowed).catch((e) => setError((e as Error).message)); load(); };
  /** Connect with an API key the person types: kept in the Vault, Composio gets a connected account with it. */
  const connectKey = async () => {
    setBusy(true); setError(null);
    try {
      const allowed = (data?.bots ?? []).filter((b) => b.allowed).map((b) => b.id);
      await api.connectAppKey(slug, key.trim(), allowed);
      setKey(''); onChanged(); load();
    } catch (e) { setError((e as Error).message || t('Couldn’t start the connection')); }
    setBusy(false);
  };

  if (!data) return <div className="apps-empty">{error ?? t('Loading…')}</div>;
  const app = data.app;
  return (
    <div className="app-page">
      <button type="button" className="link-btn link-btn--small" onClick={onClose}>← {t('All apps')}</button>
      <div className="app-page__head">
        <ToolkitLogo name={app.name} logo={app.logo} size={56} />
        <div className="app-page__titles">
          <div className="app-page__name">{app.name}</div>
          {app.description && <div className="app-page__desc">{app.description}</div>}
          {app.categories.length > 0 && <div className="app-page__cats">{app.categories.join(' · ')}</div>}
        </div>
        {app.connected ? (
          <button type="button" className="app-row__connected" onClick={async () => { await api.disconnect(slug); onChanged(); load(); }}><Icon name="check" size={12} opacity={0.56} />{t('Connected')}</button>
        ) : app.noAuth ? (
          <span className="app-row__connected is-static">{t('Built in')}</span>
        ) : app.apiKey ? (
          <div className="app-page__connect">
            <input type="password" className="text-input" value={key} onChange={(e) => setKey(e.target.value)} placeholder={t('Paste the API key of {app}', { app: app.name })} aria-label={t('API key')} autoComplete="off" />
            <button type="button" className="app-row__connect" onClick={connectKey} disabled={busy || !key.trim()}>{busy ? t('Opening…') : t('Connect')}</button>
            {app.oauth && <button type="button" className="link-btn link-btn--small" onClick={connect}>{t('Or sign in with {app}', { app: app.name })}</button>}
            <div className="app-row__hint">{t('Kept encrypted in your Vault.')}</div>
          </div>
        ) : (
          <button type="button" className="app-row__connect" onClick={connect} disabled={busy}>{busy ? t('Opening…') : t('Connect')}</button>
        )}
      </div>
      {error && <div className="card__error">{error}</div>}

      <section className="cfg-section">
        <div className="cfg-section__label">{t('Which Bots may use it')}</div>
        {app.connected ? (
          <>
            <div className="cfg-row__sub">{t('Everything is allowed until you close it to a Bot.')}</div>
            {data.bots.map((b) => (
              <label key={b.id} className="cfg-row app-page__bot">
                <span className="cfg-row__text"><span className="cfg-row__title">{b.name}</span></span>
                <input type="checkbox" checked={b.allowed} onChange={(e) => toggle(b.id, e.target.checked)} />
              </label>
            ))}
          </>
        ) : (
          <div className="cfg-row__sub">{t('Connect the app first: once it is connected you choose which Bots may use it.')}</div>
        )}
      </section>

      {data.policies.length > 0 && (
        <section className="cfg-section">
          <div className="cfg-section__label">{t('Always allowed')}</div>
          {data.policies.map((p) => (
            <div key={p.tool} className="cfg-row">
              <div className="cfg-row__text"><div className="cfg-row__title">{p.tool}</div><div className="cfg-row__sub">{p.mode}</div></div>
              <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => api.resetPolicy(p.tool).then(() => load())}>{t('Ask again')}</button>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
