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

  const initials = (name: string) => (name.trim().split(/\s+/).map((x) => x[0]).slice(0, 2).join('') || '?').toUpperCase();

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
      <div className="cfg-card client-table">
        <div className="client-table__head" aria-hidden>
          <span>{t('Client')}</span>
          <span>{t('Project')}</span>
          <span>{t('Tasks')}</span>
          <span>{t('Role')}</span>
          <span>{t('Last activity')}</span>
          <span>{t('Actions')}</span>
        </div>
        {clients?.map((c) => (
          <div className="client-table__row" key={c.id} role="button" tabIndex={0}
            onClick={() => void open(c.id)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void open(c.id); } }}
          >
            <div className="client-table__who">
              <span className="client-table__avatar" aria-hidden>{initials(c.name)}</span>
              <span className="client-table__ident">
                <span className="client-table__name">{c.name}</span>
                <span className="client-table__mail">{c.email}</span>
              </span>
            </div>
            <div className="client-table__cell">
              <span className="client-table__value">{c.project || '—'}</span>
              <span className="client-table__sub">{c.kind === 'personal' ? t('Personal') : t('Client')}</span>
            </div>
            <div className="client-table__cell">
              <span className="client-table__value">{c.openTasks}</span>
              <span className="client-table__sub">{t('{n} open task', { n: c.openTasks })}</span>
            </div>
            <div className="client-table__cell">
              {c.owner ? <span className="client-kind client-kind--admin">{t('Owner')}</span>
                : c.admin ? <span className="client-kind client-kind--admin">{t('Administrator')}</span>
                : <span className="client-kind client-kind--plain">{t('Client')}</span>}
            </div>
            <div className="client-table__cell">
              <span className="client-table__value">{agoLabel(c.lastActivity)}</span>
              <span className="client-table__sub">{t('Last activity')}</span>
            </div>
            <div className="client-table__actions" onClick={(e) => e.stopPropagation()}>
              <button type="button" className="btn btn--primary btn--sm" disabled={opening === c.id} onClick={() => void open(c.id)} title={t('Open in a new tab')}>
                {opening === c.id ? t('Opening…') : t('Open')}
              </button>
              {!c.owner && c.email.toLowerCase() !== myEmail && (
                <button type="button" className="btn btn--secondary btn--sm" disabled={!!roleBusy} onClick={() => void toggleAdmin(c)} title={c.admin ? t('Remove administrator') : t('Make administrator')}>
                  {c.admin ? t('Remove administrator') : t('Make administrator')}
                </button>
              )}
              {!c.owner && (
                <button type="button" className="cfg-btn cfg-btn--danger-ghost" onClick={() => setToDelete(c)} aria-label={`${t('Delete')} ${c.name}`} title={t('Delete')}>
                  <Icon name="trash" size={14} opacity={0.8} />
                </button>
              )}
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
