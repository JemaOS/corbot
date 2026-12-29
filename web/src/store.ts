import { create } from 'zustand';
import type { Bot, ComputerState, ConversationUsage, LiveState, Routine, Row, RowReaction, ServerEvent, User } from '@shared/types';
import { api, onSessionLost, type Client, type Thread } from './lib/api';
import { OVERLAY_DETAILS } from './lib/responsive';
import { forgetClientView } from './lib/clientView';

export type ModalKind = 'create' | 'search' | 'apps' | 'group' | null;

interface Transcript { generation: number; bySeq: Record<number, Row>; loaded: boolean; hasMore: boolean; loadingOlder: boolean }
/** What a row carries besides its text: the reactions on it and whether it is pinned. */
export interface RowMeta { reactions: RowReaction[]; pinned: boolean }

interface State {
  user: User | null;
  /** The client this account works for: one client, one project. Null until the form is filled in. */
  client: Client | null;
  /** What the client form starts with, when there is no client yet. */
  clientSuggestion: { name: string; project: string } | null;
  /** This tab was opened as a client by the owner: a banner says so and offers to leave. */
  clientView: boolean;
  devLogin: boolean;
  gate: boolean;
  gateRequired: boolean;
  /** Google sign-in runs through Composio; a server without it only has the email form. */
  googleLogin: boolean;
  authChecked: boolean;

  bots: Bot[];
  live: Record<string, LiveState>;
  /** Token usage of the open conversation, per Bot. */
  usage: Record<string, ConversationUsage>;
  selectedBotId: string | null;
  transcripts: Record<string, Transcript>;
  /** The conversations of each Bot, newest generation first. */
  threads: Record<string, Thread[]>;
  /** Reactions and pins, per Bot and row. */
  rowMeta: Record<string, Record<number, RowMeta>>;
  /** The last row the person saw per Bot: everything after it is shown as new. */
  lastSeen: Record<string, number>;
  routines: Record<string, Routine[]>;
  computer: ComputerState | null;
  /** Bumped on every `connections` event so open views can refetch. */
  connectionsVersion: number;
  sseConnected: boolean;
  /** The observer's sentences per Bot, newest last. */
  observer: Record<string, { text: string; at: number; error?: boolean }[]>;
  /** Whether the observer watches each Bot. */
  observerOn: Record<string, boolean>;

  detailsOpen: boolean;
  sidebarCollapsed: boolean;
  /** Narrow screens only: the sidebar is a drawer, and this says whether it is showing. Not saved. */
  navOpen: boolean;
  modal: ModalKind;
  viewerOpen: boolean;
  /** How the large computer view opens, and the mode it is in while open. */
  viewerMode: 'watch' | 'control';
  /** One line shown under the large computer view while the person is driving (e.g. a sign-in to finish). */
  viewerHint: string | null;
  /** The Bot just deleted, while it can still be brought back. */
  deletedBot: { id: string; name: string; until: number } | null;
  /** The Bot whose screen is being shown a task right now. */
  teaching: { botId: string } | null;

  checkAuth(): Promise<void>;
  createClient(input: { kind: 'client' | 'personal'; name: string; project: string; website?: string; notes?: string }): Promise<void>;
  setClient(client: Client | null): void;
  loadBots(): Promise<void>;
  selectBot(id: string): void;
  loadRows(id: string): Promise<void>;
  /** Fetch the token usage of a Bot's current (or given) conversation. */
  loadUsage(id: string, generation?: number): Promise<void>;
  /** Fetch the page of messages just before the oldest one held (long conversations are paged). */
  loadOlderRows(id: string): Promise<void>;
  loadRowMeta(id: string): Promise<void>;
  loadThreads(id: string): Promise<void>;
  openThread(id: string, generation: number): Promise<void>;
  startThread(id: string): Promise<void>;
  setRowMeta(botId: string, seq: number, meta: RowMeta): void;
  seeUpTo(botId: string, seq: number): void;
  loadRoutines(id: string): Promise<void>;
  loadComputer(): Promise<void>;
  upsertRows(botId: string, generation: number, rows: Row[]): void;
  handleEvent(ev: ServerEvent): void;
  setModal(m: ModalKind): void;
  set(p: Partial<State>): void;
}

