// Shared API contract between server and web (web imports these as types only).

/** The body a bot's eye sits in (drawn in eye.ts). */
export type AvatarShape = import('./eye.js').BodyId;

export type AvatarColor =
  | 'black' | 'brown' | 'red' | 'orange' | 'yellow' | 'green' | 'cyan' | 'blue' | 'violet' | 'magenta' | 'gray';

export interface User { id: string; email: string; name: string; avatarUrl: string | null; /** Came from an invitation, without an account of their own. */ guest?: boolean }

export interface Bot {
  /** Shared with this person by another account: it is not theirs. */
  shared?: boolean;
  /** What a person may do with a Bot that was shared with them. */
  sharedRole?: 'admin' | 'collaborator';
  id: string;
  name: string;
  label: string;
  description: string;
  instructions: string;
  avatarShape: AvatarShape;
  avatarColor: AvatarColor;
  mode: 'personal' | 'teammate';
  isPrimary: boolean;
  /** 'room' = group chat (members answer instead of the bot itself). */
  kind?: 'agent' | 'room';
  pinned: boolean;
  /** What the Bot may do on its own: nothing that changes anything, only after an approval, or anything. */
  access: 'workspace' | 'ask' | 'full';
  effort: 'low' | 'medium' | 'high' | 'xhigh';
  /** Persistent mode: the Bot keeps working until it judges the work finished. */
  persistent?: boolean;
  /** Pilot mode (the on-screen pilot): off, or live while it drives the screen instead of the agent. */
  pilot?: 'off' | 'live';
  /** The pilot's live (realtime) mode instead of the turn-by-turn one. */
  pilotLive?: boolean;
  /** Voice chat settings: xAI voice id, speed multiplier (0.7–1.5), BCP-47 language or 'auto'. */
  voice: string;
  voiceSpeed: number;
  voiceLanguage: string;
  /** Hermes engine: model id and provider for this bot; null = the engine's default. */
  model: string | null;
  provider: string | null;
  generation: number;
  unread: number;
  lastPreview: string | null;
  lastActivityAt: number;
  createdAt: number;
}

/** A transcript row. `seq` orders rows; `updatedSeq` is a per-bot revision counter (rows are rewritten while streaming). */
export interface Row {
  botId: string;
  generation: number;
  seq: number;
  updatedSeq: number;
  kind: RowKind;
  body: RowBody;
  createdAt: number;
}

export type RowKind = 'message' | 'tool-call' | 'card' | 'event' | 'notice';

export type RowBody =
  | MessageBody
  | ToolCallBody
  | CardBody
  | EventBody
  | NoticeBody;

export interface MessageBody {
  type: 'message';
  role: 'user' | 'assistant';
  text: string;
  streaming?: boolean;
  /** Set when a message came from another bot, a routine or a voice call rather than the user typing. */
  from?: { kind: 'bot' | 'routine' | 'voice'; id: string; name: string };
  citations?: { url: string; title?: string }[];
  /** Files of the message: uploads the person added (see attachments.ts) or Library files the Bot attached to its reply. */
  attachments?: Attachment[];
  /** The message this one answers, kept short. */
  quote?: { seq: number; text: string; name?: string };
  /** Set when the message was deleted: it leaves the conversation and shows nothing. */
  deleted?: boolean;
  /** How fast the turn that produced this answer ran, set once that turn is done. */
  turnUsage?: { outputTokens: number; durationMs: number; tokensPerSecond: number };
}

/** One emoji on a message, how many people put it there, and whether the reader did. */
export interface RowReaction { emoji: string; count: number; mine: boolean }

/** A file added to a message. `path` is relative to the bot's Library folder. */
export interface Attachment { name: string; path: string; size: number }

export interface ToolCallBody {
  type: 'tool-call';
  callId: string;
  name: string;
  /** Human phrase, e.g. "Clicking on screen". */
  label: string;
  status: 'running' | 'done' | 'error' | 'awaiting-approval' | 'denied';
  args?: unknown;
  summary?: string;
  /** Data URL thumbnail for computer actions. */
  screenshot?: string;
}

