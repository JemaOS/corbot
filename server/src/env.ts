import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env ${name}`);
  return v;
}

const hermesHome = process.env.HERMES_HOME_PRIMARY ?? path.join(os.homedir(), '.hermes');

export const env = {
  port: Number(process.env.PORT ?? 8787),
  /** Address to listen on. Empty = every interface. */
  host: process.env.HOST ?? '',
  appUrl: process.env.APP_URL ?? 'http://localhost:5173',
  /** Public URL of this server, used for OAuth callbacks. */
  serverUrl: process.env.SERVER_URL ?? `http://localhost:${process.env.PORT ?? 8787}`,
  /** Voice and x_search. Empty = those two are off. */
  xaiKey: process.env.XAI_API_KEY ?? '',
  xaiModel: process.env.XAI_MODEL ?? 'grok-4.7',
  /** Connected apps and Google sign-in. Empty = those are off. */
  composioKey: process.env.COMPOSIO_API_KEY ?? '',
  sessionSecret: req('SESSION_SECRET'),
  devLogin: process.env.DEV_LOGIN === '1',
  /** A single password for reaching the app from the internet. Empty = no password form. */
  appPassword: process.env.APP_PASSWORD ?? '',
  /** Who the password signs in. Empty = the first user in the database. */
  ownerEmail: process.env.OWNER_EMAIL ?? '',
  dbPath: process.env.DB_PATH ?? new URL('../../data/corbot.db', import.meta.url).pathname,

  // ---- Hermes engine ----
  /** The `hermes` CLI used to start a gateway for each extra bot. */
  hermesBin: process.env.HERMES_BIN ?? 'hermes',
  /** The primary bot's Hermes home and API server (an agent that already runs; never restarted by us). */
  hermesHome,
  hermesUrl: (process.env.HERMES_URL ?? 'http://127.0.0.1:8642').replace(/\/+$/, ''),
  hermesKey: process.env.HERMES_KEY ?? '',
  /** Where each extra bot's own Hermes home lives. Must be outside ~/.hermes so it is a separate tenant. */
  enginesDir: process.env.ENGINES_DIR ?? new URL('../../data/engines', import.meta.url).pathname,
  enginePortBase: Number(process.env.ENGINE_PORT_BASE ?? 8650),
  /** URL the Hermes gateways use to reach this server's MCP endpoint. */
  mcpBaseUrl: (process.env.MCP_BASE_URL ?? `http://127.0.0.1:${process.env.PORT ?? 8787}`).replace(/\/+$/, ''),
  /**
   * Hard ceiling on the tokens one reply may generate. A local model left without a cap can spend
   * the whole context on its thinking block and never stream a visible answer, which reads to the
   * person as "stopped" or "thinking forever". 0 turns the cap off.
   */
  maxOutputTokens: Number(process.env.MAX_OUTPUT_TOKENS ?? 8192),
  /** Extra MCP servers every managed bot gets, as a JSON object of Hermes `mcp_servers` entries (e.g. X's XMCP). */
  extraMcpServers: process.env.EXTRA_MCP_SERVERS ?? '',
  primaryBotName: process.env.PRIMARY_BOT_NAME ?? 'Corax',
  primaryBotLabel: process.env.PRIMARY_BOT_LABEL ?? 'Orchestrator',

  // ---- the computer the bots work on ----
  // It is this machine: one X display per bot, set up by local/provision.sh.
  /** The VNC server of X display :N listens on this port + N, on 127.0.0.1. */
  vncPortBase: Number(process.env.CORBOT_VNC_PORT_BASE ?? 5900),
  /** JPEG quality (0..9) when the screen is at rest: sharp text. During motion the relay drops to 5. */
  screenQuality: Math.min(9, Math.max(0, Number(process.env.CORBOT_QUALITY ?? 8))),
  /** Compression effort (0..9) used during motion; higher is smaller but costs CPU. */
  screenCompress: Math.min(9, Math.max(0, Number(process.env.CORBOT_COMPRESS ?? 2))),
  /**
   * DevTools URL of a Chrome that already runs on the default screen and belongs to the primary bot
   * (e.g. http://127.0.0.1:9333). When set, we never start or stop that screen's Chrome ourselves.
   */
  primaryCdpUrl: process.env.PRIMARY_CDP_URL ?? '',
  /** Bots that can each have a screen: as many as the computer was set up with. */
  maxBots: Number(process.env.MAX_BOTS ?? 4),
  /** Comma-separated emails allowed to sign in; empty = anyone who can reach the app. */
  allowedEmails: (process.env.ALLOWED_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
};