const LS_SELECTED = 'corbot.selectedBot';
const LS_DETAILS = 'corbot.detailsOpen';
const LS_SIDEBAR = 'corbot.sidebarCollapsed';
const LS_SEEN = 'corbot.lastSeen';
const lsGet = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const lsJson = <T,>(k: string, fallback: T): T => { try { return JSON.parse(localStorage.getItem(k) ?? 'null') ?? fallback; } catch { return fallback; } };

// A lost app password or account session brings its own screen back, without closing the app.
onSessionLost((kind) => useStore.setState(kind === 'gate' ? { gate: false } : { user: null }));

export const useStore = create<State>((set, get) => ({
  user: null,
  client: null,
  clientSuggestion: null,
  clientView: false,
  devLogin: false,
  gate: true,
  gateRequired: false,
  googleLogin: true,
  authChecked: false,
  deletedBot: null,
  teaching: null,
  bots: [],
  live: {},
  usage: {},
  selectedBotId: lsGet(LS_SELECTED),
  transcripts: {},
  threads: {},
  rowMeta: {},
  lastSeen: lsJson<Record<string, number>>(LS_SEEN, {}),
  routines: {},
  computer: null,
  connectionsVersion: 0,
  sseConnected: false,
  observer: {},
  observerOn: {},
  // Below the three-column width the details panel covers the chat, so it starts closed there.
  detailsOpen: lsGet(LS_DETAILS) !== '0' && !(typeof window !== 'undefined' && window.matchMedia?.(OVERLAY_DETAILS).matches),
  sidebarCollapsed: lsGet(LS_SIDEBAR) === '1',
  navOpen: false,
  modal: null,
  viewerOpen: false,
  viewerMode: 'watch',
  viewerHint: null,

  async checkAuth() {
    try {
      const { user, gate, gateRequired, devLogin, features, client, suggestion, clientView } = await api.me();
      set({ user, gate: gate !== false, gateRequired: !!gateRequired, devLogin, googleLogin: features?.googleLogin !== false, client: client ?? null, clientSuggestion: suggestion ?? null, clientView: !!clientView, authChecked: true });
    } catch {
      // The server could not be reached: this says nothing about who we are. Keep it, and let the
      // connection banner say the app is offline instead of showing a sign-in form to someone signed in.
      set({ authChecked: true });
    }
  },

  setClient(client) { set({ client }); },

  async createClient(input) {
    const { client, botId } = await api.createClient(input);
    set({ client, clientSuggestion: null });
    await useStore.getState().loadBots();
    useStore.getState().selectBot(botId);
  },

  async loadBots() {
    const { bots, live } = await api.bots();
    const liveMap: Record<string, LiveState> = {};
    for (const l of live) liveMap[l.botId] = l;
    const sel = get().selectedBotId;
    const selectedBotId = sel && bots.some((b) => b.id === sel) ? sel : (bots.find((b) => b.isPrimary) ?? bots[0])?.id ?? null;
    set({ bots, live: liveMap });
    if (selectedBotId !== get().selectedBotId || !get().transcripts[selectedBotId ?? '']) {
      if (selectedBotId) get().selectBot(selectedBotId);
    }
  },

  selectBot(id) {
    set({ selectedBotId: id });
    lsSet(LS_SELECTED, id);
    const t = get().transcripts[id];
    if (!t?.loaded) get().loadRows(id).catch(console.error);
    get().loadThreads(id).catch(console.error);
    get().loadRoutines(id).catch(console.error);
    const bot = get().bots.find((b) => b.id === id);
    if (bot?.unread) api.markRead(id).catch(() => {});
  },

  async loadRows(id) {
    const { generation, rows, hasMore } = await api.rows(id);
    const bySeq: Record<number, Row> = {};
    for (const r of rows) bySeq[r.seq] = r;
    // Merge with anything that streamed in while we were fetching.
    const prev = get().transcripts[id];
    if (prev && prev.generation === generation) {
      for (const r of Object.values(prev.bySeq)) if (!bySeq[r.seq] || bySeq[r.seq].updatedSeq < r.updatedSeq) bySeq[r.seq] = r;
    }
    set((s) => ({ transcripts: { ...s.transcripts, [id]: { generation, bySeq, loaded: true, hasMore: prev && prev.generation === generation ? prev.hasMore : hasMore !== false, loadingOlder: false } } }));
    get().loadRowMeta(id).catch(console.error);
    if (import.meta.env.DEV && new URLSearchParams(location.search).has('fixtures')) {
      import('./dev/fixtures').then((m) => m.injectFixtures());
    }
  },

  async loadOlderRows(id) {
    const cur = get().transcripts[id];
    if (!cur || !cur.loaded || !cur.hasMore || cur.loadingOlder) return;
    const seqs = Object.keys(cur.bySeq).map(Number).filter((n) => Number.isFinite(n));
    const beforeSeq = seqs.length ? Math.min(...seqs) : undefined;
    if (!beforeSeq) return;
    set((s) => ({ transcripts: { ...s.transcripts, [id]: { ...cur, loadingOlder: true } } }));
    try {
      const { generation, rows, hasMore } = await api.rows(id, beforeSeq, 500);
      const now = get().transcripts[id];
      if (!now || now.generation !== generation) return;
      const bySeq = { ...now.bySeq };
      for (const r of rows) if (!bySeq[r.seq] || bySeq[r.seq].updatedSeq < r.updatedSeq) bySeq[r.seq] = r;
      set((s) => ({ transcripts: { ...s.transcripts, [id]: { ...now, bySeq, hasMore: hasMore !== false, loadingOlder: false } } }));
    } catch {
      const now = get().transcripts[id];
      if (now) set((s) => ({ transcripts: { ...s.transcripts, [id]: { ...now, loadingOlder: false } } }));
    }
  },

  async loadRowMeta(id) {
    const { meta } = await api.rowMeta(id);
    set((s) => ({ rowMeta: { ...s.rowMeta, [id]: meta } }));
  },

  setRowMeta(botId, seq, meta) {
    set((s) => ({ rowMeta: { ...s.rowMeta, [botId]: { ...(s.rowMeta[botId] ?? {}), [seq]: meta } } }));
  },

  seeUpTo(botId, seq) {
    const cur = get().lastSeen[botId] ?? 0;
    if (seq <= cur) return;
    const next = { ...get().lastSeen, [botId]: seq };
    set({ lastSeen: next });
    lsSet(LS_SEEN, JSON.stringify(next));
  },

  async loadThreads(id) {
    const { threads } = await api.threads(id);
    set((s) => ({ threads: { ...s.threads, [id]: threads } }));
  },

  /** Opens another conversation of the same Bot: the server moves the Bot, the view follows. */
  async openThread(id, generation) {
    await api.selectThread(id, generation);
    set((s) => ({ transcripts: { ...s.transcripts, [id]: { generation, bySeq: {}, loaded: false, hasMore: true, loadingOlder: false } } }));
    await get().loadRows(id);
    await get().loadThreads(id);
  },

  async startThread(id) {
    await api.newThread(id);
    await get().loadThreads(id);
  },

  async loadUsage(id, generation) {
    const u = await api.conversationUsage(id, generation);
    set((s) => ({ usage: { ...s.usage, [id]: u } }));
  },

  async loadRoutines(id) {
    const { routines } = await api.routines(id);
    set((s) => ({ routines: { ...s.routines, [id]: routines } }));
  },

  async loadComputer() {
    // A Bot that was shared runs on its owner's computer: that is the one to look at.
    const bot = get().bots.find((b) => b.id === get().selectedBotId);
    const { computer } = await api.computer(bot?.shared ? bot.id : undefined);
    set({ computer });
  },

  upsertRows(botId, generation, rows) {
    set((s) => {
      const prev = s.transcripts[botId];
      if (prev && generation < prev.generation) return {};
      const base: Transcript = !prev || generation > prev.generation ? { generation, bySeq: {}, loaded: prev?.loaded ?? false, hasMore: true, loadingOlder: false } : prev;
      const bySeq = { ...base.bySeq };
      for (const r of rows) {
        const cur = bySeq[r.seq];
        if (!cur || r.updatedSeq >= cur.updatedSeq) bySeq[r.seq] = r;
      }
      return { transcripts: { ...s.transcripts, [botId]: { ...base, generation, bySeq } } };
    });
  },

  handleEvent(ev) {
    const s = get();
    switch (ev.type) {
      case 'observer': {
        const list = [...(s.observer[ev.botId] ?? []), { text: ev.text, at: ev.at, error: ev.error }].slice(-40);
        set({ observer: { ...s.observer, [ev.botId]: list } });
        return;
      }
      case 'hello':
      case 'ping':
        return;
      case 'rows':
        s.upsertRows(ev.botId, ev.generation, ev.rows);
        return;
      case 'cleared': {
        const usage = { ...s.usage };
        delete usage[ev.botId];
        set((st) => ({ transcripts: { ...st.transcripts, [ev.botId]: { generation: ev.generation, bySeq: {}, loaded: true, hasMore: false, loadingOlder: false } }, usage }));
        get().loadThreads(ev.botId).catch(console.error);
        return;
      }
      case 'usage':
        set((s) => ({ usage: { ...s.usage, [ev.botId]: ev.usage } }));
        return;
      case 'row-meta': {
        const meta = { reactions: ev.reactions, pinned: ev.pinned };
        if (ev.reactions.length === 0 && !ev.pinned) {
          const cur = { ...(s.rowMeta[ev.botId] ?? {}) };
          delete cur[ev.seq];
          set({ rowMeta: { ...s.rowMeta, [ev.botId]: cur } });
        } else s.setRowMeta(ev.botId, ev.seq, meta);
        return;
      }
      case 'live':
        set((st) => ({ live: { ...st.live, [ev.state.botId]: ev.state } }));
        return;
      case 'roster':
        s.loadBots().catch(console.error);
        return;
      case 'bot': {
        const exists = s.bots.some((b) => b.id === ev.bot.id);
        // Opening a bot marks it read; keep the open bot at 0 unread.
        if (ev.bot.id === s.selectedBotId && ev.bot.unread > 0 && document.visibilityState === 'visible') api.markRead(ev.bot.id).catch(() => {});
        set((st) => ({ bots: exists ? st.bots.map((b) => (b.id === ev.bot.id ? ev.bot : b)) : [...st.bots, ev.bot] }));
        return;
      }
      case 'computer':
        set({ computer: ev.state });
        return;
      case 'routines':
        if (s.routines[ev.botId] || ev.botId === s.selectedBotId) s.loadRoutines(ev.botId).catch(console.error);
        return;
      case 'tasks':
      case 'memories':
        // Picked up by configStore.ts (Tasks view, Library/Tasks tabs, bot settings).
        window.dispatchEvent(new CustomEvent('corbot:event', { detail: ev }));
        return;
      case 'connections':
        set((st) => ({ connectionsVersion: st.connectionsVersion + 1 }));
        return;
      case 'signed-out':
        // Signed out on another device: this one follows at once. A client-view token goes with the sign-out.
        forgetClientView();
        set({ user: null });
        return;
    }
  },

  setModal(modal) { set({ modal }); },

  set(p) {
    if (p.detailsOpen !== undefined) lsSet(LS_DETAILS, p.detailsOpen ? '1' : '0');
    if (p.sidebarCollapsed !== undefined) lsSet(LS_SIDEBAR, p.sidebarCollapsed ? '1' : '0');
    set(p);
  },
}));

/** Rows for a bot, ordered by seq. */
export function sortedRows(t: Transcript | undefined): Row[] {
  if (!t) return [];
  return Object.values(t.bySeq).sort((a, b) => a.seq - b.seq);
}

export const displayName = (b: Pick<Bot, 'name' | 'label'>) => (b.label ? `${b.name} · ${b.label}` : b.name);

export function useSelectedBot(): Bot | undefined {
  return useStore((s) => s.bots.find((b) => b.id === s.selectedBotId));
}
