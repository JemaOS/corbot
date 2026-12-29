import fs from 'node:fs';
import { db, now } from '../db.js';
import { newId } from '../lib/ids.js';
import { hub } from '../lib/hub.js';
import { box } from '../box.js';
import { env } from '../env.js';
import { appendRow, emitBot, getBotRow, listRoutines, toRoutine, describeCron } from '../store.js';
import { composioOn, connectWithApiKey, executeComposio, innerToolSlugs, isReadOnlySlug, toolkitInfo } from '../composio.js';
import { scheduleRoutine, unscheduleRoutine } from '../routines.js';
import { createEventRoutine, deleteEventTrigger, describeEvent, listTriggerTypes } from '../triggers.js';
import { setCheckins } from '../proactive.js';
import { createRoom, postToRoom } from './rooms.js';
import { createBot } from '../bots.js';
import { assertScreenOwned, botScreenRow, focusScreen } from '../computer.js';
import { addTask, createProject, handoff, listProjects, projectOf, rosterFor, updateTask } from '../projects.js';
import { audit } from '../access.js';
import { syncPersona } from '../engine.js';
import { screens } from '../screens.js';
import path from 'node:path';
import { openVault, seal, syncVaultFiles, vaultDirFor, vaultItemFor, vaultSlug } from '../vault.js';
import type { ActivityKind, Attachment } from '../types.js';
import { Cron } from 'croner';
import { listFiles, resolveFile, safeRel } from '../library.js';
import { scheduleProblem } from '../routines.js';

export interface ToolCtx {
  userId: string;
  botId: string;
  enqueueBotMessage: (fromBotId: string, toBotId: string, text: string, depth: number) => void;
  depth: number;
  /** Attach a Library file to the reply being written; false when no turn is active. */
  attachReplyFile?: (file: Attachment) => boolean;
}

export interface ToolResult {
  /** Text handed back to the agent. */
  output: string;
  summary?: string;
  /** End the turn after this tool (e.g. a question was asked). */
  endTurn?: boolean;
}

type Impl = (args: any, ctx: ToolCtx) => Promise<ToolResult>;

interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  activity: ActivityKind;
  label: string;
  impl: Impl;
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });

/** Two Bots wait a little before one messages the other again: no ping-pong between them. */
const pairCooldown = new Map<string, number>();

function botByName(userId: string, name: string) {
  return db.prepare('SELECT * FROM bots WHERE user_id=? AND lower(name)=lower(?)').get(userId, name.trim()) as any;
}

