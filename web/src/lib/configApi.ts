import type { Bot, ComputerState, EngineInfo, EngineProvider, LibraryFile, Memory, Routine, Skill, Task, Toolkit } from '@shared/types';
import { ApiError } from './api';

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
    throw new ApiError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

export interface BotSettingsBundle {
  memories: Memory[];
  skills: Skill[];
  routines: Routine[];
  tasks: Task[];
  memory: { lastConsolidatedAt: number | null; usedTokens: number; compactAtTokens: number; lastCompaction: { method: string; created_at: number } | null };
}

export interface LibraryListing { status: 'ok' | 'asleep' | 'error'; path: string; files: LibraryFile[]; error?: string }

/** One file of the whole Library: which Bot it belongs to, where it is, what it is. */
export interface LibraryEntry { botId: string; botName: string; path: string; name: string; size: number; modifiedAt: number; kind: string }
/** A reusable skill of the account, and the Bots it has been added to. */
export interface LibrarySkill { id: string; name: string; description: string; body: string; createdAt: number; updatedAt: number; bots: string[] }
/** A saved secret. The value itself never leaves the server. */
export interface VaultItem { id: string; name: string; kind: string; username: string; url: string; bots: string[]; createdAt: number; updatedAt: number }
/** The provider and model of the account: every Bot without a choice of its own uses them. */
export interface AccountMemorySettings {
  maxMemories: number;
  reviewTurns: number;
  skillLearning: 'auto' | 'manual' | 'off';
  learnNavigation: boolean;
}

export interface AccountAiInfo { provider: string | null; model: string | null }
export interface AccountAiOverride { id: string; name: string; provider: string | null; model: string | null }
/** A subscription sign-in followed by the server (Hermes does the OAuth itself). */
export interface ProviderLoginState {
  id: string; provider: string;
  status: 'starting' | 'waiting' | 'success' | 'error' | 'cancelled';
  url: string | null; code: string | null; log: string; error: string | null; startedAt: number;
}

/** One folder of the Library: a placement over the files on disk, never a move. */
export interface LibFolder { id: string; botId: string; name: string; parentId: string | null; favorite: boolean; createdAt: number; deletedAt: number | null }
/** One file of a Bot, with how it can be shown inside the app. */
export interface LibFile { botId: string; botName: string; path: string; name: string; size: number; modifiedAt: number; kind: string; preview: string }
export interface TrashItem { key: string; botId: string; botName: string; name: string; size: number; deletedAt: number }
export interface LibraryState { files: LibFile[]; folders: LibFolder[]; placements: Record<string, string>; trash: TrashItem[]; free: number }
/** One change to the folders, checked the same way by the interface and by the server. */
export type LibraryAction =
  | { type: 'create'; botId: string; name: string; parentId?: string | null; fileKeys?: string[] }
  | { type: 'rename'; id: string; name: string }
  | { type: 'favorite'; id: string; favorite: boolean }
  | { type: 'move'; id: string; parentId: string | null }
  | { type: 'delete'; id: string }
  | { type: 'restore'; id: string }
  | { type: 'place'; fileKeys: string[]; folderId: string | null };

export interface ComputerDetails {
  computer: ComputerState;
  screens: { botId: string; screenId: string; lastUsedAt: number }[];
  hibernation: { idleMinutes: number; viewers: number; dryRun: boolean };
}

export type BotPatch = Partial<Pick<Bot, 'name' | 'label' | 'description' | 'instructions' | 'avatarShape' | 'avatarColor' | 'effort' | 'mode' | 'persistent'>>;

