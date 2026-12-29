import { BODY_ORDER } from './eye.js';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Hono } from 'hono';
import { Cron } from 'croner';
import { streamSSE } from 'hono/streaming';
import { db, now } from './db.js';
import { env } from './env.js';
import { newId } from './lib/ids.js';
import { hub } from './lib/hub.js';
import { clientTokenOf, closeGate, createSession, destroySession, hasGate, hasGateFromHeader, isAppPassword, isOwnerKey, openGate, requireUser, sessionToken, userFromCookieHeader, userFromToken, userOfRequest, type AuthVars } from './lib/auth.js';
import { clientViewValid, dropClientViewToken } from './client-view.js';
import { projectTasksForBot, projectTasksForUser } from './projects.js';
import { allLive, appendRow, clearConversation, describeCron, emitBot, getBot, getBotRow, getRow, listBots, listRoutines, listRows, listTasks, markRead, toRoutine, updateRow } from './store.js';
import { adminBot, audit, auditOf, canAdmin, guestAccount, hashToken, isGuest, openInvites, quotaOf, setQuota, sharesOf, spentThisMonth, usableBot, type ShareRole } from './access.js';
import { enqueue, interrupt, resolveApproval, stopEverything } from './agent/loop.js';
import { resetLibrary } from './backup.js';
import { pilotAvailable, pilotRunning, runPilotTask, stopPilot, type PilotMode } from './pilot/freefall.js';
import { assertScreenBelongsToBot, assertScreenOwned, botScreenRow, computerState, ensureComputer, forgetBotFiles, readyScreen, refreshComputer, releaseScreen, resetBotScreen, ScreenAccessError, suspendComputer, screensFor, stopComputer } from './computer.js';
import { assignEngine, engineInfo, parkEngine, provisionEngine, removeEngine, syncPersona } from './engine.js';
import { deleteMemory, listMemories, memoryBot } from './engine-memory.js';
import { screens, INPUT_KEYS, type ScreenInput } from './screens.js';
import { catalog, catalogFor, composioOn, connectWithApiKey, connectedToolkits, deleteConnection, disconnect, googleProfile, startConnect, startGoogleLogin, toolkitInfo, searchCatalog } from './composio.js';
import { seal, syncVaultFiles } from './vault.js';
import { runRoutine, scheduleRoutine, unscheduleRoutine } from './routines.js';
import { deleteEventTrigger } from './triggers.js';
import { dispatchRoomMessage } from './agent/rooms.js';
import { voiceApi } from './voice.js';
import { attachmentNote, checkAttachments, saveUpload, UploadError } from './attachments.js';
import type { AvatarColor, AvatarShape, Toolkit } from './types.js';
import { clientOf, clientSuggestion, createClientRow, deleteClientRow, isAdminUser, setAccountDestroyer, signInLinks, updateClientRow } from './clients.js';
import { getTemplate, listTemplates, templateCategories } from './marketplace.js';
import { installBots, installPack, lastInstalls, listPacks } from './marketplace/teams.js';
import { releaseLocalModel } from './local-model.js';
import { agentCount, createBot, UserError } from './bots.js';
import { teachActive, teachRecord, teachStart, teachStop, teachWindow } from './teach.js';
import { LIB_ROOT } from './library.js';
import { TEMPLATES, createWorkflow, deleteWorkflow, listWorkflows, runWorkflow, type StepSpec, exportWorkflow, getWorkflow, restoreVersion, retryRun, runsOf, stopRun, updateWorkflow, versionsOf } from './workflows.js';
import { registerChat } from './chat.js';
import { newConversation, registerThreads } from './threads.js';
import { conversationUsage } from './conversation-usage.js';
import { registerBotSettings } from './bot-settings.js';
import { registerRoutines } from './routine-routes.js';
import { accessRules, createHook, deleteHook, listHooks, setAccess } from './app-access.js';
import { registerDiagnostics } from './diagnostics.js';
import { registerResources } from './resources.js';
import { threadsPage } from './threads-page.js';
import { registerMail } from './mail.js';
import { priceOf, turnCost } from './prices.js';

export const api = new Hono<AuthVars>();

function findOrCreateUser(email: string, name?: string, preferId?: string) {
  const existing = db.prepare('SELECT * FROM users WHERE lower(email)=lower(?)').get(email) as any;
  if (existing) return { id: existing.id as string, isNew: false };
  if (env.allowedEmails.length && !env.allowedEmails.includes(email.toLowerCase())) throw new UserError('This account is not allowed to sign in here.');
  const id = preferId ?? newId('usr');
  db.prepare('INSERT INTO users(id,email,name,created_at) VALUES (?,?,?,?)').run(id, email, name ?? email.split('@')[0], now());
  createBot(id, { name: env.primaryBotName, label: env.primaryBotLabel, description: 'Your main point of contact. Checks in proactively and coordinates work with your other Bots.', avatarShape: 'blob', avatarColor: 'black', isPrimary: true });
  return { id, isNew: true };
}

// ---------- auth ----------

api.get('/auth/me', (c) => {
  const { user, clientView } = userOfRequest(c);
  // The password is the door in front of the app (`gate`); the account is chosen after it, as before.
  const client = user ? clientOf(user.id) : null;
  return c.json({
    user: user ? { ...user, guest: isGuest(user.id) } : null,
    clientView,
    gate: hasGateFromHeader(c.req.header('cookie')) || clientView,
    gateRequired: !!env.appPassword,
    devLogin: env.devLogin,
    // No client yet: the app asks for one before anything else, and starts from this suggestion.
    client,
    suggestion: user && !client ? clientSuggestion(user.id) : null,
    features: { googleLogin: composioOn, apps: composioOn, voice: !!env.xaiKey },
  });
});

api.get('/auth/google/start', async (c) => {
  if (!composioOn) return c.redirect(`${env.appUrl}/?login=failed`);
  if (!hasGate(c)) return c.redirect(`${env.appUrl}/`);
  const attemptId = newId('login');
  const provisional = newId('usr');
  const cb = `${env.serverUrl}/api/auth/google/callback?attempt=${attemptId}`;
  const { redirectUrl, connectedAccountId } = await startGoogleLogin(provisional, cb);
  db.prepare('INSERT INTO login_attempts(id,provisional_user_id,connected_account_id,created_at) VALUES (?,?,?,?)').run(attemptId, provisional, connectedAccountId ?? null, now());
  return c.redirect(redirectUrl);
});

api.get('/auth/google/callback', async (c) => {
  const attempt = db.prepare('SELECT * FROM login_attempts WHERE id=?').get(c.req.query('attempt') ?? '') as any;
  const caId = c.req.query('connected_account_id') ?? attempt?.connected_account_id;
  if (!attempt || c.req.query('status') === 'failed' || !caId) return c.redirect(`${env.appUrl}/?login=failed`);
  if (attempt.connected_account_id && caId !== attempt.connected_account_id) return c.redirect(`${env.appUrl}/?login=failed`);
  db.prepare('DELETE FROM login_attempts WHERE id=?').run(attempt.id);
  try {
    const profile = await googleProfile(caId);
    const { id, isNew } = findOrCreateUser(profile.email, profile.name, attempt.provisional_user_id);
    // Existing user: the Gmail connection made for sign-in belongs to a throwaway id; remove it.
    if (!isNew && id !== attempt.provisional_user_id) await deleteConnection(caId);
    createSession(c, id);
    return c.redirect(`${env.appUrl}/`);
  } catch (e: any) {
    console.error('[auth] google callback', e);
    return c.redirect(`${env.appUrl}/?login=failed`);
  }
});

/**
 * The one password that opens the app from the internet. Failures are counted per address: five wrong
 * tries in a quarter of an hour close the door for that address until the window passes.
 */
const passwordTries = new Map<string, { n: number; until: number }>();
api.post('/auth/gate', async (c) => {
  if (!env.appPassword) return c.json({ error: 'disabled' }, 403);
  const ip = (c.req.header('x-forwarded-for') ?? '').split(',')[0].trim() || c.req.header('cf-connecting-ip') || 'local';
  const t = passwordTries.get(ip);
  if (t && t.n >= 5 && t.until > Date.now()) return c.json({ error: 'too_many' }, 429);
  const body = (await c.req.json().catch(() => null)) as { password?: string } | null;
  const okay = isAppPassword(String(body?.password ?? ''));
  if (!okay) {
    const fresh = !t || t.until <= Date.now() ? { n: 1, until: Date.now() + 15 * 60_000 } : { n: t.n + 1, until: t.until };
    passwordTries.set(ip, fresh);
    await new Promise((r) => setTimeout(r, 250)); // a slow answer costs a guesser more than it costs a person
    return c.json({ error: 'wrong_password' }, 401);
  }
  passwordTries.delete(ip);
  openGate(c);
  return c.json({ ok: true });
});

/** Existing accounts (no guest, no invited throwaway), for the sign-in list: name, email, project. */
api.get('/auth/accounts', (c) => {
  if (!env.devLogin) return c.json({ accounts: [] });
  if (!hasGate(c)) return c.json({ error: 'gate' }, 401);
  const rows = db.prepare(
    `SELECT u.id, u.email, u.name, u.created_at,
            cl.name AS client_name, cl.project AS project, cl.kind AS kind,
            (SELECT MAX(b.updated_at) FROM bots b WHERE b.user_id=u.id AND b.deleted_at IS NULL) AS last_at
       FROM users u LEFT JOIN clients cl ON cl.user_id=u.id
      WHERE u.guest_invite IS NULL AND u.email NOT LIKE 'invite-%@guest.invalid'
      ORDER BY COALESCE(last_at, u.created_at) DESC LIMIT 50`,
  ).all() as any[];
  return c.json({
    accounts: rows.map((r) => ({
      id: r.id,
      name: String(r.client_name || r.project || r.name || r.email || '').trim(),
      email: r.email,
      project: r.project ?? '',
      kind: r.kind === 'personal' ? 'personal' : r.kind === 'client' ? 'client' : null,
      owner: !!env.ownerEmail && String(r.email).toLowerCase() === env.ownerEmail.toLowerCase(),
      admin: isAdminUser(r.id, r.email),
    })),
  });
});

/** Sign in as an existing account from the list (no new account is ever made here). */
api.post('/auth/dev-account', async (c) => {
  if (!env.devLogin) return c.json({ error: 'disabled' }, 403);
  if (!hasGate(c)) return c.json({ error: 'gate' }, 403);
  const body = (await c.req.json().catch(() => null)) as { id?: string } | null;
  const id = String(body?.id ?? '').trim();
  const u = id ? (db.prepare('SELECT id FROM users WHERE id=?').get(id) as any) : null;
  if (!u) return c.json({ error: 'not found' }, 404);
  createSession(c, u.id);
  return c.json({ ok: true });
});