export type CardBody =
  | {
      type: 'card';
      card: 'approval';
      approvalId: string;
      title: string;
      detail: string;
      tool: string;
      toolkit?: string;
      toolkitName?: string;
      logo?: string;
      args: unknown;
      status: 'pending' | 'allowed' | 'always' | 'denied' | 'expired';
    }
  | {
      type: 'card';
      card: 'question';
      question: string;
      options: string[];
      status: 'pending' | 'answered' | 'dismissed';
      answer?: string;
    }
  | {
      type: 'card';
      card: 'connect';
      toolkit: string;
      toolkitName: string;
      logo?: string;
      /** What the app does, from the catalogue ("Search, read, draft, and manage email."). */
      description?: string;
      reason: string;
      status: 'pending' | 'connected' | 'skipped';
    }
  | {
      type: 'card';
      card: 'draft';
      channel: 'email' | 'slack' | 'message';
      to: string;
      subject?: string;
      text: string;
      approvalId: string;
      status: 'pending' | 'sent' | 'discarded';
    };

export interface EventBody {
  type: 'event';
  event: 'routine-created' | 'routine-updated' | 'routine-run' | 'task-changed' | 'bot-message' | 'need-help' | 'conversation-cleared' | 'computer' | 'voice-call' | 'pilot';
  text: string;
  ref?: string;
  /** voice-call only: the call record (set on the end-of-call row). */
  call?: VoiceCallRecord;
}

export interface VoiceCallRecord {
  id: string;
  phase: 'started' | 'ended';
  durationMs?: number;
  summary?: string;
  transcript?: { role: 'user' | 'assistant'; text: string }[];
  tasks?: string[];
}

export interface VoiceOption { id: string; name: string; gender?: string }

export interface NoticeBody { type: 'notice'; text: string; tone?: 'info' | 'warn' | 'error' }

export type ActivityKind =
  | 'thinking' | 'working' | 'searching_web' | 'reading_web' | 'browsing_web' | 'on_its_computer'
  | 'running_commands' | 'waiting_on_command' | 'messaging_named' | 'connecting_service'
  | 'waiting_for_you' | 'drafting_file' | 'remembering' | 'piloting';

export interface LiveState {
  botId: string;
  isRunning: boolean;
  activity: { kind: ActivityKind; detail?: string; since: number } | null;
  awaiting: { reason: string; since: number } | null;
  startedAt: number | null;
  /** Short line from the model's live reasoning, shown next to "Thinking". */
  caption?: string | null;
  /** Tool calls made so far in the current turn. */
  steps?: number;
  /** What the current work is about (the request being carried out), shown as its title in the lists. */
  task?: string | null;
}

export interface Routine {
  id: string; botId: string; name: string; prompt: string; schedule: string; timezone: string;
  enabled: boolean; nextRunAt: number | null; lastRunAt: number | null; description: string;
  /** A routine that runs once: the moment it runs at, and nothing after. */
  onceAt: number | null;
  /** What happens when the Bot is already busy: wait for its turn, or skip this occurrence. */
  busyPolicy: 'wait' | 'skip';
  /** What happens to an occurrence that passed while the server was off: skip it, or run it once. */
  missedPolicy: 'skip' | 'run_once';
  /** The most tokens the Bot may use in a day before this routine is skipped. Null: no limit. */
  maxDailyTokens: number | null;
  /** Set when a webhook can start this routine; the URL is built from it. */
  hasWebhook: boolean;
  webhookEvent: string | null;
}

export interface Task {
  id: string;
  botId: string;
  title: string;
  /** working / waiting on you / done from a Bot's own list; open / blocked / stopped for a project's tasks. */
  state: 'working' | 'needs_input' | 'done' | 'open' | 'blocked' | 'stopped';
  note: string;
  updatedAt: number;
  /** Set when the task belongs to a project (the shared board of several Bots). */
  projectId?: string;
  projectName?: string;
}

export interface Memory { id: string; botId: string; text: string; createdAt: number; source?: 'chat' | 'learned' }

export interface Skill { id: string; botId: string; name: string; description: string; body: string; createdAt: number; updatedAt: number }

export interface LibraryFile { name: string; size: number; modifiedAt: number; isDir: boolean }

export interface ComputerState {
  status: 'absent' | 'creating' | 'starting' | 'running' | 'suspending' | 'suspended' | 'resuming' | 'error' | 'stopped';
  error: string | null;
  /** One screen per bot on the shared computer. width/height are the screen's pixel size. */
  screens: { botId: string; screenId: string; width?: number; height?: number }[];
  /** How many bots can have their own screen at once. */
  maxScreens?: number;
}

/** What kind of models a provider serves: general, mixed with uncensored ones, uncensored only, or local. */
export type ProviderCategory = 'standard' | 'mixed' | 'uncensored' | 'local';

