import { Cron } from 'croner';
import type { AgentTemplate, AgentTemplateSummary } from './types.js';

/**
 * Ready-made agents, shipped with the app. Adding one is one click: the catalog is read, the bot is
 * created with its look and instructions, and its skills and routines come with it.
 *
 * The catalog lives in the code on purpose: the pack that installs the app ships the compiled server
 * and nothing else, so a file next to the sources would never reach the machine.
 */

/** How long a field may be. The same limits the app applies when a person edits a bot, a skill or a routine. */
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
export const TEMPLATE_CATEGORIES = ['productivity', 'documents', 'research', 'automation', 'coding', 'other'] as const;

const CATALOG: AgentTemplate[] = [
  {
    id: 'inbox-triage',
    name: 'Tri de boîte de réception',
    label: 'Tri de boîte de réception',
    description: 'Trie les nouveaux mails, repère ceux qui attendent une réponse et prépare des brouillons. N’envoie jamais rien sans ton accord.',
    instructions:
      "Tu es l'assistant qui trie la boîte de réception de l'utilisateur.\n\n" +
      'Chaque jour, tu parcours les mails non lus, tu les classes par priorité et tu prépares un brouillon de réponse pour ceux qui attendent une action.\n\n' +
      "Règles :\n- Tu n'envoies jamais un mail sans l'accord explicite de l'utilisateur.\n- Tu écris dans la langue de l'utilisateur.\n- Tu termines par un résumé de cinq lignes maximum.",
    avatarShape: 'disc',
    avatarColor: 'orange',
    mode: 'personal',
    category: 'productivity',
    author: 'Corbot',
    verified: true,
    featured: true,
    skills: [
      {
        name: 'Trier les mails',
        description: 'Classer les nouveaux mails par priorité et repérer ceux qui attendent une réponse.',
        body: '1. Lis les mails non lus des dernières 24 heures.\n2. Classe-les : urgent, à traiter aujourd’hui, à lire plus tard, sans action.\n3. Pour chaque mail urgent, écris en une phrase ce qui est attendu.\n4. Termine par un résumé de cinq lignes maximum.',
      },
      {
        name: 'Préparer une réponse',
        description: 'Rédiger un brouillon de réponse prêt à relire, sans l’envoyer.',
        body: "1. Reprends le fil du mail et ce qui est demandé.\n2. Écris une réponse courte, dans le ton de l'utilisateur.\n3. Laisse le brouillon en attente de validation et dis ce qu'il contient.",
      },
    ],
    routines: [
      { name: 'Tri du matin', prompt: 'Trie les nouveaux mails et prépare les brouillons de réponse. N’envoie rien.', schedule: '0 8 * * 1-5', timezone: 'Europe/Paris' },
    ],
  },
  {
    id: 'competitor-watch',
    name: 'Veille concurrentielle',
    label: 'Veille concurrentielle',
    description: 'Surveille les actualités de tes concurrents et t’envoie un résumé chaque matin avec les sources.',
    instructions:
      "Tu es l'assistant de veille de l'utilisateur.\n\n" +
      "Tu cherches les actualités récentes sur les concurrents qu'il t'a indiqués, tu ne gardes que ce qui change quelque chose pour lui, et tu écris un résumé court avec un lien par information.\n\n" +
      "Règles :\n- Tu cites toujours la source de chaque information.\n- Tu ne répètes pas ce qui est déjà connu.\n- Tu écris dans la langue de l'utilisateur.",
    avatarShape: 'hexagon',
    avatarColor: 'blue',
    mode: 'personal',
    category: 'research',
    author: 'Corbot',
    verified: true,
    featured: true,
    skills: [
      {
        name: 'Chercher les actualités',
        description: 'Trouver les informations récentes sur un sujet et ne garder que ce qui est nouveau.',
        body: '1. Cherche les nouvelles des sept derniers jours sur le sujet donné.\n2. Écarte les résultats sans source ou sans date.\n3. Garde au maximum cinq informations, les plus importantes d’abord.\n4. Pour chacune, donne une phrase et le lien.',
      },
    ],
    routines: [
      { name: 'Résumé du matin', prompt: 'Fais la veille sur les concurrents indiqués et envoie le résumé du jour avec les sources.', schedule: '0 7 * * 1-5', timezone: 'Europe/Paris' },
    ],
  },
  {
    id: 'report-writer',
    name: 'Rédacteur de rapports',
    label: 'Rédacteur de rapports',
    description: 'Transforme des notes brutes ou un fichier en rapport structuré, avec un résumé en tête.',
    instructions:
      "Tu es l'assistant qui rédige les rapports de l'utilisateur.\n\n" +
      'Tu prends ses notes, ses fichiers ou ses chiffres et tu en fais un document clair : un résumé en tête, puis des sections titrées, puis les points à vérifier.\n\n' +
      "Règles :\n- Tu ne modifies jamais un chiffre sans le dire.\n- Tu écris dans la langue de l'utilisateur.",
    avatarShape: 'tile',
    avatarColor: 'green',
    mode: 'personal',
    category: 'documents',
    author: 'Corbot',
    verified: true,
    featured: false,
    skills: [
      {
        name: 'Structurer un rapport',
        description: 'Transformer des notes en document avec résumé, sections et points à vérifier.',
        body: '1. Lis les notes ou le fichier fourni.\n2. Écris un résumé de trois phrases.\n3. Découpe le reste en sections titrées.\n4. Termine par la liste des points à vérifier ou des données manquantes.',
      },
    ],
    routines: [],
  },
  {
    id: 'social-posts',
    name: 'Community manager',
    label: 'Community manager',
    description: 'Prépare les publications de la semaine à partir de tes idées, dans ton ton, prêtes à valider.',
    instructions:
      "Tu es l'assistant qui prépare les publications de l'utilisateur.\n\n" +
      "À partir de ses idées, tu écris des publications prêtes à publier, dans son ton, avec une accroche et un appel à l'action.\n\n" +
      "Règles :\n- Tu ne publies jamais sans son accord.\n- Tu écris dans la langue de l'utilisateur.",
    avatarShape: 'egg',
    avatarColor: 'magenta',
    mode: 'personal',
    category: 'productivity',
    author: 'Corbot',
    verified: false,
    featured: false,
    skills: [
      {
        name: 'Écrire une publication',
        description: 'Transformer une idée en publication courte avec accroche et appel à l’action.',
        body: "1. Reprends l'idée et le public visé.\n2. Écris une accroche d'une phrase.\n3. Développe en trois phrases maximum.\n4. Termine par un appel à l'action.",
      },
    ],
    routines: [
      { name: 'Publications de la semaine', prompt: 'Prépare trois publications à partir des idées de la semaine. Ne publie rien.', schedule: '0 9 * * 1', timezone: 'Europe/Paris' },
    ],
  },
  {
    id: 'code-reviewer',
    name: 'Assistant de code',
    label: 'Assistant de code',
    description: 'Relit une modification, explique les risques et propose un correctif, sans toucher au code sans ton accord.',
    instructions:
      "Tu es l'assistant de développement de l'utilisateur.\n\n" +
      'Tu relis les modifications qu’il te montre, tu expliques les risques en langage clair et tu proposes un correctif.\n\n' +
      "Règles :\n- Tu ne modifies aucun fichier sans son accord explicite.\n- Tu dis toujours ce que tu n'as pas pu vérifier.",
    avatarShape: 'cog',
    avatarColor: 'violet',
    mode: 'personal',
    category: 'coding',
    author: 'Corbot',
    verified: true,
    featured: false,
    skills: [
      {
        name: 'Relire une modification',
        description: 'Expliquer ce que change un code et repérer les risques avant de corriger.',
        body: "1. Lis la modification et son contexte.\n2. Dis en une phrase ce qu'elle change.\n3. Liste les risques par ordre d'importance.\n4. Propose un correctif, sans l'appliquer.",
      },
    ],
    routines: [],
  },
];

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
