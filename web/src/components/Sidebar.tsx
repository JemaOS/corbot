import { memo, useCallback, useEffect, useState } from 'react';
import { useConfigUI } from '../configStore';
import { TasksIsland } from './config/TasksView';
import { MarketplaceIsland } from './config/MarketplaceView';
import { LibraryIsland } from './config/LibraryView';
import { ScheduleIsland } from './config/ScheduleView';
import { ThreadsIsland } from './config/ThreadsView';
import { MailIsland } from './config/MailView';
import { UsageIsland } from './config/UsageView';
import { VaultIsland } from './config/VaultView';
import { WorkflowsIsland } from './config/WorkflowsView';
import type { Bot } from '@shared/types';
import { BotAvatarFor } from '../avatar/BotAvatar';
import { displayName, useStore } from '../store';
import { serverText } from '../lib/phrases';
import { ClientCard } from './ClientCard';
import { api } from '../lib/api';
import { forgetClientView } from '../lib/clientView';
import { configApi } from '../lib/configApi';
import { t, useT } from '../i18n';
import { Icon } from './Icon';
import { LayoutGrid, PanelLeft, Plus, Search } from 'lucide-react';
import { Menu } from './Menu';
import { AnchoredMenu, anchorOf, type Anchor } from './AnchoredMenu';
import { NARROW, useMediaQuery } from '../lib/responsive';
import { shortcut } from '../lib/keys';

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

function previewFor(bot: Bot, running: boolean, awaiting: string | null, task: string | null) {
  if (awaiting) return t('Waiting for you: {what}', { what: awaiting });
  // While a task runs, the row says what the task is (its last message is no help then).
  if (running) return task?.trim() || t('Working…');
  return bot.lastPreview ? serverText(bot.lastPreview) : t('No messages yet');
}

const BotRow = memo(function BotRow({ bot, selected, running, awaiting, task, onSelect }: { bot: Bot; selected: boolean; running: boolean; awaiting: string | null; task: string | null; onSelect: (id: string) => void }) {
  const t = useT();
  const [menu, setMenu] = useState<Anchor | null>(null);
  const patch = async (p: Record<string, unknown>) => { await api.updateBot(bot.id, p).catch(() => {}); await useStore.getState().loadBots(); };
  const remove = async () => {
    try {
      const { undoForMs } = await configApi.deleteBot(bot.id);
      const st = useStore.getState();
      const rest = st.bots.filter((b) => b.id !== bot.id);
      st.set({ bots: rest, deletedBot: { id: bot.id, name: bot.name, until: Date.now() + Math.min(undoForMs, 60_000) }, selectedBotId: st.selectedBotId === bot.id ? (rest.find((b) => b.isPrimary)?.id ?? rest[0]?.id ?? null) : st.selectedBotId });
      st.loadBots().catch(() => {});
    } catch { /* the Bot stays */ }
  };
  return (
    <div className={`bot-row${selected ? ' is-selected' : ''}`}>
      <button type="button" className="bot-row__main" onClick={() => onSelect(bot.id)} aria-current={selected || undefined}>
        <span className="bot-row__avatar">
          <BotAvatarFor bot={bot} size={36} />
          {(running || awaiting || bot.unread > 0) && (
            <span className={`status-dot ${awaiting ? 'is-attention' : running ? 'is-working' : 'is-unread'}`} aria-label={awaiting ? t('Needs attention') : running ? t('Working') : t('Unread activity')} />
          )}
        </span>
        <span className="bot-row__text">
          <span className="bot-row__name">{displayName(bot)}</span>
          <span className="bot-row__preview">{previewFor(bot, running, awaiting, task)}</span>
        </span>
      </button>
      <button type="button" className="bot-row__more" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { const at = anchorOf(e.currentTarget); setMenu((v) => (v ? null : at)); }} aria-label={t('Bot actions')} aria-haspopup="menu" aria-expanded={!!menu}>
        <Icon name="more" size={13} opacity={0.6} />
      </button>
      <AnchoredMenu
        at={menu}
        onClose={() => setMenu(null)}
        items={[
            { label: t('New conversation'), onSelect: () => { void useStore.getState().startThread(bot.id); onSelect(bot.id); } },
            { label: bot.pinned ? t('Unpin') : t('Pin'), onSelect: () => patch({ pinned: !bot.pinned }) },
            { label: bot.unread > 0 ? t('Mark as read') : t('Mark as unread'), onSelect: () => (bot.unread > 0 ? api.markRead(bot.id) : api.markUnread(bot.id)).catch(() => {}) },
            { label: t('Duplicate'), onSelect: async () => { const { bot: copy } = await configApi.duplicateBot(bot.id).catch(() => ({ bot: null })); if (copy) { await useStore.getState().loadBots(); useStore.getState().selectBot(copy.id); } } },
            { label: t('Bot settings'), onSelect: () => useConfigUI.getState().openBotSettings(bot.id) },
            { label: t('Hide'), onSelect: () => patch({ hidden: true }) },
          ...(bot.isPrimary ? [] : [{ label: t('Delete'), danger: true, onSelect: remove }]),
        ]}
      />
    </div>
  );
});

