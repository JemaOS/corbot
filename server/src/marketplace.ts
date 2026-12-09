import { Cron } from 'croner';
import type { AgentTemplate, AgentTemplateSummary } from './types.js';
import { build } from './marketplace/spec.js';
import { AGENTS_A } from './marketplace/agents-a.js';
import { AGENTS_B } from './marketplace/agents-b.js';

/**
 * Ready-made agents: a catalog that ships with the app. Adding one is one click: the catalog is read,
 * the Bot is created with its look and instructions, and its skills and routines come with it.
 *
 * The catalog lives in the code on purpose: the pack that installs the app ships the compiled server
 * and nothing else, so a file next to the sources would never reach the machine.
 */

/** How long a field may be. The same limits the app applies when a person edits a Bot, a skill or a routine. */
export const TEMPLATE_LIMITS = {
  name: 60,
  label: 60,
  description: 2000,
  instructions: 20_000,
  skills: 10,
  skillName: 80,
  skillDescription: 300,
  skillBody: 20_000,
  routines: 10,
  routineName: 80,
  routinePrompt: 20_000,
} as const;

/** Sections of the list, in the order they are shown. */
export const TEMPLATE_CATEGORIES = ['productivity', 'documents', 'design', 'research', 'data-analytics', 'automation', 'coding', 'other'] as const;

const CATALOG: AgentTemplate[] = build([...AGENTS_A, ...AGENTS_B]);

/** Why a template cannot be installed, or null when it is fine. */
export function validateTemplate(t: AgentTemplate): string | null {
  if (!/^[a-z0-9-]+$/.test(t.id)) return `bad id: ${t.id}`;
  if (!t.name.trim() || t.name.length > TEMPLATE_LIMITS.name) return `${t.id}: bad name`;
  if (t.label.length > TEMPLATE_LIMITS.label) return `${t.id}: label too long`;
  if (!t.description.trim() || t.description.length > TEMPLATE_LIMITS.description) return `${t.id}: bad description`;
  if (t.instructions.length > TEMPLATE_LIMITS.instructions) return `${t.id}: instructions too long`;
  if (!(TEMPLATE_CATEGORIES as readonly string[]).includes(t.category)) return `${t.id}: unknown category ${t.category}`;
  if (t.skills.length > TEMPLATE_LIMITS.skills) return `${t.id}: too many skills`;
  for (const s of t.skills) {
    if (!s.name.trim() || s.name.length > TEMPLATE_LIMITS.skillName) return `${t.id}: bad skill name`;
    if (!s.body.trim() || s.body.length > TEMPLATE_LIMITS.skillBody) return `${t.id}: bad skill body`;
    if (s.description.length > TEMPLATE_LIMITS.skillDescription) return `${t.id}: skill description too long`;
  }
  if (t.routines.length > TEMPLATE_LIMITS.routines) return `${t.id}: too many routines`;
  for (const r of t.routines) {
    if (!r.name.trim() || r.name.length > TEMPLATE_LIMITS.routineName) return `${t.id}: bad routine name`;
    if (!r.prompt.trim() || r.prompt.length > TEMPLATE_LIMITS.routinePrompt) return `${t.id}: bad routine prompt`;
    // An event routine waits for something in a connected app: there is no schedule to copy, so it cannot be a template.
    if (r.schedule.startsWith('event:')) return `${t.id}: event routines cannot be templated`;
    try {
      new Cron(r.schedule, { paused: true, timezone: r.timezone || 'UTC' });
    } catch {
      return `${t.id}: bad schedule ${r.schedule}`;
    }
  }
  return null;
}

/** A broken template must never reach the list, and must never stop the app from starting: drop it and say so. */
const USABLE = CATALOG.filter((t) => {
  const problem = validateTemplate(t);
  if (problem) console.warn(`[marketplace] template skipped: ${problem}`);
  return !problem;
});

const toSummary = (t: AgentTemplate): AgentTemplateSummary => ({
  id: t.id,
  name: t.name,
  label: t.label,
  description: t.description,
  avatarShape: t.avatarShape,
  avatarColor: t.avatarColor,
  mode: t.mode,
  category: t.category,
  author: t.author,
  verified: t.verified,
  featured: t.featured,
  skillCount: t.skills.length,
  routineCount: t.routines.length,
});

export const listTemplates = (): AgentTemplateSummary[] => USABLE.map(toSummary);

export const getTemplate = (id: string): AgentTemplate | null => USABLE.find((t) => t.id === id) ?? null;

/** The categories that have at least one template, in the order the list shows them. */
export const templateCategories = (): string[] => TEMPLATE_CATEGORIES.filter((c) => USABLE.some((t) => t.category === c));
