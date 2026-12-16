import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Toolkit } from '@shared/types';
import { BotAvatarFor } from '../../../avatar/BotAvatar';
import { api, openPopup, type AppsResponse } from '../../../lib/api';
import { t, tx, useT } from '../../../i18n';
import { useStore } from '../../../store';
import { Icon } from '../../Icon';
import { Menu } from '../../Menu';
import { AppPage } from '../../modals/AppPage';
import { ToolkitLogo } from '../../ToolkitLogo';

/** Design pill → backend (Composio) category. */
const PILLS: { label: string; category: string }[] = [
  { label: tx('Password Managers'), category: 'security & identity tools' },
  { label: tx('Productivity'), category: 'productivity' },
  { label: tx('Communication'), category: 'communication' },
  { label: tx('Design'), category: 'images & design' },
  { label: tx('Code'), category: 'developer tools' },
];
const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bAi\b/g, 'AI').replace(/\bCrm\b/g, 'CRM').replace(/\bSeo\b/g, 'SEO').replace(/\bIt\b/g, 'IT').replace(/\bHr\b/g, 'HR').replace(/\bSms\b/g, 'SMS').replace(/\bUrl\b/g, 'URL').replace(/\bOcr\b/g, 'OCR');
const pillLabel = (cat: string) => { const pill = PILLS.find((p) => p.category === cat); return pill ? t(pill.label) : titleCase(cat); };

export type View = { kind: 'all' } | { kind: 'category'; category: string } | { kind: 'connected' };

function AppRow({ app, bots, onChanged }: { app: Toolkit; bots: { id: string; name: string }[]; onChanged: () => void }) {
  const t = useT();
  const [state, setState] = useState<'idle' | 'busy' | 'waiting' | 'confirm'>('idle');
  const [error, setError] = useState<string | null>(null);
  /** The Bots chosen before signing in: applied once the app is connected. */
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [key, setKey] = useState('');
  const pending = useRef<Record<string, boolean> | null>(null);
  useEffect(() => { setState('idle'); }, [app.connected]);

  useEffect(() => {
    if (!app.connected || !pending.current) return;
    const choice = pending.current;
    pending.current = null;
    void Promise.all(Object.entries(choice).map(([botId, allowed]) => api.setAppAccess(app.slug, botId, allowed).catch(() => {}))).then(() => onChanged());
  }, [app.connected, app.slug, onChanged]);

  const connect = async (choice: Record<string, boolean>) => {
    pending.current = choice;
    setPicking(false);
    setState('busy'); setError(null);
    const popup = openPopup('about:blank');
    try {
      const { redirectUrl } = await api.connect(app.slug);
      if (popup) popup.location.href = redirectUrl; else window.open(redirectUrl, '_blank');
      setState('waiting');
    } catch (e) {
      popup?.close();
      pending.current = null;
      setError((e as Error).message || t('Couldn’t start the connection'));
      setState('idle');
    }
  };
  /** Connect with an API key the person types: kept in the Vault, and the Bots chosen get access. */
  const connectWithKey = async (choice: Record<string, boolean>) => {
    setState('busy'); setError(null);
    try {
      const allowed = Object.entries(choice).filter(([, v]) => v).map(([id]) => id);
      await api.connectAppKey(app.slug, key.trim(), allowed);
      await Promise.all(Object.entries(choice).map(([botId, ok]) => api.setAppAccess(app.slug, botId, ok).catch(() => {})));
      setKey(''); setPicking(false); setState('idle'); onChanged();
    } catch (e) {
      setError((e as Error).message || t('Couldn’t start the connection'));
      setState('idle');
    }
  };
  const disconnect = async () => {
    if (state !== 'confirm') { setState('confirm'); return; }
    setState('busy');
    try { await api.disconnect(app.slug); onChanged(); } catch (e) { setError((e as Error).message); setState('idle'); }
  };

  return (
    <div className="app-row" title={app.description}>
      <ToolkitLogo name={app.name} logo={app.logo} />
      <span className="app-row__text">
        <span className="app-row__name">{app.name}</span>
        {error ? <span className="app-row__error">{error}</span> : app.description && <span className="app-row__desc">{app.description}</span>}
      </span>
      {app.connected ? (
        <button type="button" className={`app-row__connected${state === 'confirm' ? ' is-confirm' : ''}`} onClick={disconnect} onMouseLeave={() => state === 'confirm' && setState('idle')} disabled={state === 'busy'}>
          {state === 'confirm' ? t('Disconnect?') : <><Icon name="check" size={12} opacity={0.56} /><span className="app-row__connected-label">{t('Connected')}</span><span className="app-row__disconnect-label">{t('Disconnect')}</span></>}
        </button>
      ) : app.noAuth ? (
        <span className="app-row__connected is-static"><Icon name="check" size={12} opacity={0.56} />{t('Built in')}</span>
      ) : (
        <button type="button" className="app-row__connect" onClick={(e) => { e.stopPropagation(); setPicked(Object.fromEntries(bots.map((b) => [b.id, true]))); setPicking((v) => !v); }} onMouseDown={(e) => e.stopPropagation()} disabled={state === 'busy'} aria-expanded={picking}>
          {state === 'busy' ? t('Opening…') : state === 'waiting' ? t('Waiting…') : t('Connect')}
        </button>
      )}
      {picking && !app.connected && (
        <div className="app-row__picker" onClick={(e) => e.stopPropagation()}>
          <div className="app-row__picker-title">{t('Which Bots may use it')}</div>
          {bots.map((b) => (
            <label key={b.id} className="app-row__picker-bot">
              <input type="checkbox" checked={picked[b.id] ?? true} onChange={(e) => setPicked((p) => ({ ...p, [b.id]: e.target.checked }))} />
              <span>{b.name}</span>
            </label>
          ))}
          {app.apiKey && (
            <>
              <div className="app-row__picker-title">{t('API key')}</div>
              <input type="password" className="text-input" value={key} onChange={(e) => setKey(e.target.value)} placeholder={t('Paste the API key of {app}', { app: app.name })} aria-label={t('API key')} autoComplete="off" />
              <div className="app-row__hint">{t('Kept encrypted in your Vault.')}</div>
            </>
          )}
          <div className="app-row__picker-actions">
            <button type="button" className="btn btn--sm btn--secondary" onClick={() => setPicking(false)}>{t('Cancel')}</button>
            <button type="button" className="btn btn--sm btn--primary" disabled={state === 'busy' || (!!app.apiKey && !key.trim())} onClick={() => (app.apiKey ? connectWithKey(picked) : connect(picked))}>{t('Connect')}</button>
          </div>
          {app.apiKey && app.oauth && (
            <button type="button" className="link-btn link-btn--small" onClick={() => connect(picked)}>{t('Or sign in with {app}', { app: app.name })}</button>
          )}
        </div>
      )}
    </div>
  );
}