/** Delete an existing account completely from the local sign-in list (never the owner's own account). */
api.delete('/auth/accounts/:id', async (c) => {
  if (!env.devLogin) return c.json({ error: 'disabled' }, 403);
  if (!hasGate(c)) return c.json({ error: 'gate' }, 403);
  const target = db.prepare('SELECT id, email FROM users WHERE id=?').get(c.req.param('id')) as any;
  if (!target) return c.json({ error: 'not found' }, 404);
  if (env.ownerEmail && String(target.email).toLowerCase() === env.ownerEmail.toLowerCase()) return c.json({ error: 'The owner\'s account cannot be deleted here.' }, 403);
  await destroyAccount(target.id);
  return c.json({ ok: true });
});

api.post('/auth/dev', async (c) => {
  if (!env.devLogin) return c.json({ error: 'disabled' }, 403);
  if (!hasGate(c)) return c.json({ error: 'gate' }, 403);
  const { email, name } = await c.req.json<{ email: string; name?: string }>();
  if (!email?.includes('@')) return c.json({ error: 'email required' }, 400);
  try {
    const { id } = findOrCreateUser(email, name);
    createSession(c, id);
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e instanceof UserError ? e.message : 'could not sign in' }, 403);
  }
});

/**
 * Someone who accepted an invitation and logged out comes back with what they gave then: the email
 * if they gave one, otherwise their name. Only guest accounts are found here, never a real account.
 */
api.post('/auth/guest', async (c) => {
  const body = await c.req.json<{ identifier?: string }>().catch(() => ({} as { identifier?: string }));
  const id = String(body.identifier ?? '').trim().toLowerCase();
  if (id.length < 2) return c.json({ error: 'not found' }, 404);
  const u = db.prepare(`SELECT id FROM users WHERE guest_invite IS NOT NULL
    AND (lower(email)=? OR (lower(name)=? AND email LIKE 'invite-%@guest.invalid'))
    ORDER BY created_at DESC LIMIT 1`).get(id, id) as { id: string } | undefined;
  if (!u) return c.json({ error: 'not found' }, 404);
  createSession(c, u.id);
  openGate(c);
  return c.json({ ok: true });
});

/** One-time sign-in links made by the owner endpoint. Kept in memory: a restart drops them. */

// Sign-in for whoever runs the server, without Google: the key only exists on the machine (see isOwnerKey).
// With `link`, it answers with a link that signs one browser in, once (scripts/sign-in-link.sh).
api.post('/auth/owner', async (c) => {
  if (!isOwnerKey((c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, ''))) return c.json({ error: 'forbidden' }, 403);
  const { email, name, link } = await c.req.json<{ email: string; name?: string; link?: boolean }>();
  if (!email?.includes('@')) return c.json({ error: 'email required' }, 400);
  try {
    const { id } = findOrCreateUser(email, name);
    if (link) {
      const token = crypto.randomBytes(24).toString('base64url');
      signInLinks.set(token, { userId: id, expires: Date.now() + 15 * 60_000 });
      return c.json({ ok: true, url: `${env.appUrl}/api/auth/link/${token}` });
    }
    createSession(c, id);
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e instanceof UserError ? e.message : 'could not sign in' }, 403);
  }
});

api.get('/auth/link/:token', (c) => {
  const token = c.req.param('token');
  const l = signInLinks.get(token);
  signInLinks.delete(token);
  if (!l || l.expires < Date.now()) return c.text('This sign-in link was already used or has expired. Ask for a new one.', 410);
  createSession(c, l.userId);
  return c.redirect('/');
});

api.post('/auth/view/leave', (c) => {
  // `/api/auth/*` skips the auth middleware, so the token is read from the request itself.
  dropClientViewToken(clientTokenOf(c));
  return c.json({ ok: true });
});

api.post('/auth/logout', (c) => {
  // Signing out closes the account everywhere: every browser or device signed in with it is let go,
  // and a client view open in this tab ends with it.
  const ct = clientTokenOf(c);
  if (ct) dropClientViewToken(ct);
  const user = userFromCookieHeader(c.req.header('cookie'));
  if (user) {
    db.prepare('DELETE FROM auth_sessions WHERE user_id=?').run(user.id);
    // Client views this person opened (other tabs) end too: their tokens are revoked.
    const views = db.prepare('SELECT DISTINCT user_id FROM client_view_tokens WHERE owner_id=?').all(user.id) as { user_id: string }[];
    db.prepare('DELETE FROM client_view_tokens WHERE owner_id=?').run(user.id);
    // The other browsers and devices learn it at once: their open stream gets this event and ends,
    // so they show the sign-in screen without waiting for their next request.
    hub.emit(user.id, { type: 'signed-out' });
    for (const v of views) if (v.user_id !== user.id) hub.emit(v.user_id, { type: 'signed-out' });
  }
  destroySession(c);
  closeGate(c);
  return c.json({ ok: true });
});

// everything below requires a session
api.use('/*', async (c, next) => {
  if (c.req.path.startsWith('/api/auth/') || c.req.path.startsWith('/api/apps/callback') || c.req.path === '/api/health') return next();
  // A per-tab client view token is its own door: no app password cookie needed in that tab.
  if (!hasGate(c) && !clientViewValid(clientTokenOf(c))) return c.json({ error: 'gate' }, 401);
  return requireUser(c, next);
});

// Someone who came from an invitation may use the Bot they were given, and nothing of the account
// they are in: no new Bot, no application, no client, no workflow.
const GUEST_OK = [
  { method: 'GET', path: /^\/api\/(auth\/.*|events|bots|bots\/[^/]+(\/.*)?|tasks|threads|library|usage|computer)$/ },
  { method: 'POST', path: /^\/api\/(auth\/.*|bots\/[^/]+\/.*|approvals\/[^/]+)$/ },
  { method: 'PATCH', path: /^\/api\/bots\/[^/]+(\/.*)?$/ },
  { method: 'DELETE', path: /^\/api\/bots\/[^/]+(\/.*)?$/ },
];
api.use('/*', async (c, next) => {
  const u = c.get('user');
  if (u && isGuest(u.id) && !GUEST_OK.some((r) => r.method === c.req.method && r.path.test(c.req.path))) return c.json({ error: 'This invitation only gives access to the Bot that was shared.' }, 403);
  return next();
});

// ---------- events (SSE) ----------

api.get('/events', (c) => {
  const user = c.get('user');
  return streamSSE(c, async (stream) => {
    const queue: string[] = [];
    let wake: (() => void) | null = null;
    const unsub = hub.subscribe(user.id, (ev) => { queue.push(JSON.stringify(ev)); wake?.(); });
    stream.onAbort(() => { unsub(); wake?.(); });
    await stream.writeSSE({ data: JSON.stringify({ type: 'hello', serverTime: now() }) });
    while (!stream.aborted) {
      if (!queue.length) {
        await Promise.race([new Promise<void>((r) => (wake = r)), new Promise((r) => setTimeout(r, 20_000))]);
        wake = null;
        if (!queue.length) {
          // A stream never outlives the session it was opened for: signed out elsewhere, expired...
          const ct = c.get('clientToken');
          if (ct ? !clientViewValid(ct) : !userFromToken(sessionToken(c))) {
            await stream.writeSSE({ data: JSON.stringify({ type: 'signed-out' }) });
            unsub();
            return;
          }
          await stream.writeSSE({ data: JSON.stringify({ type: 'ping' }) });
          continue;
        }
      }
      while (queue.length) {
        const data = queue.shift()!;
        await stream.writeSSE({ data });
        // The account was signed out: the stream ends with the session, the tab shows the sign-in screen.
        if (data.includes('"signed-out"')) { unsub(); return; }
      }
    }
    unsub();
  });
});

// ---------- bots ----------

const ownBot = (userId: string, id: string) => {
  const b = getBotRow(id);
  return b && b.user_id === userId && !b.deleted_at ? b : null;
};

// Everything these three register is open to whoever may use the Bot; what only the owner may do
// is checked inside, where it is defined.
registerChat(api, usableBot);
registerThreads(api, usableBot);
registerBotSettings(api, usableBot);
registerRoutines(api);
registerDiagnostics(api);
registerResources(api);
registerMail(api);

api.get('/bots', (c) => c.json({ bots: listBots(c.get('user').id), live: allLive(c.get('user').id) }));

/** Bots put out of sight: they keep working, they are only not in the list. */
api.get('/bots/hidden', (c) => {
  const rows = db.prepare('SELECT * FROM bots WHERE user_id=? AND COALESCE(hidden,0)=1 AND deleted_at IS NULL ORDER BY updated_at DESC').all(c.get('user').id) as any[];
  return c.json({ bots: rows.map((r) => getBot(r.id)) });
});

api.post('/bots', async (c) => {
  const body = await c.req.json();
  try {
    const bot = createBot(c.get('user').id, body);
    syncVaultFiles(c.get('user').id);
    return c.json({ bot });
  } catch (e: any) {
    if (e instanceof UserError) return c.json({ error: e.message }, 409);
    throw e;
  }
});

// ---------- marketplace: ready-made agents ----------

api.get('/marketplace/agents', (c) => c.json({ agents: listTemplates(), categories: templateCategories() }));

api.get('/marketplace/agents/:id', (c) => {
  const t = getTemplate(c.req.param('id'));
  if (!t) return c.json({ error: 'not found' }, 404);
  // The schedule is written for a machine; the dialog shows it in words.
  return c.json({ agent: { ...t, routines: t.routines.map((r) => ({ ...r, description: describeCron(r.schedule) })) } });
});

/**
 * Add a ready-made agent: the bot with its look and instructions, then its skills and routines. If any
 * step fails the bot is taken away again, so the list never holds half an agent and the screen goes back.
 */
/** A whole company in one click: the packs, what each one adds, and what was installed lately. */
api.get('/marketplace/teams', (c) => {
  const user = c.get('user');
  return c.json({ teams: listPacks(), installs: lastInstalls(user.id), room: screensFor(user.id), bots: agentCount(user.id) });
});

api.post('/marketplace/teams/:id/install', (c) => {
  const user = c.get('user');
  try {
    const r = installPack(user.id, c.req.param('id'), screensFor(user.id));
    return c.json({ ok: true, installId: r.installId, added: r.created.length, skipped: r.skipped.length, reason: r.reason ?? null, bots: r.created.map((id) => getBot(id)).filter(Boolean) });
  } catch (e: any) {
    return c.json({ error: e?.message ?? 'This team could not be added.' }, e instanceof UserError ? 409 : 500);
  }
});

