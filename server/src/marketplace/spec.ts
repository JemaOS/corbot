import type { AgentTemplate } from '../types.js';

/**
 * A ready-made agent, written short. `build` turns it into the full template the app installs, so
 * hundreds of them stay readable and all share the same shape.
 */

export type Category =
  | 'productivity' | 'documents' | 'design' | 'research' | 'data-analytics' | 'automation' | 'coding'
  | 'management' | 'infrastructure' | 'engineering' | 'finance' | 'legal' | 'hr' | 'sales' | 'marketing'
  | 'support' | 'operations' | 'health' | 'education' | 'construction' | 'crafts' | 'hospitality' | 'public'
  | 'science' | 'media'
  | 'other';

export interface Spec {
  id: string;
  name: string;
  cat: Category;
  shape: AgentTemplate['avatarShape'];
  color: AgentTemplate['avatarColor'];
  /** One or two sentences shown on the card. */
  desc: string;
  /** Who the Bot is, as a phrase that follows "Tu es ". */
  role: string;
  rules: string[];
  /** What it can do: a name, a line for the card, and the steps in order. */
  skills?: { n: string; d: string; s: string[] }[];
  /** A cron routine it starts with, when the job is a recurring one. */
  routine?: { n: string; cron: string; p: string };
  featured?: boolean;
}

export function build(specs: Spec[]): AgentTemplate[] {
  return specs.map((s) => ({
    id: s.id,
    name: s.name,
    label: s.name,
    description: s.desc,
    instructions: `Tu es ${s.role}.\n\n${s.desc}\n\nRègles :\n${s.rules.map((r) => `- ${r}`).join('\n')}`,
    avatarShape: s.shape,
    avatarColor: s.color,
    mode: 'personal' as const,
    category: s.cat,
    author: 'Corbot',
    verified: true,
    featured: !!s.featured,
    skills: (s.skills ?? []).map((k) => ({ name: k.n, description: k.d, body: k.s.map((x, i) => `${i + 1}. ${x}`).join('\n') })),
    routines: s.routine ? [{ name: s.routine.n, prompt: s.routine.p, schedule: s.routine.cron, timezone: 'Europe/Paris' }] : [],
  }));
}