function Grid({ apps, bots, onChanged, onOpen }: { apps: Toolkit[]; bots: { id: string; name: string }[]; onChanged: () => void; onOpen: (slug: string) => void }) {
  return (
    <div className="app-grid">
      {apps.map((a) => (
        <div key={a.slug} className="app-row-wrap" onClick={() => onOpen(a.slug)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(a.slug); }}>
          <AppRow app={a} bots={bots} onChanged={onChanged} />
        </div>
      ))}
    </div>
  );
}

function Section({ title, apps, bots, onViewAll, onChanged, onOpen }: { title: string; apps: Toolkit[]; bots: { id: string; name: string }[]; onViewAll?: () => void; onChanged: () => void; onOpen: (slug: string) => void }) {
  const t = useT();
  if (!apps.length) return null;
  return (
    <section className="apps-section">
      <div className="apps-section__head">
        <span className="apps-section__title">{title}</span>
        {onViewAll && <button type="button" className="link-btn link-btn--small" onClick={onViewAll}>{t('View all')}</button>}
      </div>
      <Grid apps={apps} bots={bots} onChanged={onChanged} onOpen={onOpen} />
    </section>
  );
}

export function AppsBrowser({ inModal = false }: { inModal?: boolean }) {
  const t = useT();
  const connectionsVersion = useStore((s) => s.connectionsVersion);
  const primary = useStore((s) => s.bots.find((b) => b.isPrimary));
  const bots = useStore((s) => s.bots).filter((b) => b.kind !== 'room').map((b) => ({ id: b.id, name: b.name }));
  const [view, setView] = useState<View>({ kind: 'all' });
  const [page, setPage] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [data, setData] = useState<AppsResponse | null>(null);
  const [connectedApps, setConnectedApps] = useState<Toolkit[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [bump, setBump] = useState(0);
  const refresh = useCallback(() => setBump((n) => n + 1), []);

  useEffect(() => { const timer = setTimeout(() => setDebounced(search.trim()), 200); return () => clearTimeout(timer); }, [search]);

  useEffect(() => {
    let alive = true;
    setLoading(true); setError(null);
    const category = view.kind === 'category' ? view.category : '';
    api.apps(debounced, category)
      .then((d) => { if (alive) setData(d); })
      .catch((e) => { if (alive) setError(e.message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [debounced, view, connectionsVersion, bump]);

  // Connected list (for the header chip and the Connected view): resolve the connected slugs to full entries.
  useEffect(() => {
    if (!data) return;
    const missing = data.connected.filter((s) => !data.apps.some((a) => a.slug === s));
    if (!missing.length) { setConnectedApps(data.apps.filter((a) => a.connected)); return; }
    let alive = true;
    Promise.all(data.connected.map((s) => api.apps(s).then((r) => r.apps.find((a) => a.slug === s)).catch(() => undefined)))
      .then((list) => { if (alive) setConnectedApps(list.filter((a): a is Toolkit => !!a)); });
    return () => { alive = false; };
  }, [data]);

  // Refresh after the OAuth popup reports back.
  useEffect(() => {
    const onMsg = (e: MessageEvent) => { if ((e.data as { type?: string })?.type === 'corbot-connected') refresh(); };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [refresh]);

  const apps = data?.apps ?? [];
  const searching = debounced.length > 0;
  const moreCategories = useMemo(() => (data?.categories ?? []).filter((c) => !PILLS.some((p) => p.category === c)), [data?.categories]);
  const activeCategory = view.kind === 'category' ? view.category : null;
  const moreActive = activeCategory !== null && !PILLS.some((p) => p.category === activeCategory);

  let body: React.ReactNode;
  if (page) body = <AppPage slug={page} onClose={() => setPage(null)} onChanged={refresh} />;
  else if (error) body = <div className="apps-empty">{t('Couldn’t load apps. {error}', { error })}</div>;
  else if (!data && loading) body = <div className="apps-empty">{t('Loading apps…')}</div>;
  else if (view.kind === 'connected') body = connectedApps.length ? <Section title={t('Connected')} apps={connectedApps} bots={bots} onChanged={refresh} onOpen={setPage} /> : <div className="apps-empty">{t('No apps connected yet.')}</div>;
  else if (searching || view.kind === 'category') {
    body = apps.length ? (
      <Section title={searching ? (activeCategory ? t('Results in {category}', { category: pillLabel(activeCategory) }) : t('Results')) : pillLabel(activeCategory!)} apps={apps} bots={bots} onChanged={refresh} onOpen={setPage} />
    ) : <div className="apps-empty">{t('No apps match “{query}”.', { query: debounced })}</div>;
  } else {
    body = (
      <>
        <Section title={t('Picked for you')} apps={apps.slice(0, 6)} bots={bots} onChanged={refresh} onOpen={setPage} />
        {PILLS.map((p) => {
          const list = apps.filter((a) => a.categories.includes(p.category));
          return <Section key={p.category} title={t(p.label)} apps={list.slice(0, 4)} bots={bots} onViewAll={list.length > 2 ? () => setView({ kind: 'category', category: p.category }) : undefined} onChanged={refresh} onOpen={setPage} />;
        })}
      </>
    );
  }

  const connectedCount = data?.connected.length ?? 0;

  return (
    <div className={`apps-browser${inModal ? ' apps-browser--modal' : ' apps-browser--page'}`}>
      <div className="apps-modal__head">
        <div className="apps-modal__titlerow">
          <span className="apps-modal__title">{t('Connect Apps')}</span>
          <button type="button" className={`apps-modal__connected${view.kind === 'connected' ? ' is-active' : ''}`} onClick={() => setView(view.kind === 'connected' ? { kind: 'all' } : { kind: 'connected' })}>
            {connectedApps.length > 0 && (
              <span className="apps-modal__connected-logos">
                {connectedApps.slice(0, 4).map((a) => a.logo ? <img key={a.slug} src={a.logo} alt="" /> : null)}
              </span>
            )}
            <span>{t('{n} connected', { n: connectedCount })}</span>
            <Icon name="chev_right" size={12} opacity={0.56} />
          </button>
        </div>
        <div className="apps-modal__controls">
          <div className="apps-modal__searchrow">
            <label className="pill-input">
              <Icon name="search" size={14} opacity={0.56} />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('Search apps and skills')} aria-label={t('Search apps')} />
            </label>
            <button type="button" className="pill-chip" title={t('Bot templates are coming soon')} disabled>
              {primary && <BotAvatarFor bot={primary} size={22} />}
              <span>{t('Bot templates')}</span>
              <Icon name="share" size={12} opacity={0.56} />
            </button>
          </div>
          <div className="cat-pills">
            <button type="button" className={`cat-pill${view.kind === 'all' ? ' is-active' : ''}`} onClick={() => setView({ kind: 'all' })}>{t('All')}</button>
            {PILLS.map((p) => (
              <button key={p.category} type="button" className={`cat-pill${activeCategory === p.category ? ' is-active' : ''}`} onClick={() => setView({ kind: 'category', category: p.category })}>{t(p.label)}</button>
            ))}
            <span className="cat-pill-anchor">
              <button type="button" className={`cat-pill${moreActive ? ' is-active' : ''}`} onClick={() => setMore(!more)} aria-expanded={more}>
                {moreActive ? pillLabel(activeCategory!) : t('More')}
                <Icon name="chev_down" size={10} opacity={0.66} />
              </button>
              {more && (
                <Menu onClose={() => setMore(false)} items={moreCategories.map((c) => ({ label: titleCase(c), onSelect: () => setView({ kind: 'category', category: c }) }))} />
              )}
            </span>
          </div>
        </div>
      </div>
      <div className={`apps-modal__body${loading ? ' is-loading' : ''}`}>{body}</div>
    </div>
  );
}
