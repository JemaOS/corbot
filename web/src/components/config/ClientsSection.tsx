import { useCallback, useEffect, useState } from 'react';
import { api, type ClientSummary } from '../../lib/api';
import { useT } from '../../i18n';
import { agoLabel } from './ui';

/**
 * Every client of this install, for the person who owns it: who they are, which project they have,
 * how much is open, and a link that signs one browser in as that client for a quarter of an hour.
 */
export function ClientsSection() {
  const t = useT();
  const [clients, setClients] = useState<ClientSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<{ id: string; url: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const { clients: list } = await api.clients();
      setClients(list);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
      setClients([]);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const open = async (id: string) => {
    try {
      const { url } = await api.clientLink(id);
      setLink({ id, url });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <>
      <div className="cfg-section__label">{t('Clients')}</div>
      {error && <p className="cfg-note cfg-note--error">{error}</p>}
      {clients?.length === 0 && <p className="cfg-note">{t('No client yet. They appear here once someone signs in and fills in their client.')}</p>}
      {clients?.map((c) => (
        <div className="cfg-card" key={c.id}>
          <div className="cfg-row">
            <div className="cfg-row__text">
              <div className="cfg-row__title">
                {c.name}
                <span className={`client-kind${c.kind === 'personal' ? ' client-kind--personal' : ''}`}>{c.kind === 'personal' ? t('Personal') : t('Client')}</span>
              </div>
              <div className="cfg-row__sub">{c.project} · {c.email}</div>
              <div className="cfg-row__sub">
                {t('{n} open task', { n: c.openTasks })} · {t('last activity {when}', { when: agoLabel(c.lastActivity) })}
              </div>
            </div>
            <button className="cfg-btn cfg-btn--secondary" onClick={() => open(c.id)}>{t('Open')}</button>
          </div>
          {link?.id === c.id && (
            <div className="cfg-row">
              <div className="cfg-row__text">
                <div className="cfg-row__sub">{t('This link signs one browser in as this client, once, for 15 minutes.')}</div>
                <input className="text-input" readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} />
              </div>
            </div>
          )}
        </div>
      ))}
    </>
  );
}