/** Bots put out of sight, with the way back. */
function HiddenBots() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [bots, setBots] = useState<Bot[]>([]);
  const load = () => { api.hiddenBots().then((r) => setBots(r.bots)).catch(() => setBots([])); };
  useEffect(() => { load(); }, []);
  if (!bots.length) return null;
  return (
    <div className="bot-hidden">
      <button type="button" className="bot-hidden__toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {t('Hidden ({n})', { n: bots.length })}
      </button>
      {open && bots.map((b) => (
        <div key={b.id} className="bot-row is-hidden">
          <button type="button" className="bot-row__main" onClick={() => useStore.getState().selectBot(b.id)}>
            <span className="bot-row__avatar"><BotAvatarFor bot={b} size={28} /></span>
            <span className="bot-row__text"><span className="bot-row__name">{displayName(b)}</span></span>
          </button>
          <button type="button" className="link-btn" onClick={async () => { await api.updateBot(b.id, { hidden: false }).catch(() => {}); load(); await useStore.getState().loadBots(); }}>
            {t('Show')}
          </button>
        </div>
      ))}
    </div>
  );
}

export function Sidebar() {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const live = useStore((s) => s.live);
  const storeSelectedBotId = useStore((s) => s.selectedBotId);
  const inTasks = useConfigUI((s) => s.view === 'tasks');
  const selectedBotId = inTasks ? null : storeSelectedBotId; // nothing highlighted while the Tasks view is open
  const user = useStore((s) => s.user);
  // On narrow screens the sidebar is a drawer: always full size, and the toggle closes it.
  const narrow = useMediaQuery(NARROW);
  const collapsed = useStore((s) => s.sidebarCollapsed) && !narrow;
  const set = useStore((s) => s.set);
  const storeSelectBot = useStore((s) => s.selectBot);
  // Picking a bot (even the one already selected) leaves the Tasks view.
  const selectBot = useCallback((id: string) => { useConfigUI.getState().setView('chat'); storeSelectBot(id); useStore.setState({ navOpen: false }); }, [storeSelectBot]);
  const setModal = useStore((s) => s.setModal);
  const [accountMenu, setAccountMenu] = useState(false);
  // Someone who came from an invitation: the Bot they were given, and nothing of the account.
  const guest = useStore((s) => !!s.user?.guest);
  // In a client-view tab the session lives in this tab's token too: the sign-out revokes it and forgets it here.
  const logout = async () => { await api.logout().catch(() => {}); forgetClientView(); location.reload(); };

  const primary = bots.find((b) => b.isPrimary);
  const others = bots.filter((b) => !b.isPrimary).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  const mine = others.filter((b) => !b.shared);
  const sharedWithMe = others.filter((b) => b.shared);
  // Bots that want something come first, then the unread ones, then the pinned ones, then the rest.
  const groups = (() => {
    const by = (f: (b: Bot) => boolean) => mine.filter(f);
    const waiting = by((b) => !!live[b.id]?.awaiting?.reason);
    const unread = by((b) => !live[b.id]?.awaiting?.reason && b.unread > 0);
    const pinned = by((b) => !live[b.id]?.awaiting?.reason && b.unread === 0 && b.pinned);
    const rest = by((b) => !live[b.id]?.awaiting?.reason && b.unread === 0 && !b.pinned);
    return [
      { label: t('Waiting for you'), bots: waiting },
      { label: t('Unread'), bots: unread },
      { label: t('Pinned'), bots: pinned },
      { label: t('Bots'), bots: rest },
      // What other people entrusted to this person: never mixed with their own.
      { label: t('Shared with me'), bots: sharedWithMe },
    ].filter((g) => g.bots.length > 0);
  })();

  return (
    <aside className={`sidebar${collapsed ? ' is-collapsed' : ''}`}>
      <div className="sidebar__titlebar">
        <div className="sidebar__controls">
          {narrow ? (
            <button type="button" className="icon-btn icon-btn--plain" onClick={() => set({ navOpen: false })} aria-label={t('Close menu')} title={t('Close menu')}>
              <Icon name="close" opacity={0.66} />
            </button>
          ) : (
            <button type="button" className="icon-btn icon-btn--plain" onClick={() => set({ sidebarCollapsed: !collapsed })} aria-label={collapsed ? t('Expand sidebar') : t('Collapse sidebar')} title={t('Toggle sidebar ({keys})', { keys: shortcut('B') })}>
              <PanelLeft size={18} strokeWidth={1.7} opacity={0.66} aria-hidden />
            </button>
          )}
          {!collapsed && (
            <>
              <button type="button" className="icon-btn" onClick={() => setModal('search')} aria-label={t('Search')} title={t('Search ({keys})', { keys: shortcut('K') })}>
                <Search size={18} strokeWidth={1.7} opacity={0.66} aria-hidden />
              </button>
              {!guest && (
                <button type="button" className="icon-btn" onClick={() => setModal('create')} aria-label={t('New Bot')} title={t('New Bot')}>
                  <Plus size={18} strokeWidth={1.7} opacity={0.66} aria-hidden />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <div className="sidebar__scroll">
        {!collapsed && <ClientCard />}
        {primary && (
          <div className="pinned">
            <button type="button" className={`pinned__tile${selectedBotId === primary.id ? ' is-selected' : ''}`} onClick={() => selectBot(primary.id)} title={displayName(primary)}>
              <span className="pinned__avatar">
                <BotAvatarFor bot={primary} size={collapsed ? 44 : 60} star />
                {live[primary.id]?.isRunning && <span className="status-dot is-working pinned__dot" />}
              </span>
              {!collapsed && <span className="pinned__label">{displayName(primary)}</span>}
            </button>
          </div>
        )}
        <div className="bot-list">
          {collapsed ? (
            others.map((b) => (
              <button key={b.id} type="button" className={`bot-rail-item${selectedBotId === b.id ? ' is-selected' : ''}`} onClick={() => selectBot(b.id)} title={displayName(b)}>
                <BotAvatarFor bot={b} size={36} />
              </button>
            ))
          ) : (
            groups.map((g) => (
              <div key={g.label} className="bot-group">
                <div className="bot-group__label">{g.label}</div>
                {g.bots.map((b) => (
                  <BotRow key={b.id} bot={b} selected={selectedBotId === b.id} running={!!live[b.id]?.isRunning} awaiting={live[b.id]?.awaiting?.reason ?? null} task={live[b.id]?.task ?? null} onSelect={selectBot} />
                ))}
              </div>
            ))
          )}
          {!collapsed && <HiddenBots />}
          {!collapsed && !guest && others.length === 0 && (
            <button type="button" className="bot-list__empty" onClick={() => setModal('create')}>
              <span className="bot-list__empty-plus"><Plus size={14} strokeWidth={1.7} opacity={0.66} aria-hidden /></span>
              <span>
                <span className="bot-row__name">{t('Create a Bot')}</span>
                <span className="bot-row__preview">{t('Give it a job, like research or inbox triage')}</span>
              </span>
            </button>
          )}
        </div>
        {!guest && <div className="sidebar__islands">
          <TasksIsland />
          <MarketplaceIsland />
          <LibraryIsland />
          <ScheduleIsland />
          <ThreadsIsland />
          <MailIsland />
          <UsageIsland />
          <VaultIsland />
          <WorkflowsIsland />
        </div>}
      </div>

      <div className="sidebar__footer">
        <div className="sidebar__fade" />
        {!collapsed && (
          <div className="account">
            <button type="button" className="account__btn" onClick={() => setAccountMenu(!accountMenu)} aria-haspopup="menu" aria-expanded={accountMenu} title={user?.email}>
              <span className="account__initials">{initials(user?.name ?? user?.email ?? '')}</span>
              <span className="account__name">{user?.name ?? user?.email}</span>
            </button>
            {accountMenu && (
              <Menu
                placement="above"
                onClose={() => setAccountMenu(false)}
                items={guest
                  ? [{ label: t('Log out'), danger: true, onSelect: logout }]
                  : [
                    { label: t('Settings'), hint: shortcut(','), onSelect: () => useConfigUI.getState().openAppSettings() },
                    { label: t('Connect apps'), onSelect: () => setModal('apps') },
                    { label: t('Log out'), danger: true, onSelect: logout },
                  ]}
              >
                <div className="menu__header">{user?.email}</div>
              </Menu>
            )}
          </div>
        )}
        {!guest && (
          <button type="button" className="icon-btn icon-btn--bordered" onClick={() => setModal('apps')} aria-label={t('Connect apps')} title={t('Connect apps')}>
            <LayoutGrid size={18} strokeWidth={1.7} aria-hidden />
          </button>
        )}
      </div>
    </aside>
  );
}