/** Take back a whole installation: every Bot it added goes. */
api.post('/marketplace/teams/:installId/undo', async (c) => {
  const user = c.get('user');
  try {
    const ids = installBots(user.id, c.req.param('installId'));
    for (const id of ids) await destroyBot(getBotRow(id) ?? { id, kind: 'agent', user_id: user.id }).catch(() => {});
    hub.emit(user.id, { type: 'roster' });
    return c.json({ ok: true, removed: ids.length });
  } catch (e: any) {
    return c.json({ error: e?.message ?? 'This could not be undone.' }, 409);
  }
});

api.post('/marketplace/agents/:id/install', async (c) => {
  const user = c.get('user');
  const t = getTemplate(c.req.param('id'));
  if (!t) return c.json({ error: 'not found' }, 404);
  const body = await c.req.json<{ name?: string }>().catch(() => ({} as { name?: string }));
  const name = String(body.name ?? t.name).trim().slice(0, 60) || t.name;
  let created: string | null = null;
  try {
    const bot = createBot(user.id, { name, label: t.label, description: t.description, instructions: t.instructions, avatarShape: t.avatarShape, avatarColor: t.avatarColor, mode: t.mode });
    created = bot.id;
    const at = now();
    db.transaction(() => {
      for (const s of t.skills) db.prepare('INSERT INTO skills(id,bot_id,name,body,description,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(newId('skl'), bot.id, s.name, s.body, s.description, at, at);
      for (const r of t.routines) db.prepare('INSERT INTO routines(id,bot_id,name,prompt,schedule,timezone,enabled,created_at) VALUES (?,?,?,?,?,?,1,?)').run(newId('rt'), bot.id, r.name, r.prompt, r.schedule, r.timezone, at);
    })();
    for (const r of listRoutines(bot.id)) scheduleRoutine(r);
    hub.emit(user.id, { type: 'routines', botId: bot.id });
    return c.json({ bot: getBot(bot.id), skills: t.skills.length, routines: t.routines.length });
  } catch (e: any) {
    if (created) await destroyBot(getBotRow(created) ?? { id: created, kind: 'agent', user_id: user.id }).catch(() => {});
    hub.emit(user.id, { type: 'roster' });
    if (e instanceof UserError) return c.json({ error: e.message }, 409);
    console.warn('[marketplace] install failed', e?.message ?? e);
    return c.json({ error: 'This agent could not be added.' }, 500);
  }
});

/**
 * The client form: who the client is, and what the project is called. Both are saved together with
 * the project's bot, so an account never has a client without a project.
 *
 * An account that already had bots keeps its main one as the project (renamed, with the client's
 * name as its label); its other bots are left alone. A new account gets a bot created here, which
 * needs a free screen on its computer: with none left, nothing is saved and the answer says so.
 */
api.post('/clients/mine', async (c) => {
  const userId = c.get('user').id;
  if (clientOf(userId)) return c.json({ error: 'this account already has a client' }, 409);
  const body = (await c.req.json().catch(() => null)) as { kind?: string; name?: string; project?: string; website?: string; notes?: string } | null;
  // A project is either for a client or personal. A personal one has no client name: the account's own name stands in.
  const kind = body?.kind === 'personal' ? 'personal' : 'client';
  const account = db.prepare('SELECT name, email FROM users WHERE id=?').get(userId) as any;
  const name = (kind === 'personal' ? String(account?.name ?? account?.email?.split('@')[0] ?? '').trim() : String(body?.name ?? '').trim()).slice(0, 80);
  const project = String(body?.project ?? '').trim().slice(0, 60);
  const website = String(body?.website ?? '').trim().slice(0, 200);
  const notes = String(body?.notes ?? '').trim().slice(0, 2000);
  if (!name || !project) return c.json({ error: kind === 'personal' ? 'the project name is needed' : 'the client name and the project name are both needed' }, 400);

  const existing = db.prepare("SELECT id, instructions FROM bots WHERE user_id=? AND COALESCE(hidden,0)=0 AND COALESCE(kind,'agent')<>'room' ORDER BY is_primary DESC, created_at ASC").all(userId) as any[];
  if (!existing.length && agentCount(userId) >= screensFor(userId)) {
    return c.json({ error: `this computer has no free screen left (${screensFor(userId)} in total, all in use). Free one, or add screens to the machine.` }, 409);
  }

  const client = createClientRow(userId, { kind, name, project, website, notes });
  try {
    let botId: string;
    if (existing.length) {
      const main = existing[0];
      const instructions = notes ? `${main.instructions ? `${main.instructions}\n\n` : ''}Client: ${name}${website ? ` (${website})` : ''}\n${notes}` : main.instructions;
      db.prepare('UPDATE bots SET name=?, label=?, instructions=?, updated_at=? WHERE id=?').run(project, name, instructions, now(), main.id);
      botId = main.id;
    } else {
      botId = createBot(userId, { name: project, label: name, description: `The project of ${name}.`, instructions: notes ? `Client: ${name}${website ? ` (${website})` : ''}\n${notes}` : `Client: ${name}${website ? ` (${website})` : ''}` }).id;
    }
    return c.json({ client, botId });
  } catch (e: any) {
    deleteClientRow(userId); // nothing half-done: no client without its project
    if (e instanceof UserError) return c.json({ error: e.message }, 409);
    throw e;
  }
});

/**
 * Change the client's card. The project's bot follows: its name is the project, its label the
 * client, and the brief we wrote into its instructions is replaced (not piled up).
 */
api.patch('/clients/mine', async (c) => {
  const userId = c.get('user').id;
  const body = (await c.req.json().catch(() => null)) as { kind?: string; name?: string; project?: string; website?: string; notes?: string } | null;
  if (!body) return c.json({ error: 'nothing to change' }, 400);
  const client = updateClientRow(userId, { ...body, kind: body.kind === 'personal' ? 'personal' : body.kind === 'client' ? 'client' : undefined });
  if (!client) return c.json({ error: 'this account has no client yet' }, 404);
  const bot = db.prepare("SELECT id, instructions FROM bots WHERE user_id=? AND COALESCE(kind,'agent')<>'room' ORDER BY is_primary DESC, created_at ASC LIMIT 1").get(userId) as any;
  if (bot) {
    const brief = `Client: ${client.name}${client.website ? ` (${client.website})` : ''}${client.notes ? `\n${client.notes}` : ''}`;
    // Our brief always sits at the end of the instructions: replace it there, add it once otherwise.
    const at = bot.instructions ? bot.instructions.indexOf('\nClient: ') : -1;
    const kept = at >= 0 ? bot.instructions.slice(0, at) : (bot.instructions ?? '');
    db.prepare('UPDATE bots SET name=?, label=?, instructions=?, updated_at=? WHERE id=?')
      .run(client.project, client.name, `${kept}${kept ? '\n\n' : ''}${brief}`, now(), bot.id);
  }
  hub.emit(userId, { type: 'roster' });
  return c.json({ client });
});

api.patch('/bots/:id', async (c) => {
  const b = adminBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const p = await c.req.json();
  const cols: Record<string, string> = { name: 'name', label: 'label', description: 'description', instructions: 'instructions', avatarShape: 'avatar_shape', avatarColor: 'avatar_color', mode: 'mode', effort: 'effort', persistent: 'persistent', pinned: 'pinned', hidden: 'hidden', voice: 'voice', voiceSpeed: 'voice_speed', voiceLanguage: 'voice_language' };
  for (const [k, col] of Object.entries(cols)) {
    if (p[k] !== undefined) db.prepare(`UPDATE bots SET ${col}=?, updated_at=? WHERE id=?`).run(typeof p[k] === 'boolean' ? (p[k] ? 1 : 0) : p[k], now(), b.id);
  }
  if (b.kind !== 'room') {
    if (['name', 'label', 'description'].some((k) => p[k] !== undefined)) syncPersona(b.id);
    // Its desktop carries its name and colour: dress the screen again, if it has one.
    const looks = ['name', 'label', 'avatarShape', 'avatarColor'].some((k) => p[k] !== undefined);
    if (looks && db.prepare('SELECT 1 FROM screens WHERE bot_id=?').get(b.id)) {
      readyScreen(b.user_id, b.id, { redress: true }).catch((e) => console.warn('[computer] redress failed', e?.message ?? e));
    }
  }
  emitBot(b.id);
  audit(b.id, c.get('user').id, 'settings', Object.keys(await c.req.json().catch(() => ({}))).join(', '));
  return c.json({ bot: getBot(b.id) });
});

/**
 * Take a Bot away for good: stop it, free its screen and engine, and drop its rows. Everything that
 * hangs off a Bot (rows, skills, routines, tasks, screens) goes with it.
 */
export async function destroyBot(b: { id: string; kind?: string; user_id: string }) {
  interrupt(b.id);
  for (const r of listRoutines(b.id)) {
    unscheduleRoutine(r.id);
    await deleteEventTrigger(r.id).catch(() => {});
  }
  db.prepare('UPDATE routines SET enabled=0 WHERE bot_id=?').run(b.id);
  if (b.kind !== 'room') {
    await removeEngine(b.id).catch((e) => console.warn('[engine] remove failed', e?.message ?? e));
    await releaseScreen(b.id).catch((e) => console.warn('[computer] release failed', e?.message ?? e));
    await forgetBotFiles(b.id).catch((e) => console.warn('[computer] cleanup failed', e?.message ?? e));
  }
  // Everything that belonged to this Bot goes with it. The tables that declare ON DELETE CASCADE do it
  // by themselves; the ones added since are cleaned here, so nothing of a deleted Bot stays behind.
  for (const sql of [
    'DELETE FROM routine_runs WHERE bot_id=?',
    'DELETE FROM app_access WHERE bot_id=?',
    'DELETE FROM bot_instructions WHERE bot_id=?',
    'DELETE FROM threads WHERE bot_id=?',
    'DELETE FROM row_reactions WHERE bot_id=?',
    'DELETE FROM pinned_rows WHERE bot_id=?',
    'DELETE FROM library_folders WHERE bot_id=?',
    'DELETE FROM project_tasks WHERE bot_id=?',
    'DELETE FROM turn_usage WHERE bot_id=?',
    'DELETE FROM memory_jobs WHERE bot_id=?',
    'DELETE FROM compactions WHERE bot_id=?',
    'DELETE FROM webhook_endpoints WHERE bot_id=?',
  ]) db.prepare(sql).run(b.id);
  // A workflow step that pointed at this Bot stays, without a Bot.
  db.prepare('UPDATE workflow_steps SET bot_id=NULL WHERE bot_id=?').run(b.id);
  // A project it led goes, with its tasks.
  for (const p of db.prepare('SELECT id FROM projects WHERE lead_bot_id=?').all(b.id) as any[]) {
    db.prepare('DELETE FROM project_tasks WHERE project_id=?').run(p.id);
    db.prepare('DELETE FROM projects WHERE id=?').run(p.id);
  }
  // Where its files were placed in the Library, rooms that listed it, team packs that added it.
  db.prepare('DELETE FROM library_placements WHERE user_id=? AND file_key LIKE ?').run(b.user_id, `${b.id}:%`);
  for (const room of db.prepare("SELECT id, members FROM bots WHERE user_id=? AND kind='room' AND members LIKE ?").all(b.user_id, `%${b.id}%`) as any[]) {
    const list = JSON.parse(room.members ?? '[]') as string[];
    const next = list.filter((id) => id !== b.id);
    db.prepare('UPDATE bots SET members=? WHERE id=?').run(JSON.stringify(next), room.id);
  }
  for (const ti of db.prepare('SELECT id, bot_ids FROM team_installs WHERE user_id=?').all(b.user_id) as any[]) {
    const list = JSON.parse(ti.bot_ids ?? '[]') as string[];
    if (!list.includes(b.id)) continue;
    const next = list.filter((id) => id !== b.id);
    if (next.length) db.prepare('UPDATE team_installs SET bot_ids=? WHERE id=?').run(JSON.stringify(next), ti.id);
    else db.prepare('DELETE FROM team_installs WHERE id=?').run(ti.id);
  }
  // Secrets of the account that named this Bot among those allowed.
  for (const v of db.prepare('SELECT id, bots FROM vault_items WHERE user_id=? AND bots LIKE ?').all(b.user_id, `%${b.id}%`) as any[]) {
    const next = (JSON.parse(v.bots ?? '[]') as string[]).filter((id) => id !== b.id);
    db.prepare('UPDATE vault_items SET bots=? WHERE id=?').run(JSON.stringify(next), v.id);
  }
  syncVaultFiles(b.user_id);
  db.prepare('DELETE FROM screens WHERE bot_id=?').run(b.id);
  db.prepare('DELETE FROM bots WHERE id=?').run(b.id);
}

/** How long a deleted Bot can be brought back; once that has passed, it is erased. */
const UNDO_MS = 15 * 60_000;

/** Bots deleted long enough ago are gone for good. */
export async function purgeDeletedBots() {
  // What a Bot that is gone left open is closed for good: nothing keeps running for it.
  db.prepare("DELETE FROM tasks WHERE state<>'done' AND bot_id IN (SELECT id FROM bots WHERE deleted_at IS NOT NULL)").run();
  db.prepare("UPDATE routines SET enabled=0 WHERE bot_id IN (SELECT id FROM bots WHERE deleted_at IS NOT NULL)").run();
  // A deleted Bot can be brought back for the undo window; once that has passed, it and everything
  // it owned are erased.
  const old = db.prepare('SELECT * FROM bots WHERE deleted_at IS NOT NULL AND deleted_at < ?').all(now() - UNDO_MS) as any[];
  for (const b of old) {
    await destroyBot(b).catch((e) => console.warn('[trash] purge failed', b.id, e?.message ?? e));
    hub.emit(b.user_id, { type: 'roster' });
  }
  if (old.length) console.log(`[trash] purged ${old.length} deleted Bot(s)`);
}

/**
 * Delete a Bot. It leaves the list at once and gives its screen back, but its conversation, its files
 * and its engine home stay for a while: POST /bots/:id/undelete brings it back.
 */
api.delete('/bots/:id', async (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  if (b.is_primary) return c.json({ error: 'Make another Bot primary first.' }, 409);
  interrupt(b.id);
  for (const r of listRoutines(b.id)) {
    unscheduleRoutine(r.id);
    await deleteEventTrigger(r.id).catch(() => {});
  }
  await parkEngine(b.id).catch((e) => console.warn('[engine] park failed', e?.message ?? e));
  await releaseScreen(b.id).catch((e) => console.warn('[computer] release failed', e?.message ?? e));
  db.prepare('UPDATE bots SET deleted_at=? WHERE id=?').run(now(), b.id);
  // A Bot that is gone cannot finish what was on its list: its open tasks go with it.
  db.prepare("DELETE FROM tasks WHERE bot_id=? AND state<>'done'").run(b.id);
  hub.emit(user.id, { type: 'roster' });
  return c.json({ ok: true, undoForMs: UNDO_MS });
});

api.post('/bots/:id/undelete', (c) => {
  const user = c.get('user');
  const b = getBotRow(c.req.param('id'));
  if (!b || b.user_id !== user.id || !b.deleted_at) return c.json({ error: 'not found' }, 404);
  if (now() - b.deleted_at > UNDO_MS) return c.json({ error: 'This Bot can no longer be restored.' }, 409);
  const room = screensFor(user.id);
  if (agentCount(user.id) >= room) return c.json({ error: `This computer is full: it has room for ${room} bots. Remove one to add another.` }, 409);
  db.prepare('UPDATE bots SET deleted_at=NULL WHERE id=?').run(b.id);
  if (b.engine === 'managed') provisionEngine(b.id);
  for (const r of listRoutines(b.id)) scheduleRoutine(r);
  hub.emit(user.id, { type: 'roster' });
  hub.emit(user.id, { type: 'routines', botId: b.id });
  return c.json({ bot: getBot(b.id) });
});

/**
 * Delete this account and everything that belongs to it: conversations, tasks, memories, routines,
 * the bots with their engines, browsers and files, their screens, and its computer (its displays
 * are switched off). The account is signed out; the next visit starts from the sign-in screen.
 */
/** Wipe an account and everything that belongs to it. Used by DELETE /account and by the owner's client deletion. */
export async function destroyAccount(userId: string) {
  const bots = db.prepare('SELECT id, kind FROM bots WHERE user_id=?').all(userId) as any[];
  for (const b of bots) {
    interrupt(b.id);
    for (const r of listRoutines(b.id)) {
      unscheduleRoutine(r.id);
      await deleteEventTrigger(r.id).catch(() => {});
    }
    if (b.kind !== 'room') {
      await removeEngine(b.id).catch((e) => console.warn('[engine] remove failed', e?.message ?? e));
      await releaseScreen(b.id).catch((e) => console.warn('[computer] release failed', e?.message ?? e));
      await forgetBotFiles(b.id).catch((e) => console.warn('[computer] cleanup failed', e?.message ?? e));
    }
  }
  await stopComputer(userId).catch((e) => console.warn('[computer] stop failed', e?.message ?? e));
  // Everything else goes with the rows: rows, tasks, memories, skills, routines and screens cascade.
  db.prepare('DELETE FROM bots WHERE user_id=?').run(userId);
  db.prepare('DELETE FROM clients WHERE user_id=?').run(userId);
  db.prepare('DELETE FROM auth_sessions WHERE user_id=?').run(userId);
  db.prepare('DELETE FROM client_view_tokens WHERE user_id=?').run(userId);
  db.prepare('DELETE FROM client_view_tokens WHERE owner_id=?').run(userId);
  db.prepare('DELETE FROM users WHERE id=?').run(userId);
  hub.emit(userId, { type: 'signed-out' });
}
setAccountDestroyer(destroyAccount);

api.delete('/account', async (c) => {
  const user = c.get('user');
  await destroyAccount(user.id);
  destroySession(c);
  closeGate(c);
  return c.json({ ok: true });
});

// ---------- schedule ----------

/** The calendar: what already ran in the window, and what the routines will run in it. */
api.get('/schedule', (c) => {
  const user = c.get('user');
  const now = Date.now();
  const from = Number(c.req.query('from')) || now - 7 * 86_400_000;
  const to = Number(c.req.query('to')) || now + 30 * 86_400_000;
  const botId = c.req.query('botId');
  const bots = listBots(user.id).filter((b) => !botId || b.id === botId);
  const runs: any[] = [];
  const upcoming: any[] = [];

  for (const b of bots) {
    for (const r of db.prepare('SELECT * FROM routine_runs WHERE bot_id=? AND scheduled_for>=? AND scheduled_for<=? ORDER BY scheduled_for').all(b.id, from, to) as any[]) {
      runs.push({ id: r.id, routineId: r.routine_id, botId: b.id, botName: b.name, at: r.scheduled_for, status: r.status, error: r.error });
    }
    for (const r of listRoutines(b.id)) {
      // An event routine has no hour to show: it waits for something in a connected app.
      if (!r.enabled || r.schedule.startsWith('event:')) continue;
      try {
        for (const d of new Cron(r.schedule, { paused: true, timezone: r.timezone || 'UTC' }).nextRuns(200, new Date(Math.max(from, now)))) {
          const at = d.getTime();
          if (at > to) break;
          upcoming.push({ id: `${r.id}@${at}`, routineId: r.id, name: r.name, botId: b.id, botName: b.name, at, schedule: r.schedule, description: r.description });
        }
      } catch { /* a bad schedule shows nowhere */ }
    }
  }
  runs.sort((a, b) => a.at - b.at);
  const routines = bots.flatMap((b) => listRoutines(b.id));
  upcoming.sort((a, b) => a.at - b.at);
  return c.json({ runs, upcoming, routines });
});

// ---------- usage ----------

/** What the Bots cost over a period: totals, by provider and model, by Bot, and per day. */
api.get('/usage', (c) => {
  const user = c.get('user');
  const days = Math.min(Math.max(Number(c.req.query('days')) || 30, 1), 365);
  const since = now() - days * 86_400_000;
  const botId = c.req.query('botId');
  const rows = (botId
    ? db.prepare('SELECT * FROM turn_usage WHERE user_id=? AND bot_id=? AND created_at>=? ORDER BY created_at ASC').all(user.id, botId, since)
    : db.prepare('SELECT * FROM turn_usage WHERE user_id=? AND created_at>=? ORDER BY created_at ASC').all(user.id, since)) as any[];

  const names = new Map(listBots(user.id).map((b) => [b.id, b.name] as const));
  type Agg = { turns: number; input: number; output: number; total: number; cost: number };
  const blank = (): Agg => ({ turns: 0, input: 0, output: 0, total: 0, cost: 0 });
  const add = (a: Agg, r: any, cost: number) => { a.turns++; a.input += r.input_tokens; a.output += r.output_tokens; a.total += r.total_tokens; a.cost += cost; };
  const providers = new Map<string, Agg & { provider: string }>();
  const models = new Map<string, Agg & { model: string; provider: string | null }>();
  const bots = new Map<string, Agg & { botId: string; name: string | null }>();
  const daily = new Map<string, Agg & { day: string; parts: Map<string, number> }>();
  const totals = blank();
  let duration = 0, unknownPrice = 0;

  for (const r of rows) {
    const p = String(r.provider ?? '');
    const m = String(r.model ?? '');
    const cost = turnCost(r.model, r.input_tokens, r.output_tokens, r.cache_read_tokens ?? 0, r.cache_write_tokens ?? 0);
    if (!priceOf(r.model).known) unknownPrice++;
    add(totals, r, cost);
    duration += r.duration_ms;
    const pv = providers.get(p) ?? { ...blank(), provider: p };
    add(pv, r, cost);
    providers.set(p, pv);
    const mv = models.get(`${p}|${m}`) ?? { ...blank(), model: m, provider: r.provider ?? null };
    add(mv, r, cost);
    models.set(`${p}|${m}`, mv);
    const bv = bots.get(r.bot_id) ?? { ...blank(), botId: r.bot_id, name: names.get(r.bot_id) ?? null };
    add(bv, r, cost);
    bots.set(r.bot_id, bv);
    const day = new Date(r.created_at).toISOString().slice(0, 10);
    const dv = daily.get(day) ?? { ...blank(), day, parts: new Map() };
    add(dv, r, cost);
    dv.parts.set(p, (dv.parts.get(p) ?? 0) + cost);
    daily.set(day, dv);
  }

  const byProvider = [...providers.values()].sort((a, b) => b.cost - a.cost);
  const dayList = [...daily.keys()].sort();
  const first = rows.length ? rows[0].created_at : null;
  const last = rows.length ? rows[rows.length - 1].created_at : null;
  return c.json({
    days,
    currency: 'USD',
    /** The prices are list prices: this is an estimate, not an invoice. */
    estimate: true,
    unknownPriceTurns: unknownPrice,
    collectedSince: first,
    updatedAt: last,
    totals: { ...totals, durationMs: duration },
    byProvider,
    byModel: [...models.values()].sort((a, b) => b.cost - a.cost).slice(0, 20),
    byBot: [...bots.values()].sort((a, b) => b.cost - a.cost),
    byDay: dayList.map((d) => { const v = daily.get(d)!; return { day: d, turns: v.turns, total: v.total, cost: v.cost }; }),
    daily: {
      days: dayList,
      providers: byProvider.map((p) => p.provider),
      totals: dayList.map((d) => daily.get(d)!.cost),
      byProvider: byProvider.map((p) => dayList.map((d) => daily.get(d)!.parts.get(p.provider) ?? 0)),
    },
  });
});

api.get('/threads', (c) => c.json(threadsPage(c.get('user').id)));

// ---------- workflows ----------

api.get('/workflows', (c) => c.json({ workflows: listWorkflows(c.get('user').id), templates: TEMPLATES }));

api.get('/workflows/:id', (c) => {
  const w = getWorkflow(c.get('user').id, c.req.param('id'));
  return w ? c.json({ workflow: w }) : c.json({ error: 'not found' }, 404);
});

api.patch('/workflows/:id', async (c) => {
  const p = await c.req.json().catch(() => ({}));
  return updateWorkflow(c.get('user').id, c.req.param('id'), p) ? c.json({ workflow: getWorkflow(c.get('user').id, c.req.param('id')) }) : c.json({ error: 'not found' }, 404);
});

api.get('/workflows/:id/versions', (c) => {
  const v = versionsOf(c.get('user').id, c.req.param('id'));
  return v ? c.json({ versions: v }) : c.json({ error: 'not found' }, 404);
});

api.post('/workflows/:id/versions/:version/restore', (c) => {
  return restoreVersion(c.get('user').id, c.req.param('id'), Number(c.req.param('version'))) ? c.json({ workflow: getWorkflow(c.get('user').id, c.req.param('id')) }) : c.json({ error: 'not found' }, 404);
});

api.get('/workflows/:id/export', (c) => {
  const w = exportWorkflow(c.get('user').id, c.req.param('id'));
  return w ? c.json({ workflow: w }) : c.json({ error: 'not found' }, 404);
});

api.post('/workflows/import', async (c) => {
  const p: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
  if (p.format !== 'corbot-workflow' || !Array.isArray(p.steps)) return c.json({ error: 'This is not a workflow file.' }, 400);
  const id = createWorkflow(c.get('user').id, { name: String(p.name ?? 'Workflow'), description: String(p.description ?? ''), steps: p.steps as any, fields: p.fields as any, triggers: p.triggers as any });
  return c.json({ workflow: getWorkflow(c.get('user').id, id) });
});

api.get('/workflows/:id/runs', (c) => {
  const runs = runsOf(c.get('user').id, c.req.param('id'), Number(c.req.query('limit') ?? 20));
  return runs ? c.json({ runs }) : c.json({ error: 'not found' }, 404);
});

api.post('/workflow-runs/:runId/stop', (c) => (stopRun(c.get('user').id, c.req.param('runId')) ? c.json({ ok: true }) : c.json({ error: 'not found' }, 404)));

api.post('/workflow-runs/:runId/retry', (c) => {
  const r = retryRun(c.get('user').id, c.req.param('runId'));
  return r ? c.json(r) : c.json({ error: 'not found' }, 404);
});

api.post('/workflows', async (c) => {
  const body = await c.req.json<{ templateId?: string; name?: string; description?: string; steps?: StepSpec[]; botId?: string; fields?: unknown[]; triggers?: unknown[] }>().catch(() => ({} as any));
  const tpl = TEMPLATES.find((t) => t.id === body.templateId);
  const name = String(body.name ?? tpl?.name ?? '').trim();
  if (!name) return c.json({ error: 'A name is needed.' }, 400);
  const steps = (body.steps ?? tpl?.steps ?? []).filter((s: { prompt?: unknown }) => s && typeof s.prompt === 'string') as StepSpec[];
  return c.json({ id: createWorkflow(c.get('user').id, { name, description: body.description ?? tpl?.description, steps, botId: body.botId, fields: body.fields as any, triggers: body.triggers as any }) });
});

api.delete('/workflows/:id', (c) => (deleteWorkflow(c.get('user').id, c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: 'not found' }, 404)));

