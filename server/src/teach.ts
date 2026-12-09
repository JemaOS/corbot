/**
 * Teaching a task: the person shows a task on a Bot's screen, step by step, and the Bot turns what they
 * did into a skill it can reuse. Only the shapes of the actions are kept, never what was typed.
 */

const sessions = new Map<string, { steps: string[] }>();
const MAX_STEPS = 200;

export function teachStart(botId: string) {
  sessions.set(botId, { steps: [] });
  return { steps: 0 };
}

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

/** What the Bot is told when the person is done. Null when nothing is being taught. */
export function teachStop(botId: string): { steps: number; prompt: string } | null {
  const s = sessions.get(botId);
  if (!s) return null;
  sessions.delete(botId);
  if (!s.steps.length) return { steps: 0, prompt: '' };
  const list = s.steps.map((x, i) => `${i + 1}. ${x}`).join('\n');
  return {
    steps: s.steps.length,
    prompt:
      'The user just showed you a task on your screen, step by step. Here is what they did, in order:\n' +
      `${list}\n\n` +
      'Turn this into a skill you can reuse: give it a short name, a one-line description, and the steps in your own words, ' +
      'named by what is on the screen rather than by positions. Then tell the user in one sentence what the skill is called. ' +
      'Do not repeat the steps in your reply.',
  };
}
