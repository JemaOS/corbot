import { useCallback, useEffect, useState } from 'react';
import type { Bot } from '@shared/types';
import { configApi } from '../../lib/configApi';
import { useT } from '../../i18n';

interface BotApp { slug: string; name: string; logo: string; description: string; allowed: boolean }

/** The apps connected to the account, as this Bot sees them, and what to take away from it. */
export function BotAppsTab({ bot }: { bot: Bot }) {
  const t = useT();
  const [apps, setApps] = useState<BotApp[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    configApi.botApps(bot.id).then((r) => { setApps(r.apps); setError(null); }).catch((e) => setError((e as Error).message));
  }, [bot.id]);
  useEffect(() => { load(); }, [load]);

  const act = async (slug: string, body: { allowed?: boolean; disconnect?: boolean }) => {
    setBusy(slug); setError(null);
    try { await configApi.botApp(bot.id, slug, body); load(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(null); }
  };

  return (
    <section className="cfg-section">
      <div className="cfg-section__label">{t('Connected apps')}</div>
      <div className="cfg-card">
        {!apps?.length ? (
          <div className="cfg-row"><div className="cfg-row__text"><div className="cfg-row__sub">{apps === null ? '' : t('No apps connected yet')}</div></div></div>
        ) : apps.map((a) => (
          <div key={a.slug} className="cfg-row">
            {a.logo ? <img src={a.logo} alt="" width={24} height={24} style={{ borderRadius: 6, flexShrink: 0 }} /> : null}
            <div className="cfg-row__text">
              <div className="cfg-row__title">{a.name}</div>
              {a.description ? <div className="cfg-row__sub">{a.description}</div> : null}
            </div>
            {a.allowed ? (
              <button type="button" className="cfg-btn cfg-btn--ghost-danger" onClick={() => act(a.slug, { allowed: false })} disabled={busy === a.slug}>{t('Remove from this Bot')}</button>
            ) : (
              <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => act(a.slug, { allowed: true })} disabled={busy === a.slug}>{t('Give this Bot access')}</button>
            )}
            <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => act(a.slug, { disconnect: true })} disabled={busy === a.slug}>{t('Disconnect')}</button>
          </div>
        ))}
      </div>
      {error && <div className="cfg-error cfg-error--small">{error}</div>}
    </section>
  );
}