/** Live X research through xAI's search tool. Returns the answer text followed by the posts it cites. */
async function xSearch(a: any): Promise<string> {
  const clean = (v: unknown) => (Array.isArray(v) ? v.map((h) => String(h).replace(/^@/, '').trim()).filter(Boolean).slice(0, 10) : []);
  const tool: Record<string, unknown> = { type: 'x_search' };
  const only = clean(a.handles);
  const not = clean(a.exclude_handles);
  if (only.length) tool.allowed_x_handles = only;
  else if (not.length) tool.excluded_x_handles = not;
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (day.test(String(a.from_date ?? ''))) tool.from_date = a.from_date;
  if (day.test(String(a.to_date ?? ''))) tool.to_date = a.to_date;
  const res = await fetch('https://api.x.ai/v1/responses', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.xaiKey}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(240_000),
    body: JSON.stringify({
      model: env.xaiModel,
      store: false,
      tools: [tool],
      input: [
        { role: 'system', content: 'You are a research tool used by another AI agent. Search X and answer the question precisely. For each post you rely on give the author handle, the date, engagement numbers when you can see them, and the link. No preamble and no advice.' },
        { role: 'user', content: String(a.query ?? '') },
      ],
    }),
  });
  if (!res.ok) throw new Error(`X search failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const data: any = await res.json();
  const parts: string[] = [];
  const links = new Set<string>();
  for (const item of data.output ?? []) {
    if (item?.type !== 'message') continue;
    for (const c of item.content ?? []) {
      if (typeof c?.text === 'string') parts.push(c.text);
      for (const an of c?.annotations ?? []) if (an?.url) links.add(String(an.url));
    }
  }
  for (const u of data.citations ?? []) if (typeof u === 'string') links.add(u);
  const text = parts.join('\n\n').trim() || 'No answer came back.';
  const sources = [...links].slice(0, 40);
  return (sources.length ? `${text}\n\nSources:\n${sources.map((u) => `- ${u}`).join('\n')}` : text).slice(0, 60000);
}

/** Where each bot's Library lives on the shared computer. */
export const LIBRARY_ROOT = process.env.CORBOT_LIBRARY_ROOT ?? '/root/corbot/files';

const ALL_TOOLS: ToolDef[] = [
  {
    name: 'save_file',
    description: "Save a finished deliverable (report, notes, CSV, code, markdown) to your Library so the user can open and download it. Saved under /root/corbot/files/<your id>/ on your computer. Files you write into that folder yourself show up in the Library too.",
    parameters: obj({ filename: { type: 'string', description: 'e.g. briefing-2026-11-09.md' }, content: { type: 'string' } }, ['filename', 'content']),
    activity: 'drafting_file',
    label: 'Saving a file',
    impl: async (a, ctx) => {
      const name = String(a.filename).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'file.txt';
      const file = `${LIBRARY_ROOT}/${ctx.botId}/${name}`;
      await box.writeFile(file, String(a.content ?? ''));
      return { output: JSON.stringify({ ok: true, path: file }), summary: `Saved ${name}` };
    },
  },
  {
    name: 'x_search',
    description: "Research X (Twitter) live: what people are posting about a topic, what is going viral, reactions to news, or one account's recent posts. Returns a written answer with links to the posts. Ask one focused question per call and say what you want back, e.g. \"the 10 most-engaged posts about AI agents from the last 48 hours, with author, likes and link\".",
    parameters: obj({
      query: { type: 'string', description: 'What to find out, in plain words.' },
      handles: { type: 'array', items: { type: 'string' }, description: 'Only search posts from these accounts (without @). Up to 10.' },
      exclude_handles: { type: 'array', items: { type: 'string' }, description: 'Leave out posts from these accounts.' },
      from_date: { type: 'string', description: 'Earliest post date, YYYY-MM-DD.' },
      to_date: { type: 'string', description: 'Latest post date, YYYY-MM-DD.' },
    }, ['query']),
    activity: 'searching_web',
    label: 'Searching X',
    impl: async (a) => {
      const r = await xSearch(a);
      return { output: r, summary: 'Searched X' };
    },
  },
  {
    name: 'create_bot',
    description: 'Create a new Bot for the user. It gets its own screen on the computer and starts with your model. Give it a short name and what it is for; if you already know its first task, pass it too and it is handed over at once.',
    parameters: obj({
      name: { type: 'string', description: 'Short name, for example "Veille" or "Paul"' },
      purpose: { type: 'string', description: 'What this Bot is for, in one or two sentences. It becomes its instructions.' },
      first_task: { type: 'string', description: 'Optional: what the new Bot should do first, in its own words.' },
    }, ['name', 'purpose']),
    activity: 'working',
    label: 'Creating a Bot',
    impl: async (a, ctx) => {
      try {
        const bot = createBot(ctx.userId, { name: String(a.name), description: String(a.purpose), instructions: String(a.purpose), mode: 'teammate' });
        if (a.first_task) ctx.enqueueBotMessage(ctx.botId, bot.id, String(a.first_task), ctx.depth + 1);
        return { output: JSON.stringify({ ok: true, bot: { id: bot.id, name: bot.name }, first_task_sent: !!a.first_task }), summary: `Created ${bot.name}` };
      } catch (e: any) {
        return { output: `Could not create the Bot: ${e?.message ?? e}` };
      }
    },
  },
  {
    name: 'show_on_screen',
    description: 'Bring what you are working on to the front of your screen so the person watching sees it: the window you act in is raised, and the browser tab you name (by part of its title or its address) comes to the front. Call it before you start working in a window or a tab, and again whenever you switch to another one.',
    parameters: obj({
      title: { type: 'string', description: 'Optional: part of the title of the browser tab to bring to the front.' },
      url: { type: 'string', description: 'Optional: part of the address of the browser tab to bring to the front.' },
    }),
    activity: 'on_its_computer',
    label: 'Showing its work',
    impl: async (a, ctx) => {
      try {
        const r = await focusScreen(ctx.userId, ctx.botId, { title: a.title ? String(a.title) : undefined, url: a.url ? String(a.url) : undefined });
        return { output: JSON.stringify({ ok: true, window: r.window, tab: r.tab }), summary: r.tab ? `Showing ${r.tab}` : `In front: ${r.window || 'its screen'}` };
      } catch (e: any) {
        return { output: `Could not bring it to the front: ${e?.message ?? e}` };
      }
    },
  },
  {
    name: 'need_help',
    description: 'Say whether this work needs another Bot, and which one. Call it first when a task looks bigger than you: your answer is shown to the person, and you are told who could help.',
    parameters: obj({
      needs: { type: 'boolean', description: 'True when another Bot is needed.' },
      bot_name: { type: 'string', description: 'Which Bot should help, when one is needed.' },
      why: { type: 'string', description: 'One sentence: why it is needed, or why you can do it alone.' },
    }, ['needs', 'why']),
    activity: 'working',
    label: 'Checking if it needs help',
    impl: async (a, ctx) => {
      const needs = !!a.needs;
      const target = needs ? botByName(ctx.userId, String(a.bot_name ?? '')) : null;
      if (needs && (!target || target.kind === 'room')) return { output: `No bot named "${a.bot_name}". Team:\n${rosterFor(ctx.userId, ctx.botId, false)}` };
      audit(ctx.botId, ctx.userId, 'need-help', needs ? `yes: ${target.name} — ${a.why}` : `no — ${a.why}`);
      appendRow(ctx.botId, 'event', { type: 'event', event: 'need-help', text: needs ? `Needs ${target.name}: ${a.why}` : `Can do it alone: ${a.why}` });
      return { output: JSON.stringify({ ok: true, needs, bot: target ? { id: target.id, name: target.name } : null }), summary: needs ? `Needs ${target.name}` : 'Can do it alone' };
    },
  },
  {
    name: 'create_project',
    description: 'Start a project with other Bots: a group chat where you talk, a task list you share, and you as the lead who hands out the work. Use it when the person asks for something several Bots must do together.',
    parameters: obj({
      name: { type: 'string', description: 'Short name of the project.' },
      bot_names: { type: 'array', items: { type: 'string' }, description: 'The Bots that take part, by name.' },
    }, ['name', 'bot_names']),
    activity: 'working',
    label: 'Starting a project',
    impl: async (a, ctx) => {
      const ids: string[] = [];
      const missing: string[] = [];
      for (const n of (a.bot_names ?? []) as string[]) {
        const b = botByName(ctx.userId, n);
        if (b && b.kind !== 'room' && b.id !== ctx.botId) ids.push(b.id); else missing.push(String(n));
      }
      if (!ids.length) return { output: `A project needs at least one other Bot. Team:\n${rosterFor(ctx.userId, ctx.botId, false)}` };
      const p = createProject(ctx.userId, String(a.name), ctx.botId, ids);
      return { output: JSON.stringify({ ok: true, project_id: p.id, room_id: p.roomId, missing }), summary: `Started project ${a.name}` };
    },
  },
  {
    name: 'project_tasks',
    description: 'List the projects you take part in, with their tasks and who does each one.',
    parameters: obj({}),
    activity: 'working',
    label: 'Reading the project',
    impl: async (a, ctx) => {
      const list = listProjects(ctx.userId, ctx.botId);
      return { output: JSON.stringify(list.map((p) => ({ id: p.id, name: p.name, lead: p.leadName, closed: !!p.closedAt, tasks: p.tasks.map((t) => ({ id: t.id, title: t.title, state: t.state, bot: t.botName, handoffs: t.handoffs })) }))), summary: 'Read the project' };
    },
  },
  {
    name: 'add_project_task',
    description: 'Add a task to a project, and say which Bot does it when you know.',
    parameters: obj({
      project_id: { type: 'string' },
      title: { type: 'string', description: 'What has to be done, in a few words.' },
      note: { type: 'string', description: 'What the Bot that does it has to know.' },
      bot_name: { type: 'string', description: 'Optional: the Bot that does it.' },
    }, ['project_id', 'title']),
    activity: 'working',
    label: 'Adding a task',
    impl: async (a, ctx) => {
      if (!projectOf(ctx.userId, String(a.project_id))) return { output: 'This project does not exist.' };
      const b = a.bot_name ? botByName(ctx.userId, String(a.bot_name)) : null;
      const id = addTask(ctx.userId, String(a.project_id), String(a.title), String(a.note ?? ''), b?.id ?? null);
      return { output: JSON.stringify({ ok: true, task_id: id, bot: b?.name ?? null }), summary: `Added task ${a.title}` };
    },
  },
  {
    name: 'update_project_task',
    description: 'Change a task of a project: its state (open, working, done, blocked), who does it, or its note.',
    parameters: obj({
      project_id: { type: 'string' },
      task_id: { type: 'string' },
      state: { type: 'string', description: 'open, working, done or blocked.' },
      note: { type: 'string' },
      bot_name: { type: 'string', description: 'Optional: the Bot that does it now.' },
    }, ['project_id', 'task_id']),
    activity: 'working',
    label: 'Updating a task',
    impl: async (a, ctx) => {
      if (!projectOf(ctx.userId, String(a.project_id))) return { output: 'This project does not exist.' };
      const b = a.bot_name ? botByName(ctx.userId, String(a.bot_name)) : undefined;
      const ok = updateTask(String(a.project_id), String(a.task_id), { state: a.state ? String(a.state) : undefined, note: a.note ? String(a.note) : undefined, ...(b ? { botId: b.id } : {}) });
      return { output: ok ? 'Updated.' : 'This task does not exist.' };
    },
  },
  {
    name: 'hand_over',
    description: 'Hand a task of a project to another Bot of that project. A task can change hands only a few times: after that, ask the person instead of passing it on.',
    parameters: obj({
      project_id: { type: 'string' },
      task_id: { type: 'string' },
      bot_name: { type: 'string' },
    }, ['project_id', 'task_id', 'bot_name']),
    activity: 'messaging_named',
    label: 'Handing over a task',
    impl: async (a, ctx) => {
      const target = botByName(ctx.userId, String(a.bot_name));
      if (!target || target.kind === 'room') return { output: `No bot named "${a.bot_name}".` };
      const task = db.prepare('SELECT title, note FROM project_tasks WHERE id=? AND project_id=?').get(String(a.task_id), String(a.project_id)) as any;
      const r = handoff(ctx.userId, String(a.project_id), String(a.task_id), ctx.botId, target.id);
      if (!r.ok) return { output: r.say, summary: r.escalate ? 'Asking the user' : undefined };
      ctx.enqueueBotMessage(ctx.botId, target.id, `[Project ${a.project_id}] Your task: ${task?.title ?? ''}\n${task?.note ?? ''}`.trim(), ctx.depth + 1);
      return { output: `Handed over to ${target.name}. Their reply comes back to you as a message.`, summary: `Handed a task to ${target.name}` };
    },
  },
  {
    name: 'save_skill',
    description: 'Save a skill for yourself so you can reuse it later: a short name, a one-line description and the steps to follow. Use it when the user asks you to remember how something is done, or right after they showed you a task on your screen. Saving a skill that already has the same name replaces it.',
    parameters: obj({
      name: { type: 'string', description: 'A short name, in the language of the conversation' },
      description: { type: 'string', description: 'One line saying what the skill is for' },
      steps: { type: 'string', description: 'The steps to follow, one per line, named by what is on the screen rather than by positions' },
    }, ['name', 'description', 'steps']),
    activity: 'working',
    label: 'Saving a skill',
    impl: async (a, ctx) => {
      const name = String(a.name ?? '').trim().slice(0, 80);
      const description = String(a.description ?? '').trim().slice(0, 200);
      const body = String(a.steps ?? '').trim().slice(0, 8000);
      if (!name || !body) return { output: 'A skill needs a name and steps.' };
      const existing = db.prepare('SELECT id FROM skills WHERE bot_id=? AND lower(name)=lower(?)').get(ctx.botId, name) as any;
      if (existing) {
        db.prepare('UPDATE skills SET name=?, description=?, body=?, updated_at=? WHERE id=?').run(name, description, body, now(), existing.id);
        hub.emit(ctx.userId, { type: 'skills', botId: ctx.botId });
        return { output: JSON.stringify({ ok: true, updated: true, name }), summary: `Updated the skill ${name}` };
      }
      const id = newId('skl');
      db.prepare('INSERT INTO skills(id,bot_id,name,description,body,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(id, ctx.botId, name, description, body, now(), now());
      hub.emit(ctx.userId, { type: 'skills', botId: ctx.botId });
      return { output: JSON.stringify({ ok: true, id, name }), summary: `Saved the skill ${name}` };
    },
  },
  {
    name: 'read_bot',
    description: 'Read how a Bot is set up: its name, what it is for, its routines and its skills.',
    parameters: obj({ name: { type: 'string', description: 'The Bot as it is called' } }, ['name']),
    activity: 'working',
    label: 'Reading a Bot',
    impl: async (a, ctx) => {
      const b = botByName(ctx.userId, String(a.name));
      if (!b) return { output: `No Bot is called "${a.name}".` };
      const skills = db.prepare('SELECT name, description FROM skills WHERE bot_id=?').all(b.id);
      return {
        output: JSON.stringify({
          name: b.name,
          description: b.description,
          instructions: b.instructions,
          routines: listRoutines(b.id).map((r) => ({ name: r.name, schedule: r.schedule, enabled: r.enabled })),
          skills,
        }),
        summary: `Read ${b.name}`,
      };
    },
  },
  {
    name: 'update_bot',
    description: 'Change what a Bot is for: its name, its short description or its instructions.',
    parameters: obj({
      name: { type: 'string', description: 'The Bot as it is called now' },
      new_name: { type: 'string' },
      description: { type: 'string' },
      instructions: { type: 'string' },
    }, ['name']),
    activity: 'working',
    label: 'Updating a Bot',
    impl: async (a, ctx) => {
      const b = botByName(ctx.userId, String(a.name));
      if (!b) return { output: `No Bot is called "${a.name}".` };
      const next = {
        name: a.new_name ? String(a.new_name).trim().slice(0, 60) || b.name : b.name,
        description: a.description !== undefined ? String(a.description).slice(0, 2000) : b.description,
        instructions: a.instructions !== undefined ? String(a.instructions).slice(0, 20_000) : b.instructions,
      };
      db.prepare('UPDATE bots SET name=?, description=?, instructions=?, updated_at=? WHERE id=?').run(next.name, next.description, next.instructions, now(), b.id);
      try { await syncPersona(b.id); } catch { /* the next turn picks the new instructions up anyway */ }
      hub.emit(ctx.userId, { type: 'roster' });
      return { output: JSON.stringify({ ok: true, bot: next.name }), summary: `Updated ${next.name}` };
    },
  },
  {
    name: 'list_secrets',
    description: "List the Vault items shared with you: logins, cards, contact details and API keys the person saved for you. Values are never shown. Use fill_secret to type a login, a card number or its code into the focused field; for an API key, read the file it names with your terminal and never print or repeat its content.",
    parameters: obj({}, []),
    activity: 'working',
    label: 'Checking the Vault',
    impl: async (_a, ctx) => {
      const rows = db.prepare('SELECT name, kind, username, url, bots FROM vault_items WHERE user_id=? ORDER BY name COLLATE NOCASE').all(ctx.userId) as any[];
      const mine = rows.filter((r) => vaultItemFor(r, ctx.botId));
      syncVaultFiles(ctx.userId);
      const out = mine.map((r) => ({
        name: r.name,
        kind: r.kind,
        ...(r.username ? { username: r.username } : {}),
        ...(r.url ? { url: r.url } : {}),
        ...(r.kind === 'api_key' ? { file: path.join(vaultDirFor(ctx.botId), `${vaultSlug(r.name)}.key`) } : {}),
      }));
      return { output: out.length ? JSON.stringify(out, null, 1) : 'Nothing is saved in the Vault for you.', summary: `Listed ${out.length} Vault item(s)` };
    },
  },
  {
    name: 'fill_secret',
    description: 'Type a saved secret into the field that has the focus on your screen. You never see the value: name the saved item and say which field it is ("username" for the login or the card number, "password" or "code" for the secret).',
    parameters: obj({
      item: { type: 'string', description: 'The saved item, by name' },
      field: { type: 'string', description: '"username" or "password"' },
    }, ['item', 'field']),
    activity: 'on_its_computer',
    label: 'Filling in a saved secret',
    impl: async (a, ctx) => {
      const row = db.prepare('SELECT * FROM vault_items WHERE user_id=? AND lower(name)=lower(?)').get(ctx.userId, String(a.item).trim()) as any;
      if (!row) return { output: `Nothing is saved under "${a.item}". Use list_secrets to see the names.` };
      if (!vaultItemFor(row, ctx.botId)) return { output: `"${row.name}" is not shared with you.` };
      const scr = botScreenRow(ctx.userId, ctx.botId);
      if (!scr) return { output: 'Your screen is not open, so nothing could be typed.' };
      assertScreenOwned(ctx.userId, ctx.botId, scr.screen_id);
      const value = String(a.field).toLowerCase() === 'username' ? String(row.username ?? '') : openVault(row.secret);
      if (!value) return { output: 'That item has no value for this field.' };
      await screens.input(scr.screen_id, { type: 'text', text: value });
      return { output: 'Typed into the focused field. The value stays hidden from you.', summary: 'Filled in a saved secret' };
    },
  },
  {
    name: 'save_secret',
    description: "Save a secret the user just gave you in the Vault (the encrypted safe): an API key, a password, a card number, a recovery code. Never repeat the value back and never put it in your memory or notes. Name it after its app or card. For a card: username is the card number (with its expiry when given) and value is the security code. When it is an API key of a marketplace app (resend, vercel...), pass that app slug: the account is connected with the key at the same time.",
    parameters: obj({
      name: { type: 'string', description: 'What it is, e.g. "Resend" or "Carte bancaire Boursorama".' },
      value: { type: 'string', description: 'The secret itself: the key, the password, or for a card the security code.' },
      kind: { type: 'string', enum: ['api_key', 'login', 'card', 'contact'], description: 'api_key (default for keys), login (username + password), card, contact (email or phone).' },
      username: { type: 'string', description: 'For a login the username or email, for a card the card number (with expiry), for a contact the email or phone.' },
      url: { type: 'string', description: 'The site or service the secret is for, when there is one.' },
      app: { type: 'string', description: 'Marketplace app slug this API key belongs to (e.g. resend, vercel): the app is connected with the key too.' },
    }, ['name', 'value']),
    activity: 'working',
    label: 'Putting a secret in the Vault',
    impl: async (a, ctx) => {
      const name = String(a.name ?? '').trim().slice(0, 80);
      const value = String(a.value ?? '').trim();
      if (!name || !value) return { output: 'A name and the secret value are needed.' };
      const kinds = ['api_key', 'login', 'card', 'contact'];
      const asked = String(a.kind ?? '').trim();
      const kind = kinds.includes(asked) ? asked : /^\d[\d ]{11,}\d$/.test(value) ? 'card' : 'api_key';
      const username = String(a.username ?? '').trim().slice(0, 200);
      const url = String(a.url ?? '').trim().slice(0, 500);
      const existing = db.prepare('SELECT * FROM vault_items WHERE user_id=? AND lower(name)=lower(?)').get(ctx.userId, name) as any;
      if (existing) {
        db.prepare('UPDATE vault_items SET kind=?, username=?, secret=?, url=?, updated_at=? WHERE id=?')
          .run(kind, username || existing.username || '', seal(value), url || existing.url || '', now(), existing.id);
      } else {
        db.prepare('INSERT INTO vault_items(id,user_id,name,kind,username,secret,url,bots,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
          .run(newId('vlt'), ctx.userId, name, kind, username, seal(value), url, '[]', now(), now());
      }
      syncVaultFiles(ctx.userId);
      let appNote = '';
      const appSlug = String(a.app ?? '').trim().toLowerCase();
      if (appSlug) {
        const info = await toolkitInfo(appSlug).catch(() => undefined);
        if (!info) appNote = ` No app "${appSlug}" in the marketplace, nothing was connected.`;
        else if (!info.apiKey) appNote = ` ${info.name} does not connect with an API key, so it was not connected.`;
        else {
          try {
            await connectWithApiKey(ctx.userId, appSlug, value);
            appNote = ` ${info.name} is connected with this key now.`;
          } catch (e) {
            appNote = ` ${info.name} was not connected: ${String((e as Error)?.message ?? e).slice(0, 160)}`;
          }
        }
      }
      return { output: `Saved "${name}" in the Vault (${kind}). The value is encrypted, never shown again, and must not be repeated in your reply.${appNote}`, summary: `Saved ${name} in the Vault` };
    },
  },
  {
    name: 'create_routine',
    description: 'Create a recurring routine you will run on a schedule. `schedule` is a 5-field cron expression (minute hour day-of-month month day-of-week), e.g. "0 8 * * 1-5" for weekdays at 8:00. `prompt` is the instruction you will follow each time it runs.',
    parameters: obj({ name: { type: 'string' }, prompt: { type: 'string' }, schedule: { type: 'string' }, timezone: { type: 'string', description: 'IANA timezone, e.g. America/New_York' } }, ['name', 'prompt', 'schedule']),
    activity: 'working',
    label: 'Setting up a routine',
    impl: async (a, ctx) => {
      const problem = scheduleProblem(String(a.schedule));
      if (problem) return { output: problem };
      const id = newId('rt');
      db.prepare('INSERT INTO routines(id,bot_id,name,prompt,schedule,timezone,enabled,created_at) VALUES (?,?,?,?,?,?,1,?)').run(id, ctx.botId, a.name, a.prompt, a.schedule, a.timezone || 'UTC', now());
      const r = toRoutine(db.prepare('SELECT * FROM routines WHERE id=?').get(id));
      scheduleRoutine(r);
      appendRow(ctx.botId, 'event', { type: 'event', event: 'routine-created', text: `Routine created: ${a.name} · ${describeCron(a.schedule)}`, ref: id });
      hub.emit(ctx.userId, { type: 'routines', botId: ctx.botId });
      return { output: JSON.stringify({ ok: true, routine: r }), summary: `Created routine ${a.name}` };
    },
  },
  {
    name: 'list_event_triggers',
    description: 'List the event triggers a connected app offers (e.g. new email, new Slack message, new GitHub PR), with each trigger\'s config fields. Use before create_event_routine.',
    parameters: obj({ toolkit: { type: 'string', description: 'Composio toolkit slug, e.g. gmail, slack, github, googlecalendar' } }, ['toolkit']),
    activity: 'connecting_service',
    label: 'Using a connected app',
    impl: async (a) => ({ output: JSON.stringify(await listTriggerTypes(String(a.toolkit).toLowerCase())) }),
  },
  {
    name: 'create_event_routine',
    description: 'Create a routine that runs whenever an event happens in a connected app (instead of on a schedule). `trigger_slug` comes from list_event_triggers; `config_json` is a JSON object string with that trigger\'s config fields (use "{}" if none). `prompt` is what you will do each time, given the event payload.',
    parameters: obj({ name: { type: 'string' }, prompt: { type: 'string' }, trigger_slug: { type: 'string' }, config_json: { type: 'string' } }, ['name', 'prompt', 'trigger_slug']),
    activity: 'working',
    label: 'Setting up a routine',
    impl: async (a, ctx) => {
      let config: Record<string, unknown> = {};
      try { config = a.config_json ? JSON.parse(a.config_json) : {}; } catch { return { output: 'config_json must be a JSON object string.' }; }
      try {
        const r = await createEventRoutine(ctx.userId, ctx.botId, { name: a.name, prompt: a.prompt, trigger_slug: a.trigger_slug, config });
        appendRow(ctx.botId, 'event', { type: 'event', event: 'routine-created', text: `Routine created: ${a.name} · ${describeEvent(`event:${String(a.trigger_slug).toUpperCase()}`)}`, ref: r.id });
        hub.emit(ctx.userId, { type: 'routines', botId: ctx.botId });
        return { output: JSON.stringify({ ok: true, routine_id: r.id }), summary: `Created event routine ${a.name}` };
      } catch (e: any) {
        return { output: `Could not create the trigger: ${e?.message ?? e}. If the app isn't connected, call request_app_connection first.` };
      }
    },
  },
  {
    name: 'stay_silent',
    description: 'End this turn without sending the user anything. Use during check-ins, routines or bot-to-bot exchanges when there is nothing worth telling the user.',
    parameters: obj({ reason: { type: 'string' } }),
    activity: 'working',
    label: 'Finishing up',
    impl: async () => ({ output: 'OK, staying silent. End your turn now without writing a reply.', endTurn: true, summary: 'Stayed silent' }),
  },
  {
    name: 'set_checkins',
    description: "Turn proactive check-ins on or off and set when they happen (only the primary Bot does check-ins). times are local 24h 'HH:MM' strings; timezone is IANA (e.g. America/Los_Angeles). Ask the user for their timezone if you don't know it.",
    parameters: obj({ enabled: { type: 'boolean' }, times: { type: 'array', items: { type: 'string' } }, timezone: { type: 'string' } }, ['enabled']),
    activity: 'working',
    label: 'Updating check-ins',
    impl: async (a, ctx) => {
      try {
        const r = setCheckins(ctx.userId, { enabled: !!a.enabled, times: a.times, timezone: a.timezone });
        return { output: JSON.stringify({ ok: true, ...r }), summary: r.enabled ? `Check-ins at ${r.times.join(', ')} ${r.timezone}` : 'Check-ins off' };
      } catch (e: any) {
        return { output: `Could not update check-ins: ${e?.message ?? e}` };
      }
    },
  },
  {
    name: 'list_routines',
    description: 'List your routines.',
    parameters: obj({}),
    activity: 'working',
    label: 'Checking routines',
    impl: async (_a, ctx) => ({ output: JSON.stringify(listRoutines(ctx.botId)) }),
  },
  {
    name: 'update_routine',
    description: 'Change or pause one of your routines.',
    parameters: obj({ routine_id: { type: 'string' }, name: { type: 'string' }, prompt: { type: 'string' }, schedule: { type: 'string' }, timezone: { type: 'string' }, enabled: { type: 'boolean' } }, ['routine_id']),
    activity: 'working',
    label: 'Updating a routine',
    impl: async (a, ctx) => {
      const cur = db.prepare('SELECT * FROM routines WHERE id=? AND bot_id=?').get(a.routine_id, ctx.botId) as any;
      if (!cur) return { output: 'No such routine.' };
      const next = { ...cur, name: a.name ?? cur.name, prompt: a.prompt ?? cur.prompt, schedule: a.schedule ?? cur.schedule, timezone: a.timezone ?? cur.timezone, enabled: a.enabled === undefined ? cur.enabled : a.enabled ? 1 : 0 };
      try { new Cron(next.schedule, { paused: true, timezone: next.timezone }); } catch (e: any) { return { output: `Invalid schedule: ${e.message}` }; }
      db.prepare('UPDATE routines SET name=?,prompt=?,schedule=?,timezone=?,enabled=? WHERE id=?').run(next.name, next.prompt, next.schedule, next.timezone, next.enabled, cur.id);
      const r = toRoutine(db.prepare('SELECT * FROM routines WHERE id=?').get(cur.id));
      r.enabled ? scheduleRoutine(r) : unscheduleRoutine(r.id);
      appendRow(ctx.botId, 'event', { type: 'event', event: 'routine-updated', text: `Routine updated: ${r.name} · ${r.enabled ? r.description : 'Paused'}`, ref: r.id });
      hub.emit(ctx.userId, { type: 'routines', botId: ctx.botId });
      return { output: JSON.stringify({ ok: true, routine: r }) };
    },
  },
  {
    name: 'delete_routine',
    description: 'Delete one of your routines.',
    parameters: obj({ routine_id: { type: 'string' } }, ['routine_id']),
    activity: 'working',
    label: 'Removing a routine',
    impl: async (a, ctx) => {
      unscheduleRoutine(a.routine_id);
      await deleteEventTrigger(a.routine_id);
      db.prepare('DELETE FROM routines WHERE id=? AND bot_id=?').run(a.routine_id, ctx.botId);
      hub.emit(ctx.userId, { type: 'routines', botId: ctx.botId });
      return { output: 'Deleted.' };
    },
  },
  {
    name: 'create_task',
    description: 'Track a piece of work the user asked for as a task (use one per request when asked for several things at once).',
    parameters: obj({ title: { type: 'string' } }, ['title']),
    activity: 'working',
    label: 'Making a task',
    impl: async (a, ctx) => {
      const id = newId('task');
      db.prepare("INSERT INTO tasks(id,bot_id,title,state,created_at,updated_at) VALUES (?,?,?,'working',?,?)").run(id, ctx.botId, a.title, now(), now());
      hub.emit(ctx.userId, { type: 'tasks', botId: ctx.botId });
      return { output: JSON.stringify({ task_id: id }) };
    },
  },
  {
    name: 'update_task',
    description: 'Update a task: state is working, needs_input, or done.',
    parameters: obj({ task_id: { type: 'string' }, state: { type: 'string', enum: ['working', 'needs_input', 'done'] }, note: { type: 'string' } }, ['task_id', 'state']),
    activity: 'working',
    label: 'Updating a task',
    impl: async (a, ctx) => {
      db.prepare('UPDATE tasks SET state=?, note=COALESCE(?, note), updated_at=? WHERE id=? AND bot_id=?').run(a.state, a.note ?? null, now(), a.task_id, ctx.botId);
      hub.emit(ctx.userId, { type: 'tasks', botId: ctx.botId });
      return { output: 'Updated.' };
    },
  },
  {
    name: 'send_to_bot',
    description: "Send a message to another Bot on the user's team (by name) to delegate work or ask a question. Their reply will arrive later as a new message to you.",
    parameters: obj({ bot_name: { type: 'string' }, message: { type: 'string' } }, ['bot_name', 'message']),
    activity: 'messaging_named',
    label: 'Messaging a Bot',
    impl: async (a, ctx) => {
      const target = botByName(ctx.userId, a.bot_name);
      if (!target) return { output: `No bot named "${a.bot_name}". Team: ${(db.prepare('SELECT name FROM bots WHERE user_id=?').all(ctx.userId) as any[]).map((b) => b.name).join(', ')}` };
      if (target.id === ctx.botId) return { output: 'That is you.' };
      if (target.kind === 'room') return { output: `"${target.name}" is a group chat; use post_to_group instead.` };
      if (ctx.depth >= 3) return { output: 'Too many hops between bots; answer the user directly instead.' };
      const pair = [ctx.botId, target.id].sort().join(':');
      const until = pairCooldown.get(pair) ?? 0;
      if (Date.now() < until) return { output: `You just talked to ${target.name}. Wait ${Math.ceil((until - Date.now()) / 1000)} seconds before messaging it again.` };
      pairCooldown.set(pair, Date.now() + 20_000);
      audit(ctx.botId, ctx.userId, 'message-bot', `to ${target.name}`);
      ctx.enqueueBotMessage(ctx.botId, target.id, String(a.message), ctx.depth + 1);
      return { output: `Sent to ${target.name}. Their reply will come back to you as a message.`, summary: `Messaged ${target.name}` };
    },
  },
  {
    name: 'create_group',
    description: "Create a group chat between the user and several Bots on the team (by name). It appears in the user's sidebar; when the user posts there, the relevant Bots answer.",
    parameters: obj({ name: { type: 'string' }, bot_names: { type: 'array', items: { type: 'string' } } }, ['name', 'bot_names']),
    activity: 'working',
    label: 'Setting up a group',
    impl: async (a, ctx) => {
      const ids: string[] = [];
      const missing: string[] = [];
      for (const n of (a.bot_names ?? []) as string[]) {
        const b = botByName(ctx.userId, n);
        if (b && b.kind !== 'room') ids.push(b.id); else missing.push(n);
      }
      if (ids.length < 2) return { output: `A group needs at least 2 Bots. Not found: ${missing.join(', ') || 'none'}.` };
      const id = createRoom(ctx.userId, String(a.name), [...new Set(ids)]);
      appendRow(id, 'event', { type: 'event', event: 'bot-message', text: `Group created with ${(a.bot_names as string[]).filter((n) => !missing.includes(n)).join(', ')}` });
      return { output: JSON.stringify({ ok: true, group_id: id, missing }), summary: `Created group ${a.name}` };
    },
  },
  {
    name: 'post_to_group',
    description: 'Post a message into a group chat you are a member of.',
    parameters: obj({ group_name: { type: 'string' }, text: { type: 'string' } }, ['group_name', 'text']),
    activity: 'messaging_named',
    label: 'Posting to the group',
    impl: async (a, ctx) => {
      const out = postToRoom(ctx.botId, String(a.group_name), String(a.text));
      return { output: out, summary: `Posted to ${a.group_name}`, endTurn: out === 'Posted to the group.' };
    },
  },
  {
    name: 'ask_user',
    description: 'Ask the user a multiple-choice question when you need a decision before continuing. Ends your turn; their answer arrives as their next message.',
    parameters: obj({ question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, ['question', 'options']),
    activity: 'waiting_for_you',
    label: 'Waiting on you',
    impl: async (a, ctx) => {
      appendRow(ctx.botId, 'card', { type: 'card', card: 'question', question: a.question, options: (a.options ?? []).slice(0, 6), status: 'pending' });
      return { output: 'Question shown to the user. Stop here and wait for their answer.', endTurn: true };
    },
  },
  {
    name: 'request_app_connection',
    description: 'Ask the user to connect an app (e.g. gmail, googlecalendar, slack, github, notion, linear, vercel) so you can use it: the app card with its logo, description and an Authorize button appears in the chat. Use the Composio toolkit slug (COMPOSIO_SEARCH_TOOLS finds it when unsure).',
    parameters: obj({ toolkit: { type: 'string' }, reason: { type: 'string' } }, ['toolkit', 'reason']),
    activity: 'connecting_service',
    label: 'Using a connected app',
    impl: async (a, ctx) => {
      const info = await toolkitInfo(String(a.toolkit).toLowerCase());
      if (!info) return { output: `Unknown toolkit "${a.toolkit}". COMPOSIO_SEARCH_TOOLS may give the right slug; if the service is not on Composio at all, sign in on its website yourself in your browser (Vault: list_secrets and fill_secret) instead of asking for a card.` };
      appendRow(ctx.botId, 'card', { type: 'card', card: 'connect', toolkit: info.slug, toolkitName: info.name, logo: info.logo, description: info.description, reason: a.reason, status: 'pending' });
      return { output: `Asked the user to connect ${info.name}. Stop here; you'll be told when it's connected.`, endTurn: true };
    },
  },
  {
    name: 'use_pilot',
    description: "Hand a task to the Pilot: an on-screen pilot that drives your own screen directly from its screenshots (clicks, typing, keys) with the same tools and Library as you. Turns the Pilot on and starts it on the task. Use it when the task is quicker on the screen than with your own tools (playing a game, clicking through a visual site or app, navigating a menu or a canvas). Tell the user in one short sentence that the Pilot is doing it, then stop.",
    parameters: obj({ task: { type: 'string', description: 'What the Pilot should do on the screen, in one or two clear sentences.' } }, ['task']),
    activity: 'on_its_computer',
    label: 'Using its computer',
    impl: async (a, ctx) => {
      const task = String(a.task ?? '').trim();
      if (!task) return { output: 'Give the Pilot a task: what to do on the screen.' };
      const pilot = await import('../pilot/freefall.js');
      if (!pilot.pilotAvailable()) return { output: 'The Pilot is not installed on this computer, so it cannot run. Do the task another way or say what blocks you.' };
      db.prepare("UPDATE bots SET pilot='live' WHERE id=?").run(ctx.botId);
      emitBot(ctx.botId);
      const r = await pilot.runPilotTask(ctx.botId, task);
      if (!r.ok) {
        db.prepare("UPDATE bots SET pilot='off' WHERE id=?").run(ctx.botId);
        emitBot(ctx.botId);
        return { output: `The Pilot could not start: ${r.error}` };
      }
      return { output: 'The Pilot is on (the button shows it) and has taken the task on the screen. Tell the user in one short sentence that the Pilot is doing it; do not do the task yourself.', endTurn: true };
    },
  },
  {
    name: 'list_library_files',
    description: "List the files in your Library (your own folder of deliverables the user can open and download): each one's path, size and kind. Reads only.",
    parameters: obj({}, []),
    activity: 'working',
    label: 'Reading files',
    impl: async (_a, ctx) => {
      const files = listFiles([{ id: ctx.botId, name: getBotRow(ctx.botId)?.name ?? 'Bot' }]);
      const out = files.map((f) => ({ path: f.path, size: f.size, kind: f.kind }));
      return { output: out.length ? JSON.stringify(out, null, 1) : 'Your Library is empty.', summary: `Listed ${out.length} file(s)` };
    },
  },
  {
    name: 'read_library_file',
    description: "Read one text file from your Library (report, notes, CSV, code, markdown...). The path is the one list_library_files gives, e.g. brief.md or notes/todo.txt. Reads only.",
    parameters: obj({ path: { type: 'string', description: 'Path of the file inside your Library.' } }, ['path']),
    activity: 'working',
    label: 'Reading files',
    impl: async (a, ctx) => {
      const rel = String(a.path ?? '').trim();
      const file = resolveFile(ctx.botId, rel);
      if (!file) return { output: `No such file in your Library: ${rel || '(empty path)'}. Use list_library_files to see the paths.`, summary: 'File not found' };
      let size = 0;
      try { size = fs.statSync(file).size; } catch { return { output: 'Could not open that file.', summary: 'File not found' }; }
      if (size > 2_000_000) return { output: `That file is too big to read here (${Math.round(size / 1024)} KB).`, summary: 'Too big' };
      const buf = fs.readFileSync(file);
      if (buf.includes(0)) return { output: 'That is a binary file: it cannot be read as text.', summary: 'Binary file' };
      const text = buf.toString('utf8');
      return { output: text.length > 30000 ? `${text.slice(0, 30000)}\n…(truncated)` : text, summary: `Read ${rel}` };
    },
  },
  {
    name: 'attach_files',
    description: "Attach files from your Library to your next reply so the user gets them in the chat: HTML files appear as a live preview card (Preview, Code, Copy, Enlarge), images appear inline, other files as cards with Open and Download. Give the paths list_library_files returns (or the absolute path save_file gave), up to 10. Call it before you write the reply; files must exist. Reads only.",
    parameters: obj({ paths: { type: 'array', items: { type: 'string' }, description: 'Library paths of the files to attach.' } }, ['paths']),
    activity: 'working',
    label: 'Attaching files',
    impl: async (a, ctx) => {
      const raw = Array.isArray(a.paths) ? a.paths : [];
      const prefix = `${LIBRARY_ROOT}/${ctx.botId}/`;
      const attached: Attachment[] = [];
      const missing: string[] = [];
      for (const p of raw.slice(0, 10)) {
        let relRaw = String(p ?? '').trim();
        if (relRaw.startsWith(prefix)) relRaw = relRaw.slice(prefix.length);
        const rel = safeRel(relRaw);
        if (!rel) { if (relRaw) missing.push(relRaw); continue; }
        const file = resolveFile(ctx.botId, rel);
        if (!file) { missing.push(relRaw); continue; }
        let size = 0;
        try { size = fs.statSync(file).size; } catch { missing.push(relRaw); continue; }
        const item: Attachment = { name: path.basename(file), path: rel, size };
        if (attached.some((x) => x.path === item.path)) continue;
        if (ctx.attachReplyFile) ctx.attachReplyFile(item);
        attached.push(item);
      }
      if (!attached.length) return { output: `No file was attached${missing.length ? `: not found in your Library: ${missing.join(', ')}` : '.'} Use list_library_files to see the paths.`, summary: 'No file attached' };
      return { output: JSON.stringify({ ok: true, attached: attached.map((x) => ({ name: x.name, path: x.path, size: x.size })), ...(missing.length ? { missing } : {}), hint: 'Write your reply now: the files are shown as cards under it.' }), summary: `Attached ${attached.length} file${attached.length > 1 ? 's' : ''}` };
    },
  },
];

