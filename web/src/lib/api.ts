import type { AgentTemplate, AgentTemplateSummary, Attachment, Bot, ComputerState, ConversationUsage, LiveState, Routine, Row, Toolkit, User, Task, RowReaction } from '@shared/types';

export interface RowMeta { reactions: RowReaction[]; pinned: boolean }
/** One conversation of a Bot: a generation of its rows, with what is known about it. */
export interface Thread { generation: number; title: string; createdAt: number; updatedAt: number; messages: number; archived: boolean; deleted: boolean; current: boolean }

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/**
 * The app password or the account session can end while the app is open (the server restarted, the
 * cookie expired). Whoever shows the right screen registers here; nothing else has to know.
 */
export type SessionLost = (kind: 'gate' | 'unauthenticated') => void;
let sessionLost: SessionLost | null = null;
export function onSessionLost(fn: SessionLost) { sessionLost = fn; }

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'include',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = ((await res.json()) as { error?: string }).error ?? msg; } catch { /* not json */ }
    if (res.status === 401 && (msg === 'gate' || msg === 'unauthenticated')) sessionLost?.(msg);
    throw new ApiError(res.status, msg);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export type ScreenInput =
  | { type: 'tap'; x: number; y: number; button?: 1 | 3 }
  | { type: 'scroll'; x: number; y: number; dy: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: string; repeat?: number };

export interface Client { id: string; kind: 'client' | 'personal'; name: string; project: string; website: string; notes: string; createdAt: number }
export interface ClientSummary extends Client { email: string; bots: number; openTasks: number; lastActivity: number; admin?: boolean; owner?: boolean }

export interface AppsResponse { apps: Toolkit[]; connected: string[]; connectedApps?: (Toolkit & { closed?: boolean })[]; categories: string[]; total: number }

/** One line of the calendar: a run that already happened, or a run the schedule promises. */
export interface ScheduleEntry {
  id: string;
  routineId: string;
  botId: string;
  botName: string;
  at: number;
  status?: string;
  error?: string | null;
  name?: string;
  description?: string;
}

/** What the Bots cost over a period, as the engine reported it. */
type UsageAgg = { turns: number; input: number; output: number; total: number; cost: number };
export interface UsageReport {
  days: number;
  currency: string;
  estimate: boolean;
  unknownPriceTurns: number;
  collectedSince: number | null;
  updatedAt: number | null;
  totals: UsageAgg & { durationMs: number };
  byProvider: (UsageAgg & { provider: string })[];
  byModel: (UsageAgg & { model: string; provider: string | null })[];
  byBot: (UsageAgg & { botId: string; name: string | null })[];
  byDay: { day: string; turns: number; total: number; cost: number }[];
  daily: { days: string[]; providers: string[]; totals: number[]; byProvider: number[][] };
}
export interface MailFolder { id: string; label: string; query: string }
export interface MailSummary { id: string; threadId: string; from: string; to: string; subject: string; snippet: string; at: number; unread: boolean; labels: string[] }
export interface MailMessage extends MailSummary { body: string; html: string | null; attachments: { name: string; size: number; type: string }[] }
/** What the Threads page shows: the conversations, what waits for the person, what is running. */
export interface ThreadsPage {
  threads: { botId: string; name: string; label: string; mode: string; kind: string; avatarShape: string; avatarColor: string; unread: number; lastActivityAt: number; preview: string; task: string | null; running: boolean; steps: number; activity: string | null; activityKind: string | null; caption: string | null; awaiting: { reason: string; since: number } | null; members: { id: string; name: string }[] }[];
  toHandle: { id: string; botId: string; botName: string; kind: 'task' | 'card'; title: string; note: string; since: number }[];
  inProgress: { botId: string; botName: string; title: string; note: string; detail: string; activityKind: string | null; caption: string | null; steps: number; since: number }[];
  done: { id: string; botId: string; botName: string; title: string; note: string; since: number }[];
}
/** A workflow: a chain of steps a Bot runs one after the other. */
export interface WorkflowStep { id: string; kind: string; botId: string | null; prompt: string }
export interface WorkflowField { name: string; type: 'string' | 'number' | 'boolean'; required: boolean; defaultValue?: string }
export interface WorkflowTrigger { kind: 'manual' | 'schedule' | 'webhook'; schedule?: string | null; timezone?: string | null; event?: string | null; token?: string | null }
export interface Workflow {
  id: string;
  name: string;
  description: string;
  createdAt: number;
  steps: WorkflowStep[];
  fields: WorkflowField[];
  triggers: WorkflowTrigger[];
  lastRun: { status: string; error: string | null; created_at: number } | null;
}
export interface ServerResources {
  at: number;
  host: { name: string; platform: string; arch: string; uptimeSeconds: number };
  node: { version: string; memory: number; uptimeSeconds: number };
  cpu: { model: string; cores: number; percent: number | null; load: { one: number; five: number; fifteen: number } };
  memory: { total: number; used: number; free: number; swapTotal: number; swapFree: number };
  disks: { key: string; label: string; dir: string; total: number; free: number; used: number }[];
  gpu: { model: string | null; driver: string | null; vramTotal: number | null; vramUsed: number | null; utilization: number | null; temperature: number | null; live: boolean };
}