api.post('/workflows/:id/run', async (c) => {
  const { answers } = await c.req.json<{ answers?: Record<string, unknown> }>().catch(() => ({ answers: undefined }));
  const out = runWorkflow(c.get('user').id, c.req.param('id'), answers);
  if (!out) return c.json({ error: 'not found' }, 404);
  return 'error' in out ? c.json(out, 400) : c.json(out);
});

api.post('/bots/:id/primary', (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  db.prepare('UPDATE bots SET is_primary = (id = ?) WHERE user_id=?').run(b.id, user.id);
  hub.emit(user.id, { type: 'roster' });
  return c.json({ ok: true });
});

api.post('/bots/:id/read', (c) => {
  const b = usableBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  markRead(b.id, c.get('user').id);
  emitBot(b.id);
  return c.json({ ok: true });
});

// ---------- sharing a Bot ----------

/** Who a Bot is shared with, and the invitations that can still be opened. */
api.get('/bots/:id/shares', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const shares = sharesOf(b.id).map((s) => ({ ...s, quota: quotaOf(b.id, s.userId), spent: spentThisMonth(b.id, s.userId) }));
  return c.json({ shares, invites: openInvites(b.id), audit: auditOf(b.id) });
});

/** Empty the trail of a Bot: the owner decides what is kept of the recent activity. */
api.delete('/bots/:id/audit', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const removed = db.prepare('DELETE FROM bot_audit WHERE bot_id=?').run(b.id).changes;
  return c.json({ ok: true, removed });
});