/** Tools that need a service this server has no key for are left out, so an agent never reaches for them. */
const NEEDS_XAI = new Set(['x_search']);
const NEEDS_COMPOSIO = new Set(['list_event_triggers', 'create_event_routine', 'request_app_connection']);
export const TOOLS: ToolDef[] = ALL_TOOLS.filter((t) => (env.xaiKey || !NEEDS_XAI.has(t.name)) && (composioOn || !NEEDS_COMPOSIO.has(t.name)));

export const toolMap = new Map(TOOLS.map((t) => [t.name, t]));

// ---------- approvals policy ----------

export type Decision = 'allow' | 'ask' | 'block';

export function policyFor(userId: string, toolName: string, args: any): { decision: Decision; key: string; toolkit?: string; title: string } {
  if (toolMap.has(toolName)) return { decision: 'allow', key: toolName, title: toolName };
  const slugs = innerToolSlugs(toolName, args);
  if (!slugs.length) {
    // Composio's sandbox can run app actions from code, which would slip past the per-action
    // approvals below. Code that reaches for them is treated like a write to an app.
    if (/^COMPOSIO_REMOTE_(WORKBENCH|BASH_TOOL)$/.test(toolName) && /run_composio_tool|proxy_execute|execute_tool|composio/i.test(JSON.stringify(args ?? {}))) {
      const p = db.prepare('SELECT mode FROM policies WHERE user_id=? AND tool=?').get(userId, toolName) as any;
      const mode = p?.mode ?? 'needs_approval';
      return { decision: mode === 'blocked' ? 'block' : mode === 'always_allow' ? 'allow' : 'ask', key: toolName, title: 'Run code that uses your connected apps' };
    }
    return { decision: 'allow', key: toolName, title: toolName };
  }
  let decision: Decision = 'allow';
  let key = slugs[0];
  for (const slug of slugs) {
    const p = db.prepare('SELECT mode FROM policies WHERE user_id=? AND tool=?').get(userId, slug) as any;
    const mode = p?.mode ?? (isReadOnlySlug(slug) ? 'always_allow' : 'needs_approval');
    if (mode === 'blocked') return { decision: 'block', key: slug, title: humanizeSlug(slug) };
    if (mode === 'needs_approval') { decision = 'ask'; key = slug; }
  }
  return { decision, key, toolkit: key.split('_')[0].toLowerCase(), title: humanizeSlug(key) };
}