export const configApi = {
  settings: (botId: string) => req<BotSettingsBundle>('GET', `/bots/${botId}/settings`),
  library: () => req<{ files: LibraryEntry[] }>('GET', '/library'),
  libraryState: () => req<LibraryState>('GET', '/library'),
  libraryAction: (a: LibraryAction) => req<{ snapshot: { folders: LibFolder[]; placements: Record<string, string> } }>('POST', '/library/folders/action', a),
  deleteLibraryFile: (botId: string, path: string) => req<{ ok: true; trashKey: string }>('DELETE', '/library/file', { botId, path }),
  restoreTrash: (botId: string, key: string) => req<{ ok: true }>('POST', '/library/trash/restore', { botId, key }),
  emptyTrash: (botId: string) => req<{ ok: true }>('DELETE', `/library/trash?botId=${encodeURIComponent(botId)}`),
  verifiedSkills: () => req<{ skills: { id: string; name: string; description: string; body: string; category: string; icon: string; color: string; added: boolean }[] }>('GET', '/skills/verified'),
  addVerifiedSkill: (id: string) => req<{ ok: true }>('POST', `/skills/verified/${id}/add`),
  skillLibrary: () => req<{ skills: LibrarySkill[]; bots: { id: string; name: string; avatarShape?: string; avatarColor?: string }[] }>('GET', '/skills/library'),
  createLibrarySkill: (s: { name: string; description: string; body: string }) => req<{ skill: LibrarySkill }>('POST', '/skills/library', s),
  importLibrarySkill: (url: string) => req<{ skill: LibrarySkill }>('POST', '/skills/library/import', { url }),
  deleteLibrarySkill: (id: string) => req<{ ok: true }>('DELETE', `/skills/library/${id}`),
  addLibrarySkill: (id: string, botId: string) => req<{ ok: true }>('POST', `/skills/library/${id}/add`, { botId }),
  addLibrarySkills: (ids: string[], botIds: string[]) => req<{ ok: true; added: number }>('POST', '/skills/library/bulk-add', { ids, botIds }),
  deleteLibrarySkills: (ids: string[]) => req<{ ok: true; removed: number }>('POST', '/skills/library/bulk-delete', { ids }),
  vault: () => req<{ items: VaultItem[]; bots: { id: string; name: string }[] }>('GET', '/vault'),
  createVaultItem: (item: { name: string; kind: string; username: string; secret: string; url: string; bots: string[] }) => req<{ item: VaultItem }>('POST', '/vault', item),
  deleteVaultItem: (id: string) => req<{ ok: true }>('DELETE', `/vault/${id}`),
  updateBot: (botId: string, p: BotPatch) => req<{ bot: Bot }>('PATCH', `/bots/${botId}`, p),
  deleteBot: (botId: string) => req<{ ok: true; undoForMs: number }>('DELETE', `/bots/${botId}`),
  duplicateBot: (botId: string) => req<{ bot: Bot }>('POST', `/bots/${botId}/duplicate`),
  instructions: (botId: string) => req<{ text: string; version: number; history: { version: number; length: number; createdAt: number }[] }>('GET', `/bots/${botId}/instructions`),
  saveInstructions: (botId: string, text: string, baseVersion: number) => req<{ text: string; version: number; history: { version: number; length: number; createdAt: number }[] }>('PUT', `/bots/${botId}/instructions`, { text, baseVersion }),
  restoreInstructions: (botId: string, version: number) => req<{ text: string; version: number; history: { version: number; length: number; createdAt: number }[] }>('POST', `/bots/${botId}/instructions/restore`, { version }),
  setAccess: (botId: string, access: 'workspace' | 'ask' | 'full') => req<{ bot: Bot }>('POST', `/bots/${botId}/access`, { access }),
  undeleteBot: (botId: string) => req<{ bot: Bot }>('POST', `/bots/${botId}/undelete`),
  makePrimary: (botId: string) => req<{ ok: true }>('POST', `/bots/${botId}/primary`),
  fresh: (botId: string) => req<{ ok: true }>('POST', `/bots/${botId}/fresh`),

  deleteMemory: (id: string) => req<{ ok: true }>('DELETE', `/memories/${id}`),

  createSkill: (botId: string, s: Pick<Skill, 'name' | 'description' | 'body'>) => req<{ skill: Skill }>('POST', `/bots/${botId}/skills`, s),
  updateSkill: (id: string, s: Partial<Pick<Skill, 'name' | 'description' | 'body'>>) => req<{ skill: Skill }>('PATCH', `/skills/${id}`, s),
  deleteSkill: (id: string) => req<{ ok: true }>('DELETE', `/skills/${id}`),
  /** What the Bot wrote for itself while working: the skills of its own, beside the ones the person wrote. */
  learnedSkills: (botId: string) => req<{ skills: { name: string; description: string; folder: string; updatedAt: number }[] }>('GET', `/bots/${botId}/skills/learned`),
  deleteLearnedSkill: (botId: string, folder: string) => req<{ ok: true }>('DELETE', `/bots/${botId}/skills/learned?folder=${encodeURIComponent(folder)}`),
  /** The skill stores that already exist for agents, with what they hold. */
  skillStores: () => req<{ stores: { id: string; name: string; url: string; total: number; error: string | null; skills: { name: string; description: string; folder: string; raw: string }[] }[] }>('GET', '/skills/stores'),

  setRoutine: (id: string, enabled: boolean) => req<{ routine: Routine }>('PATCH', `/routines/${id}`, { enabled }),
  routine: (id: string) => req<{ routine: Routine }>('GET', `/routines/${id}`),
  runRoutine: (id: string) => req<{ ok: true; started: boolean; reason?: string }>('POST', `/routines/${id}/run`),
  editRoutine: (id: string, p: Record<string, unknown>) => req<{ routine: Routine }>('PATCH', `/routines/${id}/edit`, p),
  routineRuns: (id: string) => req<{ runs: { id: string; at: number; startedAt: number; late: boolean; status: string; reason: string | null; error: string | null; source: string; rowSeq: number | null }[] }>('GET', `/routines/${id}/runs`),
  createWebhook: (id: string, event?: string) => req<{ url: string; event: string | null }>('POST', `/routines/${id}/webhook`, { event }),
  deleteWebhook: (id: string) => req<{ ok: true }>('DELETE', `/routines/${id}/webhook`),
  deleteRoutine: (id: string) => req<{ ok: true }>('DELETE', `/routines/${id}`),

  tasks: () => req<{ tasks: Task[] }>('GET', '/tasks'),
  botTasks: (botId: string) => req<{ tasks: Task[] }>('GET', `/bots/${botId}/tasks`),

  files: (botId: string, path = '', wake = false) => req<LibraryListing>('GET', `/bots/${botId}/files?path=${encodeURIComponent(path)}${wake ? '&wake=1' : ''}`),
  downloadFile: (botId: string, path: string) => req<{ url: string }>('POST', `/bots/${botId}/files/download`, { path }),
  /** Rename, move or delete a file or a folder of a Bot's own library. */
  fileAction: (botId: string, a: { type: 'rename' | 'move' | 'delete'; path: string; name?: string; to?: string }) => req<{ ok: true; path?: string; trashKey?: string }>('POST', `/bots/${botId}/files/action`, a),
  /** The projects this Bot takes part in, with their tasks and who does each one. */
  botProjects: (botId: string) => req<{ projects: { id: string; name: string; leadBotId: string; leadName: string; closedAt: number | null; tasks: { id: string; title: string; note: string; state: string; botId: string | null; botName: string | null; handoffs: number }[] }[] }>('GET', `/bots/${botId}/projects`),
  stopProject: (projectId: string) => req<{ ok: true }>('POST', `/projects/${projectId}/stop`),
  /** The observer of a Bot: whether it watches, and with which model. */
  observer: (botId: string) => req<{ enabled: boolean; model: string | null; lang: string | null }>('GET', `/bots/${botId}/observer`),
  setObserver: (botId: string, p: { enabled?: boolean; model?: string | null; lang?: string | null }) => req<{ enabled: boolean; model: string | null; lang: string | null }>('POST', `/bots/${botId}/observer`, p),
  /** The apps connected to the account, and whether this Bot may use each of them. */
  botApps: (botId: string) => req<{ apps: { slug: string; name: string; logo: string; description: string; allowed: boolean }[] }>('GET', `/bots/${botId}/apps`),
  /** Take an app away from this Bot, give it back, or disconnect it for the whole account. */
  botApp: (botId: string, slug: string, body: { allowed?: boolean; disconnect?: boolean }) => req<{ ok: true; allowed?: boolean; disconnected?: boolean }>('POST', `/bots/${botId}/apps/${encodeURIComponent(slug)}`, body),
  /** Give another Bot what this one knows. Nothing is ever replaced. */
  transfer: (botId: string, body: { toBotId: string; skills: boolean; memories: boolean }) => req<{ ok: true; skills: number; memories: number }>('POST', `/bots/${botId}/transfer`, body),
  /** Empty a Bot's library: its files, its folders and its trash. */
  resetLibrary: (botId: string) => req<{ ok: true; files: number }>('POST', `/bots/${botId}/library/reset`),
  /** A new Bot made from a backup file. */
  importBackup: async (file: File) => {
    const res = await fetch('/api/backups/import', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/zip' }, body: file });
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = ((await res.json()) as { error?: string }).error ?? msg; } catch { /* not json */ }
      throw new ApiError(res.status, msg);
    }
    return res.json() as Promise<{ ok: true; bot: Bot }>;
  },

  computerDetails: () => req<ComputerDetails>('GET', '/computer/details'),
  wake: () => req<{ computer: ComputerState }>('POST', '/computer/ensure'),
  sleep: () => req<{ computer: ComputerState }>('POST', '/computer/suspend'),
  resetScreen: (botId: string) => req<{ ok: true }>('POST', `/bots/${botId}/screen/reset`),
  /** Tells the bot the person has stopped driving its screen. */
  handback: (botId: string) => req<{ ok: true }>('POST', `/bots/${botId}/handback`),
  /** The person starts driving the Bot's screen; its browser is followed when learn-navigation is on. */
  control: (botId: string) => req<{ ok: true }>('POST', `/bots/${botId}/control`),

  accountMemory: () => req<{ memory: AccountMemorySettings }>('GET', '/account/memory'),
  setAccountMemory: (p: Partial<AccountMemorySettings>) => req<{ memory: AccountMemorySettings }>('PATCH', '/account/memory', p),

  accountAi: () => req<{ ai: AccountAiInfo; providers: EngineProvider[]; overrides: AccountAiOverride[] }>('GET', '/account/ai'),
  setAccountAi: (p: { provider?: string | null; model?: string | null }) => req<{ ai: AccountAiInfo }>('PATCH', '/account/ai', p),
  accountAiKey: (provider: string, key: string) => req<{ providers: EngineProvider[] }>('POST', '/account/ai/key', { provider, key }),
  accountLogin: (provider: string) => req<{ id: string }>('POST', '/account/ai/login', { provider }),
  accountLoginState: (id: string) => req<ProviderLoginState>('GET', `/account/ai/login/${id}`),
  accountLoginInput: (id: string, text: string) => req<{ ok: true }>('POST', `/account/ai/login/${id}/input`, { text }),
  accountLoginCancel: (id: string) => req<{ ok: boolean }>('POST', `/account/ai/login/${id}/cancel`),
  engine: (botId: string) => req<{ engine: EngineInfo }>('GET', `/bots/${botId}/engine`),
  setEngine: (botId: string, p: { provider?: string | null; model?: string | null }) => req<{ engine: EngineInfo }>('PATCH', `/bots/${botId}/engine`, p),
  /** Opens the provider's sign-in flow in a terminal on the bot's screen. */
  engineKey: (botId: string, provider: string, key: string) => req<{ engine: EngineInfo }>('POST', `/bots/${botId}/engine/key`, { provider, key }),
  engineUrl: (botId: string, provider: string, url: string) => req<{ engine: EngineInfo }>('POST', `/bots/${botId}/engine/url`, { provider, url }),
  engineLogin: (botId: string, provider?: string) => req<{ ok: true }>('POST', `/bots/${botId}/engine/login`, provider ? { provider } : {}),
  restartEngine: (botId: string) => req<{ engine: EngineInfo }>('POST', `/bots/${botId}/engine/restart`),
  /** Stops the private screen the agent runs for itself, so its computer work shows on the screen in the app. */
  stopOwnScreen: (botId: string) => req<{ engine: EngineInfo }>('POST', `/bots/${botId}/engine/screen/stop`),

  policies: () => req<{ policies: { tool: string; mode: string }[] }>('GET', '/policies'),
  deletePolicy: (tool: string) => req<{ ok: true }>('DELETE', `/policies/${encodeURIComponent(tool)}`),

  /** Who a Bot is shared with, and the invitations that can still be opened. */
  shares: (botId: string) => req<{ shares: { id: string; userId: string; role: string; createdAt: number; email: string; name: string; quota: number; spent: number }[]; invites: { id: string; role: string; expiresAt: number; maxUses: number; usedCount: number; createdAt: number }[]; audit: { id: string; action: string; detail: string; createdAt: number; email: string | null; name: string | null }[] }>('GET', `/bots/${botId}/shares`),
  createInvite: (botId: string, role: 'collaborator' | 'admin' = 'collaborator') => req<{ id: string; role: string; token: string; expiresAt: number }>('POST', `/bots/${botId}/shares`, { role }),
  revokeShare: (botId: string, shareId: string) => req<{ ok: true }>('DELETE', `/bots/${botId}/shares/${encodeURIComponent(shareId)}`),
  /** Empty the recent activity of a Bot in one go. */
  clearActivity: (botId: string) => req<{ ok: true; removed: number }>('DELETE', `/bots/${botId}/audit`),
  setQuota: (botId: string, shareId: string, monthlyTokens: number) => req<{ ok: true; monthlyTokens: number }>('POST', `/bots/${botId}/shares/${encodeURIComponent(shareId)}/quota`, { monthlyTokens }),
  revokeInvite: (botId: string, inviteId: string) => req<{ ok: true }>('DELETE', `/bots/${botId}/shares/invites/${encodeURIComponent(inviteId)}`),
  acceptInvite: (token: string, who?: { name: string; email: string }) => req<{ bot: Bot; role: string; guest: boolean }>('POST', `/auth/invite/${encodeURIComponent(token)}`, who ?? {}),

  connectedApps: () => req<{ connectedApps?: Toolkit[]; connected: string[] }>('GET', '/apps?limit=1'),
  logout: () => req<{ ok: true }>('POST', '/auth/logout'),
};