/** Invite someone: the link is shown once, and whoever opens it gets the Bot. */
api.post('/bots/:id/shares', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const body = await c.req.json<{ role?: string }>().catch(() => ({} as { role?: string }));
  const role: ShareRole = body.role === 'admin' ? 'admin' : 'collaborator';
  audit(b.id, c.get('user').id, 'invite', role);
  const token = crypto.randomBytes(24).toString('base64url');
  const id = newId('inv');
  const expiresAt = now() + 7 * 86_400_000;
  db.prepare('INSERT INTO bot_invites(id,bot_id,role,token_hash,expires_at,max_uses,used_count,created_by,created_at) VALUES (?,?,?,?,?,20,0,?,?)')
    .run(id, b.id, role, hashToken(token), expiresAt, c.get('user').id, now());
  return c.json({ id, role, token, expiresAt });
});

/** Take an invitation back before it is used. */
api.delete('/bots/:id/shares/invites/:inviteId', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  db.prepare('DELETE FROM bot_invites WHERE id=? AND bot_id=?').run(c.req.param('inviteId'), b.id);
  return c.json({ ok: true });
});

/** Take someone's access away. */
api.delete('/bots/:id/shares/:shareId', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const share = db.prepare('SELECT user_id FROM bot_shares WHERE id=? AND bot_id=?').get(c.req.param('shareId'), b.id) as { user_id: string } | undefined;
  db.prepare('UPDATE bot_shares SET revoked_at=? WHERE id=? AND bot_id=? AND revoked_at IS NULL').run(now(), c.req.param('shareId'), b.id);
  if (share) audit(b.id, c.get('user').id, 'revoke', share.user_id);
  emitBot(b.id);
  return c.json({ ok: true });
});

/** What a guest may spend on this Bot in a month, in tokens. 0 lifts the limit. */
api.post('/bots/:id/shares/:shareId/quota', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const share = db.prepare('SELECT user_id FROM bot_shares WHERE id=? AND bot_id=? AND revoked_at IS NULL').get(c.req.param('shareId'), b.id) as { user_id: string } | undefined;
  if (!share) return c.json({ error: 'not found' }, 404);
  const body = await c.req.json<{ monthlyTokens?: number }>().catch(() => ({} as { monthlyTokens?: number }));
  const monthlyTokens = Math.max(0, Math.round(Number(body.monthlyTokens) || 0));
  setQuota(b.id, share.user_id, monthlyTokens);
  audit(b.id, c.get('user').id, 'quota', `${share.user_id} · ${monthlyTokens}`);
  return c.json({ ok: true, monthlyTokens });
});

