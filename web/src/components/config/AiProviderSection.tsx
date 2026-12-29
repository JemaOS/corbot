import { useCallback, useEffect, useMemo, useState } from 'react';
import type { EngineProvider } from '@shared/types';
import { configApi, type AccountAiInfo, type AccountAiOverride } from '../../lib/configApi';
import { isUncensoredModel } from '../../lib/models';
import { tx, useT } from '../../i18n';
import { Select } from '../Select';
import { ProviderLoginModal } from '../modals/ProviderLoginModal';

const SHOWN_WHEN_CLOSED = 8;
const CATEGORY: Record<NonNullable<EngineProvider['category']>, string> = {
  standard: tx('Standard'), mixed: tx('Mixed'), uncensored: tx('Uncensored'), local: tx('Local'),
};
const categoryOf = (p: EngineProvider): NonNullable<EngineProvider['category']> => p.category ?? (p.local ? 'local' : 'standard');

/**
 * Account-wide AI provider: choose the subscription or API key and the model every Bot uses.
 * A Bot can still be given its own provider or model in its Engine settings; those are listed here
 * so they can be sent back to the account's choice.
 */
export function AiProviderSection() {
  const t = useT();
  const [ai, setAi] = useState<AccountAiInfo | null>(null);
  const [providers, setProviders] = useState<EngineProvider[]>([]);
  const [overrides, setOverrides] = useState<AccountAiOverride[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [login, setLogin] = useState<{ id: string; name: string } | null>(null);

  const load = useCallback(() => {
    return configApi.accountAi()
      .then((r) => { setAi(r.ai); setProviders(r.providers); setOverrides(r.overrides); setError(null); })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoaded(true));
  }, []);
  useEffect(() => { void load(); }, [load]);

  const pickModel = async (providerId: string, model: string) => {
    if (!model || busy) return;
    setBusy(providerId); setError(null); setNote(null);
    try {
      const r = await configApi.setAccountAi({ provider: providerId, model });
      setAi(r.ai);
      setNote(t('Saved: every Bot now uses the account’s provider and model.'));
      await load();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(null); }
  };

  const saveKey = async (providerId: string) => {
    const value = key.trim();
    if (!value || busy) return;
    setBusy(providerId); setError(null); setNote(null);
    try {
      const r = await configApi.accountAiKey(providerId, value);
      setProviders(r.providers);
      setKeyFor(null); setKey('');
      setNote(t('Key saved for every Bot.'));
      await load();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(null); }
  };

  const resetOverride = async (botId: string) => {
    setBusy(botId); setError(null);
    try { await configApi.setEngine(botId, { provider: null, model: null }); await load(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(null); }
  };

  const onLoginDone = async (providerId: string) => {
    try {
      const r = await configApi.accountAi();
      setProviders(r.providers); setAi(r.ai); setOverrides(r.overrides);
      const p = r.providers.find((x) => x.id === providerId);
      // First provider connected on an account that had none: make it the account's choice at once.
      if (p?.connected && !r.ai.provider && p.models[0]) {
        const s = await configApi.setAccountAi({ provider: providerId, model: p.models[0] });
        setAi(s.ai);
      }
    } catch { /* the next load shows the result */ }
  };

  const ordered = useMemo(() => providers, [providers]);
  const connected = ordered.filter((p) => p.connected);
  const others = ordered.filter((p) => !p.connected);
  const visibleOthers = showAll ? others : others.slice(0, SHOWN_WHEN_CLOSED);

  const row = (p: EngineProvider) => {
    const isDefault = !!ai?.provider && ai.provider === p.id;
    const category = categoryOf(p);
    const modelOptions = [
      { value: '', label: t('Choose a model…') },
      ...p.models.map((m) => ({ value: m, label: m, hint: isUncensoredModel(m, p) ? t('Uncensored') : undefined })),
    ];
    const chosen = isDefault ? (ai?.model ?? '') : '';
    const chosenUncensored = !!chosen && isUncensoredModel(chosen, p);
    return (
      <div key={p.id} className={`ai-prov${isDefault ? ' is-default' : ''}`}>
        <div className="ai-prov__main">
          <span className="ai-prov__name">{p.name}</span>
          <span className={`ai-prov__badge ai-prov__cat is-${category}`}>{t(CATEGORY[category])}</span>
          <span className="ai-prov__badge">{p.kind === 'subscription' ? t('Subscription') : t('API key')}</span>
          {p.connected
            ? <span className="ai-prov__state is-on">{t('Connected')}</span>
            : <span className="ai-prov__state">{t('Not connected')}</span>}
          {isDefault && <span className="ai-prov__default">{t('Default for all Bots')}</span>}
        </div>
        <div className="ai-prov__actions">
          {p.connected ? (
            p.models.length ? (
              <Select
                label={t('Model for every Bot')}
                value={chosen}
                display={chosen ? `${chosen}${chosenUncensored ? ` · ${t('Uncensored')}` : ''}` : undefined}
                options={modelOptions}
                onChange={(v) => { if (v) void pickModel(p.id, String(v)); }}
                disabled={busy === p.id}
              />
            ) : (
              <span className="ai-prov__hint">{t('No model listed yet.')}</span>
            )
          ) : p.kind === 'subscription' ? (
            <button type="button" className="btn btn--primary btn--sm" onClick={() => setLogin({ id: p.id, name: p.name })}>
              {t('Sign in')}
            </button>
          ) : (
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => { setKeyFor(p.id); setKey(''); }}>
              {t('Add key')}
            </button>
          )}
          {p.kind === 'api_key' && p.connected && (
            <button type="button" className="link-btn link-btn--small" onClick={() => { setKeyFor(p.id); setKey(''); }}>
              {t('Change key')}
            </button>
          )}
        </div>
        {keyFor === p.id && (
          <div className="ai-prov__key">
            <input
              className="text-input"
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void saveKey(p.id); } }}
              placeholder={t('Paste the API key')}
              aria-label={t('API key')}
              autoFocus
              autoComplete="off"
            />
            <button type="button" className="btn btn--primary btn--sm" disabled={!key.trim() || busy === p.id} onClick={() => void saveKey(p.id)}>{t('Save')}</button>
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => { setKeyFor(null); setKey(''); }}>{t('Cancel')}</button>
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <div className="app-settings__head">
        <h1>{t('AI provider')}</h1>
        <p>{t('Choose the subscription or API key and the model every Bot uses. A Bot can still be given its own in its Engine settings.')}</p>
      </div>
      {error && <div className="card__error" role="alert">{error}</div>}
      {note && <div className="cfg-field__hint ai-note">{note}</div>}
      {!loaded && <div className="cfg-empty">{t('Loading…')}</div>}
      {loaded && (
        <>
          <section className="cfg-section">
            <div className="cfg-section__label">{t('Connected providers')}</div>
            {connected.length === 0 && <div className="cfg-field__hint">{t('No provider connected yet. Sign in to a subscription or add an API key below.')}</div>}
            <div className="ai-list">{connected.map(row)}</div>
          </section>
          <section className="cfg-section">
            <div className="cfg-section__label">{t('Other providers')}</div>
            <div className="ai-list">{visibleOthers.map(row)}</div>
            {others.length > SHOWN_WHEN_CLOSED && (
              <button type="button" className="link-btn link-btn--small" onClick={() => setShowAll((v) => !v)}>
                {showAll ? t('Show fewer providers') : t('Show all providers')}
              </button>
            )}
          </section>
          {overrides.length > 0 && (
            <section className="cfg-section">
              <div className="cfg-section__label">{t('Bots with their own provider')}</div>
              <div className="ai-list">
                {overrides.map((o) => (
                  <div key={o.id} className="ai-prov">
                    <div className="ai-prov__main">
                      <span className="ai-prov__name">{o.name}</span>
                      <span className="ai-prov__hint">{[o.provider, o.model].filter(Boolean).join(' · ')}</span>
                    </div>
                    <div className="ai-prov__actions">
                      <button type="button" className="btn btn--secondary btn--sm" disabled={busy === o.id} onClick={() => void resetOverride(o.id)}>
                        {t('Use account default')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
      {login && (
        <ProviderLoginModal
          provider={login.id}
          name={login.name}
          onClose={() => setLogin(null)}
          onDone={() => { void onLoginDone(login.id); }}
        />
      )}
    </>
  );
}
