import { useCallback, useEffect, useState } from 'react';
import { api, type ClientSummary } from '../../lib/api';
import { useT } from '../../i18n';
import { Icon } from '../Icon';
import { Modal } from '../modals/Modal';
import { agoLabel } from './ui';
import { useStore } from '../../store';

/**
 * Every client of this install, for the person who owns it. Clicking a client opens its account in a
 * new tab of this browser (a per-tab token: the owner's own session stays untouched), and the owner
 * can delete a client completely after a warning that says exactly what goes.
 */
export function ClientsSection() {
  const t = useT();
  const [clients, setClients] = useState<ClientSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<ClientSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [roleBusy, setRoleBusy] = useState<string | null>(null);
  const myEmail = useStore((s) => s.user?.email?.toLowerCase() ?? '');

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

  // Open the new tab in the click itself (a popup opened after an await is blocked), then point it
  // at the one-time client-view link once the server answers.
  const open = async (id: string) => {
    if (opening) return;
    const tab = window.open('about:blank', '_blank');
    setOpening(id);
    setError(null);
    try {
      const { url } = await api.clientOpen(id);
      if (tab) tab.location.href = url;
      else window.location.href = url;
    } catch (e) {
      tab?.close();
      setError((e as Error).message);
    } finally { setOpening(null); }
  };

  const toggleAdmin = async (c: ClientSummary) => {
    if (roleBusy) return;
    setRoleBusy(c.id);
    setError(null);
    try { await api.setClientAdmin(c.id, !c.admin); await load(); }
    catch (e) { setError((e as Error).message); }
    finally { setRoleBusy(null); }
  };

  const remove = async () => {
    if (!toDelete || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteClient(toDelete.id);
      setToDelete(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally { setDeleting(false); }
  };

  return (
    <>
      <div className="app-settings__head">
        <h1>{t('Clients')}</h1>
        <p>{t('Click a client to open their account in a new tab. Your own session stays open in this tab. Administrators can also promote a client, or delete one.')}</p>
      </div>
      {error && <p className="cfg-note cfg-note--error" role="alert">{error}</p>}
      {clients?.length === 0 && <p className="cfg-note">{t('No client yet. They appear here once someone signs in and fills in their client.')}</p>}
      <div className="client-list">
        {clients?.map((c) => (
          <div className="cfg-card client-card" key={c.id} role="button" tabIndex={0}
            onClick={() => void open(c.id)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void open(c.id); } }}
          >
            <div className="cfg-row">
              <div className="cfg-row__text">
                <div className="cfg-row__title">
                  {c.name}
                  <span className={`client-kind${c.kind === 'personal' ? ' client-kind--personal' : ''}`}>{c.kind === 'personal' ? t('Personal') : t('Client')}</span>
                  {c.owner && <span className="client-kind client-kind--admin">{t('Owner')}</span>}
                  {!c.owner && c.admin && <span className="client-kind client-kind--admin">{t('Administrator')}</span>}
                </div>
                <div className="cfg-row__sub">{c.project} · {c.email}</div>
                <div className="cfg-row__sub">
                  {t('{n} open task', { n: c.openTasks })} · {t('last activity {when}', { when: agoLabel(c.lastActivity) })}
                </div>
              </div>
              <div className="client-card__actions" onClick={(e) => e.stopPropagation()}>
                {!c.owner && c.email.toLowerCase() !== myEmail && (
                  <button type="button" className={`cfg-btn ${c.admin ? 'cfg-btn--secondary' : 'cfg-btn--ghost'}`} disabled={!!roleBusy} onClick={() => void toggleAdmin(c)} title={c.admin ? t('Remove administrator') : t('Make administrator')}>
                    <Icon name="shield" size={14} opacity={0.8} /> {c.admin ? t('Remove administrator') : t('Make administrator')}
                  </button>
                )}
                <button type="button" className="cfg-btn cfg-btn--secondary" disabled={opening === c.id} onClick={() => void open(c.id)}>
                  {opening === c.id ? t('Opening…') : t('Open in a new tab')}
                </button>
                {!c.owner && (
                  <button type="button" className="cfg-btn cfg-btn--danger-ghost" onClick={() => setToDelete(c)} aria-label={`${t('Delete')} ${c.name}`} title={t('Delete')}>
                    <Icon name="trash" size={14} opacity={0.8} />
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      {toDelete && (
        <Modal onClose={() => !deleting && setToDelete(null)} className="wipe-modal" label={t('Delete {name} completely', { name: toDelete.name })}>
          <div className="modal__header">
            <div className="modal__title">{t('Delete {name} completely', { name: toDelete.name })}</div>
            <button type="button" className="modal__close" onClick={() => setToDelete(null)} aria-label={t('Close')}><Icon name="close" size={14} opacity={0.68} /></button>
          </div>
          <div className="wipe">
            <div className="wipe__intro">{t('Deleting {name} erases, for good:', { name: toDelete.name })}</div>
            <ul className="wipe__list">
              <li>{t('their account ({email}) and every way to sign in to it;', { email: toDelete.email })}</li>
              <li>{t('their project and all its Bots ({n}), with their conversations, files and library,', { n: toDelete.bots })}</li>
              <li>{t('what their Bots remember: memories, skills, routines and tasks;')}</li>
              <li>{t('their Bots’ computers, screens, browser profiles and connected apps.')}</li>
            </ul>
            <div className="wipe__warning">{t('This cannot be undone. The person will have to start from scratch with a new account if they come back.')}</div>
            <div className="modal__footer">
              <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => setToDelete(null)} disabled={deleting}>{t('Cancel')}</button>
              <button type="button" className="cfg-btn cfg-btn--danger" onClick={() => void remove()} disabled={deleting}>{deleting ? t('Deleting…') : t('Yes, delete completely')}</button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