/** Open an invitation: the Bot joins the person's list. */
/**
 * Open an invitation. Someone who has an account keeps it and gets the Bot in their list; someone who
 * has none is given a guest account tied to this invitation, and is signed in on the spot.
 */
api.post('/auth/invite/:token', async (c) => {
  // Whoever is already signed in keeps that account, guest or not: they have said who they are.
  const user = userFromCookieHeader(c.req.header('cookie'));
  const inv = db.prepare('SELECT * FROM bot_invites WHERE token_hash=?').get(hashToken(c.req.param('token'))) as any;
  if (!inv || inv.used_count >= inv.max_uses || inv.expires_at < now()) return c.json({ error: 'This invitation is no longer valid.', code: 'invitation_expired' }, 404);
  const b = getBotRow(inv.bot_id);
  if (!b || b.deleted_at || b.user_id === user?.id) return c.json({ error: 'This invitation is no longer valid.', code: 'invitation_expired' }, 404);
  // Someone without an account says who they are, so the owner knows who has the Bot.
  const body = await c.req.json<{ name?: string; email?: string }>().catch(() => ({} as { name?: string; email?: string }));
  const name = String(body.name ?? '').trim().slice(0, 60);
  const email = String(body.email ?? '').trim().slice(0, 120);
  if (!user && name.length < 2) return c.json({ error: 'Please give your name, so the owner knows who has this Bot.', code: 'name_required' }, 400);
  if (!user && email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return c.json({ error: 'That address does not look like an email.', code: 'email_invalid' }, 400);
  const userId = user?.id ?? guestAccount(inv.id, name, email);
  if (!userId) return c.json({ error: 'This address already has an account here: sign in first, then open the link again.', code: 'email_taken' }, 409);
  // One share per person and Bot: an invitation never widens an access that already exists.
  db.prepare(`INSERT INTO bot_shares(id,bot_id,user_id,role,created_at,created_by) VALUES (?,?,?,?,?,?)
    ON CONFLICT(bot_id,user_id) DO UPDATE SET revoked_at=NULL, role=excluded.role`).run(newId('shr'), b.id, userId, inv.role, now(), inv.created_by);
  db.prepare('UPDATE bot_invites SET used_count=used_count+1 WHERE id=?').run(inv.id);
  audit(b.id, userId, 'joined', user ? inv.role : `${inv.role} · guest`);
  emitBot(b.id);
  // Whoever had no account is signed in here, and does not have to give the password of the door.
  if (!user) { createSession(c, userId); openGate(c); }
  return c.json({ bot: { ...getBot(b.id), shared: true, sharedRole: inv.role === 'admin' ? 'admin' : 'collaborator' }, role: inv.role, guest: !user });
});

// ---------- conversation ----------

/**
 * The first time a Bot's conversation is opened, it says hello: who it is, and which three tasks the
 * user wants to start with. Once only, only while the conversation is still empty, and only when its
 * engine can answer, so an empty chat never fills with an error instead of a welcome.
 */
const WELCOME = 'You were just added and this is your first conversation with the user. Write a short welcome in the language of the user: say who you are in one sentence, then ask which three tasks they would like to start with. Do not call any tool, do not use your computer or screen, and do not mention this notice.';

async function maybeWelcome(b: { id: string; kind?: string; is_primary?: number; generation: number }) {
  if (b.kind === 'room' || b.is_primary) return;
  if (db.prepare('SELECT 1 FROM rows WHERE bot_id=? AND generation=? LIMIT 1').get(b.id, b.generation)) return;
  const info = await engineInfo(b.id).catch(() => null);
  if (!info || info.status !== 'ready' || !info.model) return;
  // Two opens at once must not greet twice: the second one changes nothing.
  if (db.prepare('UPDATE bots SET welcomed=1 WHERE id=? AND COALESCE(welcomed,0)=0').run(b.id).changes !== 1) return;
  enqueue(b.id, { type: 'system', text: WELCOME });
}

api.get('/bots/:id/usage', (c) => {
  const b = usableBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const wanted = Number(c.req.query('conversation'));
  const conversation = Number.isInteger(wanted) && wanted > 0 ? wanted : b.generation;
  return c.json(conversationUsage(b.id, conversation));
});

api.get('/bots/:id/rows', async (c) => {
  const b = usableBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  // A Bot greets its owner once, not everyone it is shared with.
  if (b.user_id === c.get('user').id) await maybeWelcome(b);
  const beforeSeq = c.req.query('beforeSeq') ? Number(c.req.query('beforeSeq')) : undefined;
  const limit = Math.min(500, Math.max(1, Number(c.req.query('limit') ?? 200)));
  const rows = listRows(b.id, { beforeSeq, limit });
  const oldest = rows[0]?.seq;
  const hasMore = oldest !== undefined && !!db.prepare('SELECT 1 FROM rows WHERE bot_id=? AND generation=? AND seq<? LIMIT 1').get(b.id, b.generation, oldest);
  return c.json({ generation: b.generation, rows, hasMore });
});

api.post('/bots/:id/messages', async (c) => {
  const b = usableBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  // A guest spends the owner's tokens: their allowance is checked before the Bot is asked to work.
  if (b.user_id !== c.get('user').id) {
    const quota = quotaOf(b.id, c.get('user').id);
    if (quota > 0 && spentThisMonth(b.id, c.get('user').id) >= quota) return c.json({ error: 'You have used the monthly allowance of this Bot. Ask its owner to raise it.' }, 429);
  }
  const body = await c.req.json<{ text?: string; attachments?: unknown; quoteSeq?: number }>();
  const text = (body.text ?? '').trim();
  const attachments = checkAttachments(b.id, body.attachments);
  if (!text && !attachments.length) return c.json({ error: 'empty' }, 400);
  // A reply keeps a short piece of the message it answers, so the conversation still reads well later.
  const quoted = body.quoteSeq ? getRow(b.id, Number(body.quoteSeq)) : null;
  const qb = quoted?.body as any;
  const quote = quoted && qb?.type === 'message' && qb.text && !qb.deleted ? { seq: quoted.seq, text: String(qb.text).slice(0, 300) } : undefined;
  const row = appendRow(b.id, 'message', { type: 'message', role: 'user', text, ...(attachments.length ? { attachments } : {}), ...(quote ? { quote } : {}) });
  // The bot reads the person's words, then where the files they added are.
  const forBot = [quote ? `> ${quote.text.replace(/\n/g, '\n> ')}` : '', text, attachmentNote(b.id, attachments)].filter(Boolean).join('\n\n');
  // Group chats dispatch to their member Bots instead of running their own loop.
  if (b.kind === 'room') dispatchRoomMessage(b.id, forBot, enqueue);
  // With the pilot on, freefall drives this Bot's screen itself, line by line, instead of Hermes.
  else if (b.pilot === 'live') {
    runPilotTask(b.id, forBot).then((r) => {
      if (!r.ok) { appendRow(b.id, 'notice', { type: 'notice', text: `Pilot: ${r.error}`, tone: 'error' }); emitBot(b.id); }
    }).catch((e) => { appendRow(b.id, 'notice', { type: 'notice', text: `Pilot: ${e?.message ?? e}`, tone: 'error' }); emitBot(b.id); });
  } else enqueue(b.id, { type: 'user', text: forBot, by: c.get('user').id });
  return c.json({ row });
});

/** One file for the next message: the raw bytes as the body, its name in `?name=`. */
api.post('/bots/:id/attachments', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  try {
    return c.json({ attachment: await saveUpload(b.id, c.req.query('name') ?? 'file', c.req.raw.body) });
  } catch (e: any) {
    if (e instanceof UploadError) return c.json({ error: e.message }, e.status);
    console.warn('[attachments] upload failed', e?.message ?? e);
    return c.json({ error: 'The file could not be saved.' }, 500);
  }
});

/** The pilot: whether freefall is there, whether it is on for this Bot, and which mode. */
api.get('/bots/:id/pilot', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  return c.json({ available: pilotAvailable(), mode: b.pilot === 'live' ? 'live' : 'off', live: !!b.pilot_live, running: pilotRunning(b.id) });
});

/** Turn the pilot on or off for this Bot. */
api.post('/bots/:id/pilot', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const body = await c.req.json<{ mode?: PilotMode; live?: boolean }>().catch(() => ({} as any));
  const mode: PilotMode = body.mode === 'live' ? 'live' : 'off';
  const live = body.live === true;
  if (mode === 'off') {
    const wasRunning = pilotRunning(b.id);
    stopPilot(b.id);
    if (wasRunning) appendRow(b.id, 'notice', { type: 'notice', text: 'Pilot: turned off, the running task is stopped.', tone: 'info' });
  }
  db.prepare('UPDATE bots SET pilot=?, pilot_live=? WHERE id=?').run(mode, live ? 1 : 0, b.id);
  emitBot(b.id);
  return c.json({ available: pilotAvailable(), mode, live, running: pilotRunning(b.id) });
});

/** Stop everything: the turn, the queue, and the engine itself, so nothing keeps running. */
api.post('/bots/:id/stop', (c) => {
  const b = usableBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  stopEverything(b.id);
  return c.json({ ok: true });
});

api.post('/bots/:id/interrupt', (c) => {
  const b = usableBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  interrupt(b.id);
  return c.json({ ok: true });
});

api.post('/bots/:id/fresh', (c) => {
  const b = usableBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  interrupt(b.id);
  newConversation(b.id);
  emitBot(b.id);
  // The conversation is over: a model running on the machine is asked to let go of what it computed for it.
  void releaseLocalModel(b.id);
  return c.json({ ok: true });
});

api.post('/approvals/:id', async (c) => {
  const { decision } = await c.req.json<{ decision: 'allow' | 'always' | 'deny' }>();
  const ap = db.prepare('SELECT bot_id, tool FROM approvals WHERE id=?').get(c.req.param('id')) as { bot_id: string; tool: string } | undefined;
  try { resolveApproval(c.get('user').id, c.req.param('id'), decision); } catch { return c.json({ error: 'not found' }, 404); }
  if (ap) audit(ap.bot_id, c.get('user').id, 'approval', `${decision} · ${ap.tool}`);
  return c.json({ ok: true });
});

