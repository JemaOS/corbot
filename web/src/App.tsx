import { useEffect, useLayoutEffect, useState } from 'react';
import { api } from './lib/api';
import { configApi } from './lib/configApi';
import { useT } from './i18n';
import { startEvents } from './lib/events';
import { useStore } from './store';
import { ChatView } from './components/ChatView';
import { ComputerViewer } from './components/ComputerViewer';
import { DetailsPanel } from './components/DetailsPanel';
import { Sidebar } from './components/Sidebar';
import { SignIn } from './components/SignIn';
import { Gate } from './components/Gate';
import { UpdateBanner } from './components/UpdateBanner';
import { ConnectionBanner } from './components/ConnectionBanner';
import { ClientViewBanner } from './components/ClientViewBanner';
import { GuidedTour } from './components/tour/GuidedTour';
import { UndoDelete } from './components/UndoDelete';
import { TeachBar } from './components/TeachBar';
import { ClientOnboarding } from './components/ClientOnboarding';
import { ConnectAppsModal } from './components/modals/ConnectAppsModal';
import { CreateBotModal } from './components/modals/CreateBotModal';
import { CreateGroupModal } from './components/modals/CreateGroupModal';
import { SearchModal } from './components/modals/SearchModal';
import { ConfigLayer } from './components/config/ConfigLayer';
import { TasksView } from './components/config/TasksView';
import { MarketplaceView } from './components/config/MarketplaceView';
import { LibraryView } from './components/config/LibraryView';
import { Toasts } from './components/Toasts';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ScheduleView } from './components/config/ScheduleView';
import { ThreadsView } from './components/config/ThreadsView';
import { UsageView } from './components/config/UsageView';
import { VaultView } from './components/config/VaultView';
import { MailView } from './components/config/MailView';
import { WorkflowsView } from './components/config/WorkflowsView';
import { useConfigUI } from './configStore';
import { NARROW, OVERLAY_DETAILS, useKeyboardInset, useMediaQuery } from './lib/responsive';

/** An invitation link in the address: accepting it puts the Bot in this person's list. */
function InvitePrompt({ onDone }: { onDone: () => void }) {
  const t = useT();
  const user = useStore((s) => s.user);
  const [token, setToken] = useState(() => new URLSearchParams(location.search).get('invite'));
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!token) return null;
  const close = () => {
    const url = new URL(location.href);
    url.searchParams.delete('invite');
    history.replaceState(null, '', url.toString());
    setToken(null);
    onDone();
  };
  const accept = async () => {
    setBusy(true); setError(null);
    try {
      const r = await configApi.acceptInvite(token, user ? undefined : { name: name.trim(), email: email.trim() });
      // Someone without an account was signed in by the invitation: who they are has changed.
      await useStore.getState().checkAuth();
      await useStore.getState().loadBots();
      useStore.getState().selectBot(r.bot.id);
      close();
    } catch (e) {
      const code = (e as { code?: string }).code;
      const said = code === 'name_required' ? t('Please give your name, so the owner knows who has this Bot.')
        : code === 'email_invalid' ? t('That address does not look like an email.')
        : code === 'email_taken' ? t('This address already has an account here: sign in first, then open the link again.')
        : code === 'invitation_expired' ? t('This invitation is no longer valid.')
        : (e as Error).message;
      setError(said);
    }
    finally { setBusy(false); }
  };
  return (
    <div className="modal-root" onClick={close}>
      <div className="modal invite-modal" role="dialog" aria-modal="true" aria-label={t('Invitation')} onClick={(e) => e.stopPropagation()}>
        <div className="modal__header"><span className="modal__title">{t('Invitation')}</span></div>
        <div className="invite-modal__body">
          <p>{t('Someone shared a Bot with you on this Corbot. Accepting adds it to your list: you can talk to it, answer what it asks and watch its screen.')}</p>
          {!user && (
            <div className="invite-modal__fields">
              <label className="invite-modal__label" htmlFor="invite-name">{t('Your name')}</label>
              <input id="invite-name" className="text-input" value={name} maxLength={60} autoComplete="name" onChange={(e) => { setError(null); setName(e.target.value); }} />
              <label className="invite-modal__label" htmlFor="invite-email">{t('Your email (optional)')}</label>
              <input id="invite-email" className="text-input" type="email" value={email} maxLength={120} autoComplete="email" onChange={(e) => { setError(null); setEmail(e.target.value); }} />
              <p className="invite-modal__hint">{t('The owner sees who has the Bot. No password is asked: this link is what lets you in.')}</p>
            </div>
          )}
          {error && <p className="cfg-error">{error}</p>}
        </div>
        <div className="modal__footer">
          <button type="button" className="btn btn--secondary" onClick={close} disabled={busy}>{t('Decline')}</button>
          <button type="button" className="btn btn--primary" onClick={accept} disabled={busy || (!user && name.trim().length < 2)}>{busy ? t('Accepting…') : t('Accept')}</button>
        </div>
      </div>
    </div>
  );
}