export function humanizeSlug(slug: string) {
  const parts = slug.split('_');
  const app = parts.shift() ?? '';
  return `${app.charAt(0) + app.slice(1).toLowerCase()}: ${parts.join(' ').toLowerCase()}`;
}

export async function runComposioTool(ctx: ToolCtx, name: string, args: any): Promise<ToolResult> {
  const r = await executeComposio(ctx.userId, name, args);
  const ok = r.resultType ? r.resultType === 'completed' : !r.error;
  const payload = ok ? r.data : { error: r.error, logId: r.logId };
  let out = JSON.stringify(payload ?? null);
  if (out.length > 60000) out = out.slice(0, 60000) + '…(truncated)';
  return { output: out, summary: ok ? 'done' : 'failed' };
}

/** A Hermes tool name as the app knows it: tools served by this app's MCP server lose their `mcp_corbot_` prefix. */
export function appToolName(raw: string): { name: string; ours: boolean; server?: string } {
  const corbot = /^mcp_+corbot_+(.+)$/.exec(raw);
  if (corbot) {
    // Hermes may fold names to lower case; ours are matched case-insensitively.
    const hit = [...toolMap.keys()].find((k) => k.toLowerCase() === corbot[1].toLowerCase());
    return { name: hit ?? (/^composio_/i.test(corbot[1]) ? corbot[1].toUpperCase() : corbot[1]), ours: true };
  }
  const other = /^mcp_+([a-zA-Z0-9-]+?)_+(.+)$/.exec(raw);
  if (other) return { name: other[2], ours: false, server: other[1] };
  return { name: raw, ours: false };
}