api.post('/bots/:id/cards/:seq/answer', async (c) => {
  const b = usableBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const row = getRow(b.id, Number(c.req.param('seq')));
  const { answer } = await c.req.json<{ answer: string }>();
  if (!row || row.body.type !== 'card' || row.body.card !== 'question') return c.json({ error: 'not a question' }, 400);
  updateRow(b.id, row.seq, { ...row.body, status: 'answered', answer });
  appendRow(b.id, 'message', { type: 'message', role: 'user', text: answer });
  enqueue(b.id, { type: 'user', text: `[Answer to "${row.body.question}"] ${answer}` });
  return c.json({ ok: true });
});

api.post('/bots/:id/cards/:seq/dismiss', (c) => {
  const b = usableBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const row = getRow(b.id, Number(c.req.param('seq')));
  if (!row || row.body.type !== 'card') return c.json({ error: 'not a card' }, 400);
  const body: any = { ...row.body, status: row.body.card === 'connect' ? 'skipped' : 'dismissed' };
  updateRow(b.id, row.seq, body);
  if (row.body.card === 'connect') enqueue(b.id, { type: 'system', text: `The user skipped connecting ${row.body.toolkitName}. Continue without it.` });
  return c.json({ ok: true });
});

// ---------- routines / tasks / memories ----------

api.get('/bots/:id/routines', (c) => {
  const b = usableBot(c.get('user').id, c.req.param('id'));
  return b ? c.json({ routines: listRoutines(b.id) }) : c.json({ error: 'not found' }, 404);
});

api.patch('/routines/:id', async (c) => {
  const r = db.prepare('SELECT r.* FROM routines r WHERE r.id=?').get(c.req.param('id')) as any;
  if (!r || !canAdmin(c.get('user').id, r.bot_id)) return c.json({ error: 'not found' }, 404);
  const { enabled } = await c.req.json<{ enabled: boolean }>();
  db.prepare('UPDATE routines SET enabled=? WHERE id=?').run(enabled ? 1 : 0, r.id);
  const next = toRoutine(db.prepare('SELECT * FROM routines WHERE id=?').get(r.id));
  enabled ? scheduleRoutine(next) : unscheduleRoutine(r.id);
  hub.emit(c.get('user').id, { type: 'routines', botId: r.bot_id });
  return c.json({ routine: next });
});

api.post('/routines/:id/run', (c) => {
  const r = db.prepare('SELECT r.* FROM routines r WHERE r.id=?').get(c.req.param('id')) as any;
  if (!r || !canAdmin(c.get('user').id, r.bot_id)) return c.json({ error: 'not found' }, 404);
  const res = runRoutine(r.id, 'manual');
  return c.json({ ok: true, ...res });
});

api.delete('/routines/:id', async (c) => {
  const r = db.prepare('SELECT r.* FROM routines r WHERE r.id=?').get(c.req.param('id')) as any;
  if (!r || !canAdmin(c.get('user').id, r.bot_id)) return c.json({ error: 'not found' }, 404);
  unscheduleRoutine(r.id);
  await deleteEventTrigger(r.id);
  db.prepare('DELETE FROM routines WHERE id=?').run(r.id);
  hub.emit(c.get('user').id, { type: 'routines', botId: r.bot_id });
  return c.json({ ok: true });
});

api.get('/bots/:id/tasks', (c) => {
  const userId = c.get('user').id;
  const b = usableBot(userId, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  // The Bot's own tasks and the project tasks it holds (projects share one board of tasks).
  const tasks = [...listTasks(b.id), ...projectTasksForBot(userId, b.id)].sort((x, y) => y.updatedAt - x.updatedAt);
  return c.json({ tasks });
});

api.get('/tasks', (c) => {
  const userId = c.get('user').id;
  const rows = db.prepare('SELECT t.* FROM tasks t JOIN bots b ON b.id=t.bot_id WHERE b.user_id=? AND b.deleted_at IS NULL ORDER BY t.updated_at DESC LIMIT 200').all(userId) as any[];
  const own = rows.map((r) => ({ id: r.id, botId: r.bot_id, title: r.title, state: r.state, note: r.note, updatedAt: r.updated_at }));
  // Project tasks (the shared board of a team's Bots) live in the same list, so the Tasks page shows all the work.
  const project = projectTasksForUser(userId);
  return c.json({ tasks: [...own, ...project].sort((x, y) => y.updatedAt - x.updatedAt).slice(0, 200) });
});

api.get('/bots/:id/memories', (c) => {
  const b = usableBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  return c.json({ memories: listMemories(b.id) });
});

api.delete('/memories/:id', (c) => {
  const botId = memoryBot(c.req.param('id'));
  if (!botId || !adminBot(c.get('user').id, botId)) return c.json({ error: 'not found' }, 404);
  deleteMemory(c.req.param('id'));
  return c.json({ ok: true });
});

// ---------- computer ----------

api.get('/computer', async (c) => c.json({ computer: await refreshComputer(c.get('user').id) }));

api.post('/computer/ensure', (c) => {
  const userId = c.get('user').id;
  ensureComputer(userId).catch((e) => console.warn('[computer] ensure failed', e.message));
  return c.json({ computer: computerState(userId) });
});

api.post('/computer/suspend', async (c) => {
  await suspendComputer(c.get('user').id);
  return c.json({ computer: computerState(c.get('user').id) });
});

/**
 * Empty what every Bot keeps on its computer: the files it saved, its browser profile (so its sessions
 * and saved passwords) and the windows it left open. What a Bot is — its conversations, its memories,
 * its skills, its settings, its connected apps — is not touched.
 */
api.post('/computer/wipe', async (c) => {
  const user = c.get('user');
  const bots = listBots(user.id).filter((b) => b.kind !== 'room');
  let files = 0;
  for (const b of bots) {
    // Only a screen that exists: resetting one would start it for a Bot that was not using it.
    const mine = db.prepare('SELECT 1 FROM screens WHERE bot_id=?').get(b.id);
    if (mine) await resetBotScreen(user.id, b.id).catch(() => {});
    try { files += resetLibrary(user.id, b.id).files; } catch { /* nothing to count */ }
    await forgetBotFiles(b.id).catch((e) => console.warn('[computer] wipe failed', b.id, e?.message ?? e));
  }
  hub.emit(user.id, { type: 'computer', state: computerState(user.id) });
  return c.json({ ok: true, bots: bots.length, files });
});

/** The computer of the Bot's owner: what a guest sees when they watch a Bot that was shared with them. */
api.get('/bots/:id/computer', async (c) => {
  const b = usableBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  return c.json({ computer: await refreshComputer(b.user_id) });
});

api.post('/bots/:id/computer/ensure', (c) => {
  const b = usableBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  ensureComputer(b.user_id).catch((e) => console.warn('[computer] ensure failed', e.message));
  return c.json({ computer: computerState(b.user_id) });
});

api.get('/bots/:id/screenshot', async (c) => {
  const user = c.get('user');
  const b = usableBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const scr = botScreenRow(b.user_id, b.id);
  // The screen belongs to the owner's computer, whoever is watching.
  if (computerState(b.user_id).status !== 'running' || !scr) return c.body(null, 204);
  try {
    assertScreenOwned(b.user_id, b.id, scr.screen_id);
    const s = await screens.screenshot(scr.screen_id);
    return c.body(new Uint8Array(s.data), 200, { 'Content-Type': s.mime, 'Cache-Control': 'no-store' });
  } catch {
    return c.body(null, 204);
  }
});

/**
 * Touch and keyboard from a phone, for the person driving a bot's screen through pictures. Positions
 * come as fractions of the picture (0..1) and are turned into the screen's pixels here. Inputs for one
 * bot are played one after the other, in the order they were sent.
 */
const inputQueues = new Map<string, Promise<unknown>>();
api.post('/bots/:id/input', async (c) => {
  const user = c.get('user');
  const b = ownBot(user.id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  const scr = botScreenRow(user.id, b.id);
  if (computerState(user.id).status !== 'running' || !scr) return c.json({ error: 'The screen is not open.' }, 409);
  const body = (await c.req.json().catch(() => null)) as any;
  const w = Number(scr.width) || 1440;
  const h = Number(scr.height) || 900;
  const fx = (v: unknown) => Math.min(1, Math.max(0, Number(v) || 0)) * (w - 1);
  const fy = (v: unknown) => Math.min(1, Math.max(0, Number(v) || 0)) * (h - 1);
  let action: ScreenInput;
  switch (body?.type) {
    case 'tap': action = { type: 'tap', x: fx(body.x), y: fy(body.y), button: body.button === 3 ? 3 : 1 }; break;
    case 'scroll': action = { type: 'scroll', x: fx(body.x), y: fy(body.y), dy: Number(body.dy) || 0 }; break;
    case 'text': action = { type: 'text', text: String(body.text ?? '') }; break;
    case 'key':
      if (!INPUT_KEYS.has(String(body.key))) return c.json({ error: 'key not allowed' }, 400);
      action = { type: 'key', key: String(body.key), repeat: Number(body.repeat) || 1 };
      break;
    default: return c.json({ error: 'unknown input' }, 400);
  }
  teachRecord(b.id, body);
  void noteTeachWindow(b.id, scr.screen_id);
  const prev = inputQueues.get(b.id) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => {
    assertScreenOwned(user.id, b.id, scr.screen_id);
    return screens.input(scr.screen_id, action);
  });
  inputQueues.set(b.id, next);
  try {
    const done = await next;
    // For a tap: whether the spot takes text, so the phone opens its keyboard only where one types.
    return c.json({ ok: true, ...(done.keyboard !== undefined ? { keyboard: done.keyboard } : {}) });
  } catch (e: any) {
    return c.json({ error: String(e?.message ?? e) }, e instanceof ScreenAccessError ? 403 : 500);
  } finally {
    if (inputQueues.get(b.id) === next) inputQueues.delete(b.id);
  }
});

// ---------- teaching a task ----------

/** While a task is being taught, the window the person works in is written down with the steps. */
const windowNotedAt = new Map<string, number>();
async function noteTeachWindow(botId: string, screenId: string) {
  if (!teachActive(botId)) return;
  const at = Date.now();
  if (at - (windowNotedAt.get(botId) ?? 0) < 400) return;
  windowNotedAt.set(botId, at);
  try { assertScreenBelongsToBot(botId, screenId); } catch { return; }
  const title = await screens.activeWindow(screenId).catch(() => '');
  if (title) teachWindow(botId, title);
}

/** A picture of the whole screen, saved where the Bot can open it. */
async function teachPicture(botId: string): Promise<string | undefined> {
  const scr = db.prepare('SELECT screen_id FROM screens WHERE bot_id=?').get(botId) as any;
  if (!scr) return undefined;
  assertScreenBelongsToBot(botId, scr.screen_id);
  const shot = await screens.screenshot(scr.screen_id);
  const dir = path.join(LIB_ROOT, botId, 'uploads');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `teach-${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`);
  await fs.writeFile(file, shot.data);
  return file;
}