function Shell() {
  const detailsOpen = useStore((s) => s.detailsOpen);
  const modal = useStore((s) => s.modal);
  const viewerOpen = useStore((s) => s.viewerOpen);
  const collapsed = useStore((s) => s.sidebarCollapsed);
  const hasBot = useStore((s) => !!s.selectedBotId);
  const view = useConfigUI((s) => s.view);
  const navOpen = useStore((s) => s.navOpen);
  const selectedBotId = useStore((s) => s.selectedBotId);
  const overlayDetails = useMediaQuery(OVERLAY_DETAILS);
  const clientView = useStore((s) => s.clientView);
  useKeyboardInset();

  // The mailbox takes seconds to answer its first list: it is asked for in the background once the
  // app is up, so opening it shows the messages at once.
  useEffect(() => {
    const id = setTimeout(() => { api.mailFolders().catch(() => {}); api.mailMessages('INBOX').catch(() => {}); }, 2500);
    return () => clearTimeout(id);
  }, []);

  // When the window shrinks below the three-column width the details panel would cover the chat: close it
  // (set straight on the store, so the saved desktop preference is left alone).
  useLayoutEffect(() => { if (overlayDetails) useStore.setState({ detailsOpen: false }); }, [overlayDetails]);
  // Narrow screens: going to a bot or to Tasks puts the sidebar drawer away.
  useEffect(() => { useStore.setState({ navOpen: false }); }, [selectedBotId, view]);

  useEffect(() => {
    const st = useStore.getState();
    st.loadBots().catch(console.error);
    st.loadComputer().catch(console.error);
    const stop = startEvents();
    // OAuth popups post back here; refresh connection-dependent views and the open transcript.
    const onMsg = (e: MessageEvent) => {
      if ((e.data as { type?: string })?.type !== 'corbot-connected') return;
      const s = useStore.getState();
      s.set({ connectionsVersion: s.connectionsVersion + 1 });
      if (s.selectedBotId) s.loadRows(s.selectedBotId).catch(() => {});
    };
    window.addEventListener('message', onMsg);
    return () => { stop(); window.removeEventListener('message', onMsg); };
  }, []);

  // Global shortcuts, with Ctrl or Command: K search, B sidebar, Shift+, details, comma settings. Shown to the person by lib/keys.ts.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const st = useStore.getState();
      const key = e.key.toLowerCase();
      if (key === 'k') { e.preventDefault(); st.setModal(st.modal === 'search' ? null : 'search'); }
      else if (key === 'b') { e.preventDefault(); st.set(window.matchMedia(NARROW).matches ? { navOpen: !st.navOpen } : { sidebarCollapsed: !st.sidebarCollapsed }); }
      else if (e.shiftKey && (key === ',' || key === '<')) { e.preventDefault(); st.set({ detailsOpen: !st.detailsOpen }); }
      else if (key === ',') { e.preventDefault(); useConfigUI.getState().openAppSettings(); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  return (
    <div className={`app${clientView ? ' has-client-view' : ''}${collapsed ? ' is-sidebar-collapsed' : ''}${detailsOpen && hasBot && view === 'chat' ? ' has-details' : ''}${navOpen ? ' is-nav-open' : ''}`}>
      <UpdateBanner />
      <ConnectionBanner />
      <ClientViewBanner />
      <Sidebar />
      {/* Backdrops for the drawers; responsive.css shows them only at the widths where the sidebar or the details panel floats. */}
      {navOpen && <div className="app__backdrop app__backdrop--nav" onClick={() => useStore.setState({ navOpen: false })} aria-hidden />}
      {/* A view that cannot be drawn must not take the app with it: the boundary is keyed by view, so changing view starts it afresh. */}
      <ErrorBoundary key={view} onBack={() => useConfigUI.getState().setView('chat')}>
        {view === 'tasks' ? <TasksView /> : view === 'marketplace' ? <MarketplaceView /> : view === 'library' ? <LibraryView /> : view === 'schedule' ? <ScheduleView /> : view === 'threads' ? <ThreadsView /> : view === 'usage' ? <UsageView /> : view === 'vault' ? <VaultView /> : view === 'mail' ? <MailView /> : view === 'workflows' ? <WorkflowsView /> : <ChatView />}
      </ErrorBoundary>
      {detailsOpen && hasBot && view === 'chat' && <div className="app__backdrop app__backdrop--details" onClick={() => useStore.setState({ detailsOpen: false })} aria-hidden />}
      {detailsOpen && hasBot && view === 'chat' && <DetailsPanel />}
      <ErrorBoundary silent>
        <Toasts />
        {modal === 'create' && <CreateBotModal />}
        {modal === 'group' && <CreateGroupModal />}
        {modal === 'search' && <SearchModal />}
        {modal === 'apps' && <ConnectAppsModal />}
        {viewerOpen && <ComputerViewer />}
        <UndoDelete />
        <TeachBar />
        <ConfigLayer />
      </ErrorBoundary>
    </div>
  );
}

/**
 * The guided tour is a public page: it is shown before anything else, so it never asks for a
 * password and never calls the server.
 */
export function App() {
  if (typeof location !== 'undefined' && location.pathname.startsWith('/visite')) return <GuidedTour />;
  return <AppShell />;
}

function AppShell() {
  const authChecked = useStore((s) => s.authChecked);
  const user = useStore((s) => s.user);
  const gate = useStore((s) => s.gate);
  const client = useStore((s) => s.client);
  const bots = useStore((s) => s.bots);
  const [botsChecked, setBotsChecked] = useState(false);
  const [invite, setInvite] = useState(() => new URLSearchParams(location.search).get('invite'));
  useEffect(() => { useStore.getState().checkAuth(); }, []);
  // Someone who was given a Bot starts with it: their list is read once before the form is shown.
  useEffect(() => {
    if (!user || client || botsChecked) return;
    useStore.getState().loadBots().catch(() => {}).finally(() => setBotsChecked(true));
  }, [user, client, botsChecked]);
  // An invitation is the only thing on screen while it waits for an answer: it is what lets someone
  // in, before the password and before any account.
  if (invite) return <InvitePrompt onDone={() => setInvite(null)} />;
  if (!authChecked) return <div className="boot" />;
  if (!gate) return <Gate />;
  if (!user) return <SignIn />;
  const sharedWithMe = botsChecked && bots.some((b) => b.shared);
  // No client yet: the form comes first, unless a Bot was shared with this person.
  return client || sharedWithMe ? <Shell /> : <ClientOnboarding />;
}