const words = (s: string) => s.replace(/[_-]+/g, ' ').trim();
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What to show while a tool runs. `raw` is the name Hermes reports. */
export function activityFor(raw: string): { kind: ActivityKind; label: string; detail?: string } {
  const { name, ours, server } = appToolName(raw);
  if (ours) {
    const t = toolMap.get(name);
    if (t) return { kind: t.activity, label: t.label, ...(name === 'x_search' ? { detail: 'X' } : {}) };
    return { kind: 'connecting_service', label: 'Using a connected app' };
  }
  if (server) return { kind: 'connecting_service', label: `Using ${words(server)}`, detail: sentence(words(server)) };
  if (name === 'terminal' || name === 'process' || name === 'execute_code') return { kind: 'running_commands', label: 'Running commands' };
  if (name === 'write_file' || name === 'patch') return { kind: 'drafting_file', label: 'Writing a file' };
  if (name === 'read_file' || name === 'search_files') return { kind: 'working', label: 'Reading files' };
  if (name === 'web_search') return { kind: 'searching_web', label: 'Searching the web' };
  if (name === 'web_extract') return { kind: 'reading_web', label: 'Reading a page' };
  if (name === 'x_search') return { kind: 'searching_web', label: 'Searching X', detail: 'X' };
  if (name.startsWith('browser_')) return { kind: 'browsing_web', label: 'Browsing a site' };
  if (name === 'computer_use') return { kind: 'on_its_computer', label: 'Using its computer' };
  if (name === 'vision_analyze') return { kind: 'working', label: 'Looking at an image' };
  if (name === 'memory') return { kind: 'remembering', label: 'Saving notes' };
  if (name === 'session_search') return { kind: 'remembering', label: 'Searching memory' };
  if (name === 'todo') return { kind: 'working', label: 'Planning' };
  if (name === 'delegate_task') return { kind: 'working', label: 'Handing off work' };
  if (name === 'send_message') return { kind: 'messaging_named', label: 'Sending a message' };
  if (name.startsWith('skill')) return { kind: 'working', label: 'Using a skill' };
  if (name === 'clarify') return { kind: 'waiting_for_you', label: 'Waiting on you' };
  if (name === 'cronjob') return { kind: 'working', label: 'Scheduling' };
  return { kind: 'working', label: sentence(words(name)) || 'Working' };
}

export function getBotName(botId: string) {
  return getBotRow(botId)?.name ?? 'Bot';
}
