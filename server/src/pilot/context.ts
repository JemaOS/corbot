import fs from 'node:fs';
import path from 'node:path';
import { instructionsFor } from '../agent/prompt.js';
import { listTools } from '../mcp.js';
import { listFiles } from '../library.js';
import { getBotRow } from '../store.js';

/**
 * What the pilot's brain is told about the team app: the same instructions Hermes gets (persona,
 * skills, connected apps, routines, team), the list of tools the Bot may call with a `tool NAME {json}`
 * line, and the files in its Library. The pilot calls them through the app's MCP endpoint, like Hermes.
 */

const HERMES_TOOLS_LINE = 'The app gives you extra tools through its MCP server "corbot"; their names carry that prefix (save_file appears as mcp_corbot_save_file or mcp__corbot__save_file).';

function typeOf(schema: any): string {
  if (!schema || typeof schema !== 'object') return 'any';
  if (Array.isArray(schema.enum)) return schema.enum.map((v: any) => JSON.stringify(v)).join('|');
  if (Array.isArray(schema.anyOf)) return schema.anyOf.map(typeOf).join('|');
  if (schema.type === 'array') return `${typeOf(schema.items)}[]`;
  if (schema.type === 'object' && schema.properties) return '{' + Object.keys(schema.properties).join(', ') + '}';
  return schema.type ? String(schema.type) : 'any';
}

function renderTool(t: any): string {
  const schema = t.inputSchema ?? t.parameters ?? {};
  const props: Record<string, any> = schema.properties ?? {};
  const required = new Set<string>(schema.required ?? []);
  const args = Object.entries(props).map(([k, v]) => `${k}${required.has(k) ? '' : '?'}: ${typeOf(v)}`).join(', ');
  const desc = String(t.description ?? '').replace(/\s+/g, ' ').trim();
  const max = /^COMPOSIO_/.test(String(t.name)) ? 1400 : 700;
  const short = desc.length > max ? `${desc.slice(0, max)}…` : desc;
  return `- ${t.name}(${args})${short ? ` — ${short}` : ''}`;
}

/** Write the pilot's Corbot context into the run's temp dir; returns the file path, or null. */
export async function pilotContextFile(botId: string, dir: string): Promise<string | null> {
  const bot = getBotRow(botId);
  if (!bot) return null;
  let base = '';
  try { base = await instructionsFor(bot.user_id, botId); } catch { base = ''; }
  base = base.replace(HERMES_TOOLS_LINE, 'The app gives you extra tools; the section "Calling the team app\'s tools" above says how to call them from here.');
  let tools: any[] = [];
  try {
    // use_pilot is how the agent hands a task over to the pilot: offering it to the pilot itself
    // only makes it call itself in a loop.
    tools = ((await listTools(botId)) as any[]).filter((tool) => tool?.name !== 'use_pilot');
  } catch { tools = []; }
  let files: { path: string; size: number }[] = [];
  try { files = listFiles([{ id: bot.id, name: bot.name }]).map((f) => ({ path: f.path, size: f.size })); } catch { files = []; }
  const kb = (n: number) => (n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
  const lines = [
    ...(base ? [base, ''] : []),
    '# Working with the team app from the screen',
    "You drive the computer through the screen as usual. You also have the team app's own tools and the user's connected apps (listed below), and you can see the user's skills, routines and setup above.",
    '',
    '## Language',
    "- The user's request (Task) is written in their own language: write what they will read — say lines, done summaries, answers — in that same language, not in English by default. Command lines (click, type, press...) stay in English.",
    '',
    "## Calling the team app's tools",
    'To call a tool, write one command line exactly like this (one line of JSON, no markdown):',
    'tool NAME {"argument": "value"}',
    '- Write {} when the tool takes no argument. Examples: tool list_library_files {} or tool save_file {"filename": "notes.md", "content": "..."}',
    '- Tool calls never touch the screen and need no coordinates; you can mix them with screen lines in the same reply.',
    '- The result comes back in the Feedback of your next turn. Do not call the same tool again unless it failed.',
    '- Some actions wait for the user to approve them (the tool call simply takes longer). If they decline, do not retry; find another way or say what you could not do.',
    '- Prefer a connected app over doing the same thing in the browser.',
    '',
    '## Tools',
    ...(tools.length ? tools.map(renderTool) : ['(no tool available right now)']),
    '',
    '## Files in your Library',
    ...(files.length
      ? files.slice(0, 100).map((f) => `- ${f.path} (${kb(f.size)})`)
      : ['(no file yet: use tool save_file {"filename": ..., "content": ...} to put a deliverable here)']),
    '',
    '## When the task is done',
    '- As soon as the screenshot shows what the user asked for is done (the window closed, the message sent, the page open, the file saved...), stop at once: write done "short summary" and nothing else. Do not look for more work, and never repeat an action that already worked.',
    '- If an action changed nothing, look at the screenshot: if what the user asked is already done, write done; otherwise do something different. Never write the same action three times.',
    '- Never write more than 6 command lines in one reply: the lines past the limit are ignored.',
    '',
    '## Playing a game or keeping something going',
    '- To play a game, act on the game itself: click its start button or the play field first, then use the controls the game shows or its page describes. If you do not know the controls, read its page in your Library with read_library_file, or look at the help written on screen.',
    '- Holding a key down moves continuously in a game: hold right, wait 900, release right walks right; hold right, press space (or up), wait 400, release right jumps while walking. Tapping the same key over and over barely moves anything: never write press right more than twice in a row in one reply - use hold KEY ... release KEY instead. Combine the keys the game needs (walk + jump, down to crouch, the action key).',
    '- Each reply comes with a fresh screenshot: see what changed (position, coins, score, lives, what the game says), then choose the next keys. One reply is one screenshot, not twenty seconds; to play for a while keep replying with moves, and when the time the user asked is up (about one reply every 2-3 seconds) write done "short summary".',
    '- hold mouse ... release mouse is only for dragging: move or click to the point where the button goes down first. Never hold the mouse button as a way to wait.',
    '',
  ];
  const file = path.join(dir, 'corbot-context.txt');
  try { fs.writeFileSync(file, lines.join('\n'), 'utf8'); return file; } catch { return null; }
}
