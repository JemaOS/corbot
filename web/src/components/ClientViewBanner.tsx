import { useT } from '../i18n';
import { useStore } from '../store';
import { leaveClientView } from '../lib/clientView';

/** Shown at the top while a tab opened as a client by the owner: who is shown, and the way back. */
export function ClientViewBanner() {
  const t = useT();
  const clientView = useStore((s) => s.clientView);
  const client = useStore((s) => s.client);
  const user = useStore((s) => s.user);
  if (!clientView) return null;
  return (
    <div className="client-view-banner" role="status">
      <span className="client-view-banner__dot" aria-hidden />
      <span className="client-view-banner__text">{t('You are viewing the account of {name} in this tab.', { name: client?.name ?? user?.name ?? user?.email ?? '' })}</span>
      <button type="button" className="client-view-banner__leave" onClick={() => void leaveClientView()}>{t('Leave this view')}</button>
    </div>
  );
}