/** The person shows a task on the Bot's screen; what they do is written down until they stop. */
api.post('/bots/:id/teach/start', (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  return c.json({ ok: true, ...teachStart(b.id) });
});

/** What the person did through the live view, whose input never passes through /input. */
api.post('/bots/:id/teach/record', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  teachRecord(b.id, await c.req.json().catch(() => null));
  const scr = botScreenRow(c.get('user').id, b.id);
  if (scr) void noteTeachWindow(b.id, scr.screen_id);
  return c.json({ ok: true });
});

/** They are done: the Bot is shown the steps, the windows they happened in and a picture of the screen. */
api.post('/bots/:id/teach/stop', async (c) => {
  const b = ownBot(c.get('user').id, c.req.param('id'));
  if (!b) return c.json({ error: 'not found' }, 404);
  if (!teachActive(b.id)) return c.json({ error: 'Nothing is being taught.' }, 409);
  const picture = await teachPicture(b.id).catch(() => undefined);
  const out = teachStop(b.id, picture);
  if (!out) return c.json({ error: 'Nothing is being taught.' }, 409);
  if (out.steps) enqueue(b.id, { type: 'system', text: out.prompt });
  return c.json({ ok: true, steps: out.steps });
});

// ---------- apps (Composio marketplace) ----------

api.get('/apps', async (c) => {
  const user = c.get('user');
  const search = (c.req.query('search') ?? '').toLowerCase();
  const category = c.req.query('category') ?? '';
  const connected = await connectedToolkits(user.id).catch(() => new Set<string>());
  const [all, found] = await Promise.all([catalogFor(connected), search ? searchCatalog(search) : Promise.resolve([])]);
  let items: Toolkit[] = all.map((t) => ({ ...t, connected: connected.has(t.slug) }));
  if (search) items = items.filter((t) => t.name.toLowerCase().includes(search) || t.slug.includes(search) || t.description?.toLowerCase().includes(search));
  if (category) items = items.filter((t) => t.categories.some((x) => x.toLowerCase() === category.toLowerCase()));
  // Apps that Composio knows but that are not among the busiest 1500: its own search finds them.
  if (search) {
    const seen = new Set(items.map((t) => t.slug));
    for (const t of found) {
      if (seen.has(t.slug)) continue;
      if (category && !t.categories.some((x) => x.toLowerCase() === category.toLowerCase())) continue;
      seen.add(t.slug);
      items.push({ ...t, connected: connected.has(t.slug) });
    }
  }
  const categories = [...new Set(all.flatMap((t) => t.categories))].sort();
  const bots = listBots(user.id).filter((b) => b.kind !== 'room');
  const connectedApps = all.filter((t) => connected.has(t.slug)).map((t) => {
    const rules = accessRules(user.id, t.slug);
    return { ...t, connected: true, closed: rules.length > 0 && !bots.some((b) => rules.find((r) => r.botId === b.id)?.allowed) };
  });
  return c.json({ apps: items.slice(0, Number(c.req.query('limit') ?? 120)), connected: [...connected], connectedApps, categories, total: items.length });
});

/**
 * Connect an app that takes an API key (Vercel, Resend...) from the key the person types: the key is
 * kept in the Vault (encrypted, never read back) and Composio gets a connected account made with it.
 */
api.post('/apps/:slug/key', async (c) => {
  const user = c.get('user');
  const slug = c.req.param('slug');
  const body = await c.req.json<{ key?: string; bots?: string[] }>().catch(() => ({} as any));
  const key = String(body.key ?? '').trim();
  if (!key) return c.json({ error: 'Paste the API key first.' }, 400);
  const info = await toolkitInfo(slug).catch(() => undefined);
  if (!info) return c.json({ error: 'not found' }, 404);
  if (!info.apiKey) return c.json({ error: 'This app connects with its own sign-in, not an API key.' }, 400);
  try {
    await connectWithApiKey(user.id, slug, key);
  } catch (e: any) {
    return c.json({ error: String(e?.message ?? e).slice(0, 300) }, 400);
  }
  const bots = listBots(user.id)
    .filter((b) => b.kind !== 'room' && Array.isArray(body.bots) && body.bots!.includes(b.id))
    .map((b) => b.id);
  const existing = db.prepare("SELECT * FROM vault_items WHERE user_id=? AND kind='api_key' AND lower(name)=lower(?)").get(user.id, info.name) as any;
  if (existing) {
    db.prepare('UPDATE vault_items SET secret=?, bots=?, updated_at=? WHERE id=?').run(seal(key), JSON.stringify(bots), now(), existing.id);
  } else {
    db.prepare('INSERT INTO vault_items(id,user_id,name,kind,username,secret,url,bots,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(newId('vlt'), user.id, info.name, 'api_key', '', seal(key), '', JSON.stringify(bots), now(), now());
  }
  syncVaultFiles(user.id);
  hub.emit(user.id, { type: 'connections' });
  return c.json({ ok: true, connected: true });
});

api.post('/apps/:slug/access', async (c) => {
  const user = c.get('user');
  const { botId, allowed }: { botId?: string; allowed?: boolean } = await c.req.json<{ botId?: string; allowed?: boolean }>().catch(() => ({}));
  if (!botId || !ownBot(user.id, botId)) return c.json({ error: 'not found' }, 404);
  // The first rule makes the app closed to every Bot that is not named in a rule.
  const rules = accessRules(user.id, c.req.param('slug'));
  if (!rules.length) for (const b of listBots(user.id)) if (b.kind !== 'room') setAccess(user.id, c.req.param('slug'), b.id, true);
  setAccess(user.id, c.req.param('slug'), botId, !!allowed);
  return c.json({ ok: true });
});

// ---------- signed webhooks ----------

api.get('/webhooks', (c) => c.json({ webhooks: listHooks(c.get('user').id) }));
api.post('/webhooks', async (c) => {
  const user = c.get('user');
  const p: { name?: string; botId?: string; workflowId?: string } = await c.req.json<{ name?: string; botId?: string; workflowId?: string }>().catch(() => ({}));
  if (p.botId && !ownBot(user.id, p.botId)) return c.json({ error: 'not found' }, 404);
  return c.json(createHook(user.id, p));
});
api.delete('/webhooks/:id', (c) => (deleteHook(c.get('user').id, c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: 'not found' }, 404)));

api.post('/apps/:slug/connect', async (c) => {
  const user = c.get('user');
  const slug = c.req.param('slug');
  const { botId, seq } = await c.req.json<{ botId?: string; seq?: number }>().catch(() => ({} as any));
  const cb = new URL(`${env.serverUrl}/api/apps/callback`);
  cb.searchParams.set('slug', slug);
  if (botId) cb.searchParams.set('bot', botId);
  if (seq) cb.searchParams.set('seq', String(seq));
  if (!composioOn) return c.json({ error: 'Connected apps are switched off: this server has no COMPOSIO_API_KEY.' }, 503);
  const r = await startConnect(user.id, slug, cb.toString());
  return c.json(r);
});

api.get('/apps/callback', async (c) => {
  const userId = userFromCookieHeader(c.req.header('cookie'))?.id ?? '';
  const slug = c.req.query('slug') ?? '';
  const botId = c.req.query('bot');
  const seq = Number(c.req.query('seq') ?? 0);
  const ok = c.req.query('status') !== 'failed';
  const userExists = db.prepare('SELECT 1 FROM users WHERE id=?').get(userId);
  if (userExists && ok) {
    // Composio can take a moment to list a fresh connection: wait for it instead of making the person
    // sign in a second time because the app still looked unconnected.
    let connected = await connectedToolkits(userId).catch(() => new Set<string>());
    for (let i = 0; i < 10 && !connected.has(slug); i++) {
      await new Promise((r) => setTimeout(r, 800));
      connected = await connectedToolkits(userId).catch(() => new Set<string>());
    }
    if (connected.has(slug)) {
      hub.emit(userId, { type: 'connections' });
      if (botId && ownBot(userId, botId)) {
        const info = await toolkitInfo(slug);
        if (seq) {
          const row = getRow(botId, seq);
          if (row?.body.type === 'card' && row.body.card === 'connect') updateRow(botId, seq, { ...row.body, status: 'connected' });
        }
        enqueue(botId, { type: 'system', text: `The user connected ${info?.name ?? slug}. Continue with what you were doing.` });
      }
    }
  }
  return c.html(`<!doctype html><meta charset="utf-8"><title>Connected</title><body style="font-family:system-ui;padding:40px;text-align:center">${ok ? 'Connected. You can close this window.' : 'Connection failed.'}<script>try{window.opener&&window.opener.postMessage({type:'corbot-connected',slug:${JSON.stringify(slug)},ok:${ok}},'*')}catch(e){};setTimeout(()=>window.close(),800)</script></body>`);
});

/** One app: what it is, whether it is connected, which Bots may use it, and what was always allowed. */
api.get('/apps/:slug', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'not found' }, 404);
  const slug = c.req.param('slug');
  const [info, connected] = await Promise.all([toolkitInfo(slug).catch(() => undefined), connectedToolkits(user.id).catch(() => new Set<string>())]);
  if (!info) return c.json({ error: 'not found' }, 404);
  const rules = accessRules(user.id, slug);
  const bots = listBots(user.id).filter((b) => b.kind !== 'room').map((b) => ({ id: b.id, name: b.name, allowed: rules.length ? !!rules.find((r) => r.botId === b.id)?.allowed : true }));
  const policies = (db.prepare("SELECT tool, mode FROM policies WHERE user_id=? AND tool LIKE ?").all(user.id, `${slug.toUpperCase()}_%`) as any[]).map((p) => ({ tool: p.tool, mode: p.mode }));
  return c.json({ app: { ...info, connected: connected.has(slug) }, bots, policies });
});

api.delete('/apps/:slug', async (c) => {
  await disconnect(c.get('user').id, c.req.param('slug'));
  hub.emit(c.get('user').id, { type: 'connections' });
  return c.json({ ok: true });
});

api.get('/policies', (c) => c.json({ policies: db.prepare('SELECT tool, mode FROM policies WHERE user_id=?').all(c.get('user').id) }));
api.delete('/policies/:tool', (c) => {
  db.prepare('DELETE FROM policies WHERE user_id=? AND tool=?').run(c.get('user').id, c.req.param('tool'));
  return c.json({ ok: true });
});

api.route('/voice', voiceApi);