/** A model provider Hermes can use (subscription sign-in or API key). */
export interface EngineProvider {
  id: string;
  name: string;
  kind: 'subscription' | 'api_key';
  /** Catalogue type, when it is worth telling apart (uncensored models, local servers). */
  category?: ProviderCategory;
  connected: boolean;
  /** Every model id this provider offers, the recommended ones first. Empty until it is connected. */
  models: string[];
  /** Name of the setting that holds this provider's API key, when it is connected by pasting a key. */
  keyEnv: string | null;
  /** Address of the provider's server, for the providers that run on a machine and can be pointed elsewhere. */
  url?: string;
  /** An address that answers from the Bots' computer when the one in force does not. */
  suggestion?: string;
  /** The server does not answer at this address from the Bots' computer. */
  unreachable?: boolean;
  /** The server runs on a machine and takes any key. */
  local?: boolean;
}

/** The Hermes agent that runs one bot. */
export interface EngineInfo {
  botId: string;
  /** Hermes profile name ('default' for the primary bot). */
  profile: string;
  status: 'ready' | 'starting' | 'stopped' | 'error';
  error: string | null;
  model: string | null;
  provider: string | null;
  version: string | null;
  providers: EngineProvider[];
  /** Hermes is running a private screen of its own for this agent, so its computer work is not on the screen the app shows. */
  ownScreen: boolean;
}

export interface Toolkit {
  slug: string; name: string; logo?: string; description?: string; categories: string[];
  managedAuth: boolean; noAuth: boolean; connected: boolean;
  /** It can be connected with an API key the person types (kept in the Vault); and/or with its own sign-in. */
  apiKey?: boolean; oauth?: boolean;
}

/** Server-sent events on GET /api/events */
export type ServerEvent =
  | { type: 'hello'; serverTime: number }
  | { type: 'rows'; botId: string; generation: number; rows: Row[] }
  | { type: 'cleared'; botId: string; generation: number }
  | { type: 'usage'; botId: string; generation: number; usage: ConversationUsage }
  | { type: 'live'; state: LiveState }
  | { type: 'roster' }
  | { type: 'bot'; bot: Bot }
  | { type: 'computer'; state: ComputerState }
  | { type: 'routines'; botId: string }
  | { type: 'tasks'; botId: string }
  | { type: 'memories'; botId: string }
  | { type: 'skills'; botId: string }
  | { type: 'connections' }
  | { type: 'signed-out' }
  | { type: 'row-meta'; botId: string; generation: number; seq: number; reactions: RowReaction[]; pinned: boolean }
  | { type: 'observer'; botId: string; text: string; at: number; error?: boolean }
  | { type: 'ping' };

/** Token usage of one model on one side of a conversation. */
export interface ConversationUsageModel {
  provider: string | null;
  gateway: string;
  model: string;
  steps: number;
  turns: number;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  hitRate: number;
  durationMs: number;
  tokensPerSecond: number;
}

/** One provider group (a gateway) in the usage details of a conversation. */
export interface ConversationUsageGroup {
  provider: string | null;
  gateway: string;
  steps: number;
  turns: number;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  hitRate: number;
  durationMs: number;
  tokensPerSecond: number;
  models: ConversationUsageModel[];
}

/** What the current conversation cost, grouped by provider and model. */
export interface ConversationUsage {
  botId: string;
  conversation: number;
  steps: number;
  turns: number;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  hitRate: number;
  durationMs: number;
  tokensPerSecond: number;
  groups: ConversationUsageGroup[];
}

// ---------- marketplace: ready-made agents ----------

/** A skill that comes with a template. Same shape as the skills the app stores for a bot. */
export interface AgentTemplateSkill { name: string; description: string; body: string }

/** A cron routine that comes with a template. Event routines have no schedule to copy, so they are not templated. */
export interface AgentTemplateRoutine { name: string; prompt: string; schedule: string; timezone: string; description?: string }

/** A bot someone can add in one click: what it looks like, what it is told, the skills and routines it starts with. */
export interface AgentTemplate {
  id: string;
  name: string;
  label: string;
  description: string;
  instructions: string;
  avatarShape: AvatarShape;
  avatarColor: AvatarColor;
  mode: 'personal' | 'teammate';
  category: string;
  author: string;
  /** Curated by the project, as opposed to a template someone published themselves. */
  verified: boolean;
  featured: boolean;
  skills: AgentTemplateSkill[];
  routines: AgentTemplateRoutine[];
}

/** What the list shows: no instructions, no skill or routine bodies. */
export interface AgentTemplateSummary {
  id: string;
  name: string;
  label: string;
  description: string;
  avatarShape: AvatarShape;
  avatarColor: AvatarColor;
  mode: 'personal' | 'teammate';
  category: string;
  author: string;
  verified: boolean;
  featured: boolean;
  skillCount: number;
  routineCount: number;
}