export interface WorkflowRunStep { id: string; position: number; status: string; output: string | null; error: string | null; startedAt: number; endedAt: number | null }
export interface WorkflowRun { id: string; status: string; source: string; error: string | null; createdAt: number; updatedAt: number; steps: WorkflowRunStep[] }
export interface WorkflowVersion { version: number; createdAt: number; snapshot: { name: string; description: string; steps: { kind: string; prompt: string }[]; fields: WorkflowField[]; triggers: WorkflowTrigger[] } }
export interface WorkflowTemplate { id: string; name: string; description: string; steps: { kind: string; prompt: string }[] }

export interface RoomMember { id: string; name: string; label: string; avatarShape: string; avatarColor: string }

export const api = {
  me: () => req<{ user: User | null; clientView?: boolean; gate?: boolean; gateRequired?: boolean; devLogin: boolean; client?: Client | null; suggestion?: { name: string; project: string } | null; features?: { googleLogin?: boolean } }>('GET', '/auth/me'),
  createClient: (input: { kind: 'client' | 'personal'; name: string; project: string; website?: string; notes?: string }) => req<{ client: Client; botId: string }>('POST', '/clients/mine', input),
  updateClient: (input: { kind: 'client' | 'personal'; name: string; project: string; website?: string; notes?: string }) => req<{ client: Client }>('PATCH', '/clients/mine', input),
  deleteAccount: () => req<{ ok: true }>('DELETE', '/account'),
  clients: () => req<{ clients: ClientSummary[] }>('GET', '/clients'),
  /** Promote a client to administrator (they then see every client), or remove that role. */
  setClientAdmin: (id: string, admin: boolean) => req<{ ok: true; admin: boolean }>('POST', `/clients/${id}/admin`, { admin }),
  clientLink: (id: string) => req<{ url: string }>('POST', `/clients/${id}/link`),
  /** A per-tab link that opens this client in a new tab, leaving the owner's session alone. */
  clientOpen: (id: string) => req<{ url: string }>('POST', `/clients/${id}/open`),
  /** Delete a client completely: its account, Bots, files, memories, routines and screen. */
  deleteClient: (id: string) => req<{ ok: true }>('DELETE', `/clients/${id}`),
  openGate: (password: string) => req<{ ok: true }>('POST', '/auth/gate', { password }),
  devLogin: (email: string, name?: string) => req<{ ok: true }>('POST', '/auth/dev', { email, name }),
  /** Existing accounts, for the local sign-in list. Empty when dev sign-in is off. */
  accounts: () => req<{ accounts: { id: string; name: string; email: string; project: string; kind: 'client' | 'personal' | null; owner?: boolean; admin?: boolean }[] }>('GET', '/auth/accounts'),
  devAccount: (id: string) => req<{ ok: true }>('POST', '/auth/dev-account', { id }),
  /** Delete an account completely from the local sign-in list. */
  deleteClientAccount: (id: string) => req<{ ok: true }>('DELETE', `/auth/accounts/${id}`),
  logout: () => req<{ ok: true }>('POST', '/auth/logout'),
  /** Someone who accepted an invitation comes back with the email or the name they gave then. */
  guestLogin: (identifier: string) => req<{ ok: true }>('POST', '/auth/guest', { identifier }),
  version: () => req<{ current: string; latest: string | null; updateAvailable: boolean; url: string | null; updating: boolean }>('GET', '/version'),
  /** The machine running Corbot: CPU, memory, disks and graphics card. */
  resources: () => req<ServerResources>('GET', '/resources'),
  update: () => req<{ ok: true }>('POST', '/update'),

  bots: () => req<{ bots: Bot[]; live: LiveState[] }>('GET', '/bots'),
  hiddenBots: () => req<{ bots: Bot[] }>('GET', '/bots/hidden'),
  updateBot: (id: string, p: Record<string, unknown>) => req<{ bot: Bot }>('PATCH', `/bots/${id}`, p),
  schedule: (from: number, to: number, botId?: string) => req<{ runs: ScheduleEntry[]; upcoming: ScheduleEntry[]; routines: Routine[] }>('GET', `/schedule?from=${from}&to=${to}${botId ? `&botId=${encodeURIComponent(botId)}` : ''}`),
  routine: (id: string) => req<{ routine: Routine }>('GET', `/routines/${id}`),
  tasks: () => req<{ tasks: Task[] }>('GET', '/tasks'),
  threadsPage: () => req<ThreadsPage>('GET', '/threads'),
  mailFolders: (fresh = false) => req<{ folders: MailFolder[] }>('GET', `/mail/folders${fresh ? '?fresh=1' : ''}`),
  mailMessages: (folder: string, q = '', fresh = false) => req<{ messages: MailSummary[] }>('GET', `/mail/messages?folder=${encodeURIComponent(folder)}${q ? `&q=${encodeURIComponent(q)}` : ''}${fresh ? '&fresh=1' : ''}`),
  mailMessage: (id: string, fresh = false) => req<{ message: MailMessage }>('GET', `/mail/messages/${encodeURIComponent(id)}${fresh ? '?fresh=1' : ''}`),
  mailSend: (p: { to: string; subject?: string; body: string; threadId?: string }) => req<{ ok: true }>('POST', '/mail/send', p),
  mailMarkRead: (id: string, threadId: string) => req<{ ok: true }>('POST', `/mail/messages/${encodeURIComponent(id)}/read`, { threadId }),
  usage: (days: number, botId?: string) => req<UsageReport>('GET', `/usage?days=${days}${botId ? `&botId=${encodeURIComponent(botId)}` : ''}`),
  conversationUsage: (botId: string, conversation?: number) => req<ConversationUsage>('GET', `/bots/${encodeURIComponent(botId)}/usage${conversation !== undefined ? `?conversation=${conversation}` : ''}`),
  workflows: () => req<{ workflows: Workflow[]; templates: WorkflowTemplate[] }>('GET', '/workflows'),
  createWorkflow: (input: { templateId?: string; name?: string; description?: string; steps?: { kind: string; prompt: string }[]; botId?: string }) => req<{ id: string }>('POST', '/workflows', input),
  deleteWorkflow: (id: string) => req<{ ok: true }>('DELETE', `/workflows/${id}`),
  runWorkflow: (id: string, answers?: Record<string, unknown>) => req<{ runId: string }>('POST', `/workflows/${id}/run`, { answers }),
  workflow: (id: string) => req<{ workflow: Workflow }>('GET', `/workflows/${id}`),
  updateWorkflow: (id: string, p: Partial<Workflow>) => req<{ workflow: Workflow }>('PATCH', `/workflows/${id}`, p),
  workflowRuns: (id: string) => req<{ runs: WorkflowRun[] }>('GET', `/workflows/${id}/runs`),
  stopWorkflowRun: (runId: string) => req<{ ok: true }>('POST', `/workflow-runs/${runId}/stop`),
  retryWorkflowRun: (runId: string) => req<{ runId: string }>('POST', `/workflow-runs/${runId}/retry`),
  workflowVersions: (id: string) => req<{ versions: WorkflowVersion[] }>('GET', `/workflows/${id}/versions`),
  restoreWorkflowVersion: (id: string, version: number) => req<{ workflow: Workflow }>('POST', `/workflows/${id}/versions/${version}/restore`),
  exportWorkflow: (id: string) => req<{ workflow: Record<string, unknown> }>('GET', `/workflows/${id}/export`),
  importWorkflow: (file: Record<string, unknown>) => req<{ workflow: Workflow }>('POST', '/workflows/import', file),
  createBot: (b: Pick<Bot, 'name' | 'avatarShape' | 'avatarColor' | 'mode'>) => req<{ bot: Bot }>('POST', '/bots', b),
  /** Ready-made agents: the list, one of them in full, and adding one to this account. */
  marketplaceAgents: () => req<{ agents: AgentTemplateSummary[]; categories: string[] }>('GET', '/marketplace/agents'),
  marketplaceAgent: (id: string) => req<{ agent: AgentTemplate }>('GET', `/marketplace/agents/${id}`),
  installMarketplaceAgent: (id: string, name?: string) => req<{ bot: Bot; skills: number; routines: number }>('POST', `/marketplace/agents/${id}/install`, name ? { name } : {}),
  marketplaceTeams: () => req<{ teams: { id: string; name: string; description: string; agents: { id: string; name: string; label: string; description: string }[]; missing: string[] }[]; installs: { id: string; packId: string; bots: number; createdAt: number }[]; room: number; bots: number }>('GET', '/marketplace/teams'),
  installTeam: (id: string) => req<{ ok: true; installId: string; added: number; skipped: number; reason: string | null; bots: Bot[] }>('POST', `/marketplace/teams/${id}/install`),
  undoTeam: (installId: string) => req<{ ok: true; removed: number }>('POST', `/marketplace/teams/${installId}/undo`),
  markRead: (id: string) => req<{ ok: true }>('POST', `/bots/${id}/read`),
  rows: (id: string, beforeSeq?: number, limit = 200) => req<{ generation: number; rows: Row[]; hasMore?: boolean }>('GET', `/bots/${id}/rows?limit=${limit}${beforeSeq ? `&beforeSeq=${beforeSeq}` : ''}`),
  send: (id: string, text: string, attachments: Attachment[] = [], quoteSeq?: number) => req<{ row: Row }>('POST', `/bots/${id}/messages`, { text, attachments, quoteSeq }),
  rowMeta: (id: string) => req<{ meta: Record<number, RowMeta> }>('GET', `/bots/${id}/rows-meta`),
  react: (id: string, seq: number, emoji: string) => req<{ reactions: RowReaction[] }>('POST', `/bots/${id}/rows/${seq}/reactions`, { emoji }),
  pin: (id: string, seq: number) => req<{ ok: true }>('POST', `/bots/${id}/rows/${seq}/pin`),
  unpin: (id: string, seq: number) => req<{ ok: true }>('DELETE', `/bots/${id}/rows/${seq}/pin`),
  deleteRow: (id: string, seq: number) => req<{ ok: true }>('DELETE', `/bots/${id}/rows/${seq}`),
  markUnread: (id: string) => req<{ ok: true }>('POST', `/bots/${id}/unread`),
  searchRows: (id: string, q: string) => req<{ results: { seq: number; createdAt: number; role: string; snippet: string }[] }>('GET', `/bots/${id}/rows/search?q=${encodeURIComponent(q)}`),
  searchAll: (q: string) => req<{ results: { botId: string; botName: string; seq: number; createdAt: number; role: string; snippet: string }[] }>('GET', `/search?q=${encodeURIComponent(q)}`),
  /** Put one file on the bot's computer, for the next message. */
  async attach(id: string, file: File, signal?: AbortSignal): Promise<Attachment> {
    const res = await fetch(`/api/bots/${id}/attachments?name=${encodeURIComponent(file.name || 'file')}`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/octet-stream' }, body: file, signal,
    });
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = ((await res.json()) as { error?: string }).error ?? msg; } catch { /* not json */ }
      throw new ApiError(res.status, msg);
    }
    return ((await res.json()) as { attachment: Attachment }).attachment;
  },
  interrupt: (id: string) => req<{ ok: true }>('POST', `/bots/${id}/interrupt`),
  /** The pilot: whether freefall is there, whether it is on for this Bot, and which mode. */
  pilot: (id: string) => req<{ available: boolean; mode: 'off' | 'live'; live: boolean; running: boolean }>('GET', `/bots/${id}/pilot`),
  setPilot: (id: string, mode: 'off' | 'live', live = false) => req<{ available: boolean; mode: 'off' | 'live'; live: boolean; running: boolean }>('POST', `/bots/${id}/pilot`, { mode, live }),
  /** Stop everything: the turn, the queue, and the engine itself. */
  stopEverything: (id: string) => req<{ ok: true }>('POST', `/bots/${id}/stop`),
  fresh: (id: string) => req<{ ok: true }>('POST', `/bots/${id}/fresh`),
  threads: (id: string, deleted = false) => req<{ current: number; threads: Thread[] }>('GET', `/bots/${id}/threads${deleted ? '?deleted=1' : ''}`),
  newThread: (id: string) => req<{ generation: number }>('POST', `/bots/${id}/threads`),
  selectThread: (id: string, gen: number) => req<{ generation: number }>('POST', `/bots/${id}/threads/${gen}/select`),
  patchThread: (id: string, gen: number, p: { title?: string; archived?: boolean; deleted?: boolean }) => req<{ current: number; threads: Thread[] }>('PATCH', `/bots/${id}/threads/${gen}`, p),
  /** Teaching a task: the person shows it on the Bot's screen, then stops. */
  teachStart: (id: string) => req<{ ok: true; steps: number }>('POST', `/bots/${id}/teach/start`),
  teachRecord: (id: string, step: { type: 'tap' | 'scroll' | 'text' | 'key'; x?: number; y?: number; key?: string }) => req<{ ok: true }>('POST', `/bots/${id}/teach/record`, step),
  teachStop: (id: string) => req<{ ok: true; steps: number }>('POST', `/bots/${id}/teach/stop`),

  approve: (approvalId: string, decision: 'allow' | 'always' | 'deny') => req<{ ok: true }>('POST', `/approvals/${approvalId}`, { decision }),
  answer: (id: string, seq: number, answer: string) => req<{ ok: true }>('POST', `/bots/${id}/cards/${seq}/answer`, { answer }),
  dismiss: (id: string, seq: number) => req<{ ok: true }>('POST', `/bots/${id}/cards/${seq}/dismiss`),

  routines: (id: string) => req<{ routines: Routine[] }>('GET', `/bots/${id}/routines`),
  setRoutine: (rid: string, enabled: boolean) => req<{ routine: Routine }>('PATCH', `/routines/${rid}`, { enabled }),

  /** The computer of the account, or of a Bot's owner when that Bot was shared with this person. */
  computer: (botId?: string) => req<{ computer: ComputerState }>('GET', botId ? `/bots/${botId}/computer` : '/computer'),
  ensureComputer: (botId?: string) => req<{ computer: ComputerState }>('POST', botId ? `/bots/${botId}/computer/ensure` : '/computer/ensure'),
  /** Empty what every Bot keeps on its computer: its files, its browser profile and the windows left open. */
  wipeComputers: () => req<{ ok: true; bots: number; files: number }>('POST', '/computer/wipe'),
  /** A tap, scroll, text or key from a phone, played on the bot's screen. x and y are fractions (0..1). */
  screenInput: (botId: string, input: ScreenInput) => req<{ ok: true; keyboard?: boolean }>('POST', `/bots/${botId}/input`, input),

  apps: (search = '', category = '') => req<AppsResponse>('GET', `/apps?search=${encodeURIComponent(search)}&category=${encodeURIComponent(category)}`),
  connect: (slug: string, botId?: string, seq?: number) => req<{ redirectUrl: string }>('POST', `/apps/${slug}/connect`, { botId, seq }),
  connectAppKey: (slug: string, key: string, bots: string[]) => req<{ ok: true; connected: true }>('POST', `/apps/${slug}/key`, { key, bots }),
  disconnect: (slug: string) => req<{ ok: true }>('DELETE', `/apps/${slug}`),
  resetPolicy: (tool: string) => req<{ ok: true }>('DELETE', `/policies/${encodeURIComponent(tool)}`),
  app: (slug: string) => req<{ app: Toolkit; bots: { id: string; name: string; allowed: boolean }[]; policies: { tool: string; mode: string }[] }>('GET', `/apps/${slug}`),
  setAppAccess: (slug: string, botId: string, allowed: boolean) => req<{ ok: true }>('POST', `/apps/${slug}/access`, { botId, allowed }),
  status: () => req<{ ok: boolean; version: string; checkedAt: string; checks: { id: string; label: string; ok: boolean; detail: string }[] }>('GET', '/status'),
  diagnostics: () => req<Record<string, unknown>>('GET', '/diagnostics'),
  webhooks: () => req<{ webhooks: { id: string; name: string; botId: string | null; workflowId: string | null; createdAt: number }[] }>('GET', '/webhooks'),
  createWebhook: (p: { name?: string; botId?: string }) => req<{ id: string; secret: string; url: string }>('POST', '/webhooks', p),
  deleteWebhook: (id: string) => req<{ ok: true }>('DELETE', `/webhooks/${id}`),

  roomMembers: (id: string) => req<{ members: RoomMember[] }>('GET', `/rooms/${id}/members`),
  setRoomMembers: (id: string, botIds: string[]) => req<{ ok: true; members: string[] }>('PUT', `/rooms/${id}/members`, { botIds }),
  createRoom: (name: string, botIds: string[]) => req<{ id: string }>('POST', '/rooms', { name, botIds }),
};

/** Open a Composio redirect in a centered popup. */
export function openPopup(url: string) {
  const w = 520, h = 680;
  const left = window.screenX + (window.outerWidth - w) / 2;
  const top = window.screenY + (window.outerHeight - h) / 2;
  return window.open(url, 'corbot-connect', `width=${w},height=${h},left=${left},top=${top}`);
}
