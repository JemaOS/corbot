/**
 * Teaching a task: the person shows a task on a Bot's screen, step by step, and the Bot turns what they
 * did into a skill it can reuse. Only the shapes of the actions are kept, never what was typed, but
 * where it happened is kept: the window the person worked in, and a picture of the whole screen at the end.
 */

const sessions = new Map<string, { steps: string[]; windows: string[] }>();
const MAX_STEPS = 200;
const MAX_WINDOWS = 12;

export function teachStart(botId: string) {
  sessions.set(botId, { steps: [], windows: [] });
  return { steps: 0 };
}

/** Is a task being taught to this Bot right now? */
export const teachActive = (botId: string) => sessions.has(botId);

/** One line per action, in words the Bot can read. Positions are fractions of the screen. */
export function teachRecord(botId: string, body: any) {
  const s = sessions.get(botId);
  if (!s || s.steps.length >= MAX_STEPS) return;
  const pct = (v: unknown) => `${Math.round(Math.min(1, Math.max(0, Number(v) || 0)) * 100)}%`;
  switch (body?.type) {
    case 'tap': s.steps.push(`Click at (${pct(body.x)}, ${pct(body.y)})`); break;
    case 'scroll': s.steps.push('Scroll'); break;
    case 'text': s.steps.push('A field was filled in'); break;
    case 'key': s.steps.push(`Press ${String(body.key)}`); break;
  }
}

/** The window the person was working in, kept once per title: it is what the steps are about. */
export function teachWindow(botId: string, title: string) {
  const s = sessions.get(botId);
  const name = String(title ?? '').trim().slice(0, 120);
  if (!s || !name || s.windows.includes(name) || s.windows.length >= MAX_WINDOWS) return;
  s.windows.push(name);
}

/** What the Bot is told when the person is done. Null when nothing is being taught. */
export function teachStop(botId: string, picture?: string): { steps: number; prompt: string } | null {
  const s = sessions.get(botId);
  if (!s) return null;
  sessions.delete(botId);
  if (!s.steps.length) return { steps: 0, prompt: '' };
  const list = s.steps.map((x, i) => `${i + 1}. ${x}`).join('\n');
  const where = s.windows.length ? `\nThe task was shown in these windows, in the order they were used: ${s.windows.map((w) => `"${w}"`).join(', ')}.\n` : '';
  const pic = picture ? `\nA picture of the whole screen at the end of the task is saved at ${picture}. Open it to see what was on screen: the task was shown on the desktop, which is not necessarily your browser.\n` : '';
  return {
    steps: s.steps.length,
    prompt:
      'The user just showed you a task on your screen, step by step. Here is what they did, in order:\n' +
      `${list}\n${where}${pic}\n` +
      'Turn this into a skill you can reuse: give it a short name, a one-line description, and the steps in your own words, ' +
      'named by what is on the screen rather than by positions. Look at the screen and at the picture before you write, ' +
      'and name the windows the task was shown in. Save it with your save_skill tool, then tell the user in one sentence ' +
      'what the skill is called. Do not repeat the steps in your reply.',
  };
}
