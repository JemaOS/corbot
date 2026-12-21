import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { db, now } from './db.js';

/**
 * Memory and learning settings of an account, applied to the Hermes config of every Bot of the
 * person. Hermes reads its config again on each turn, so a change takes effect on the next turn.
 */
export interface MemorySettings {
  /** Most entries a Bot keeps across its memory file and the user profile. */
  maxMemories: number;
  /** Turns between background memory reviews; 0 turns them off. */
  reviewTurns: number;
  /** Whether Bots save what they learn as skills by themselves, only when asked, or not at all. */
  skillLearning: 'auto' | 'manual' | 'off';
  /** Learn the sites and buttons used when the person drives a Bot's browser. */
  learnNavigation: boolean;
}

export const MEMORY_DEFAULTS: MemorySettings = { maxMemories: 256, reviewTurns: 20, skillLearning: 'auto', learnNavigation: false };
export const MEMORY_COUNTS = [64, 128, 256, 512];
export const REVIEW_TURNS = [5, 10, 20, 50];

/** The count choices offered to the person; an older free value snaps to the closest choice. */
const clampMemories = (n: unknown, fallback: number) => {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  if (MEMORY_COUNTS.includes(Math.round(v))) return Math.round(v);
  return MEMORY_COUNTS.reduce((best, c) => (Math.abs(c - v) < Math.abs(best - v) ? c : best), MEMORY_COUNTS[0]);
};
const cleanMemories = (n: unknown, fallback: number) => {
  const v = Number(n);
  return MEMORY_COUNTS.includes(Math.round(v)) ? Math.round(v) : fallback;
};
const clampReview = (n: unknown, fallback: number) => {
  const v = Number(n);
  return v === 0 || REVIEW_TURNS.includes(v) ? v : fallback;
};
const cleanSkill = (v: unknown, fallback: MemorySettings['skillLearning']): MemorySettings['skillLearning'] =>
  v === 'auto' || v === 'manual' || v === 'off' ? v : fallback;

export function accountMemory(userId: string): MemorySettings {
  const r = db.prepare('SELECT max_memories, review_turns, skill_learning, learn_navigation FROM account_memory WHERE user_id=?').get(userId) as any;
  if (!r) return { ...MEMORY_DEFAULTS };
  return {
    maxMemories: clampMemories(r.max_memories, MEMORY_DEFAULTS.maxMemories),
    reviewTurns: clampReview(r.review_turns, MEMORY_DEFAULTS.reviewTurns),
    skillLearning: cleanSkill(r.skill_learning, MEMORY_DEFAULTS.skillLearning),
    learnNavigation: !!r.learn_navigation,
  };
}

export function setAccountMemory(userId: string, patch: Partial<Record<keyof MemorySettings, unknown>>): MemorySettings {
  const cur = accountMemory(userId);
  const next: MemorySettings = {
    maxMemories: patch.maxMemories === undefined ? cur.maxMemories : cleanMemories(patch.maxMemories, cur.maxMemories),
    reviewTurns: patch.reviewTurns === undefined ? cur.reviewTurns : clampReview(patch.reviewTurns, cur.reviewTurns),
    skillLearning: patch.skillLearning === undefined ? cur.skillLearning : cleanSkill(patch.skillLearning, cur.skillLearning),
    learnNavigation: patch.learnNavigation === undefined ? cur.learnNavigation : !!patch.learnNavigation,
  };
  db.prepare(`INSERT INTO account_memory(user_id, max_memories, review_turns, skill_learning, learn_navigation, updated_at)
    VALUES (?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET max_memories=excluded.max_memories, review_turns=excluded.review_turns,
    skill_learning=excluded.skill_learning, learn_navigation=excluded.learn_navigation, updated_at=excluded.updated_at`)
    .run(userId, next.maxMemories, next.reviewTurns, next.skillLearning, next.learnNavigation ? 1 : 0, now());
  return next;
}

/**
 * Put the account's memory settings into a Hermes config object (in place):
 * - the count caps how many entries Corbot keeps (trimmed oldest first); the character budgets are
 *   raised with it so Hermes does not start refusing saves before the count is reached;
 * - the review interval drives Hermes' periodic memory review, and background reviews stay on only
 *   while at least one of memory or skill learning needs them;
 * - skill learning adds the periodic skill nudge (automatic), nothing (manual), or stages every
 *   skill write for approval so nothing is learned without the person (off).
 */
export function applyMemoryToConfig(cfg: any, s: MemorySettings): any {
  const mem = { ...(cfg.memory ?? {}) };
  mem.memory_enabled = true;
  mem.user_profile_enabled = true;
  mem.memory_char_limit = Math.max(2200, Math.round(s.maxMemories * 62));
  mem.user_char_limit = Math.max(1375, Math.round(s.maxMemories * 38));
  mem.nudge_interval = s.reviewTurns;
  cfg.memory = mem;

  const sk = { ...(cfg.skills ?? {}) };
  sk.creation_nudge_interval = s.skillLearning === 'auto' ? 15 : 0;
  sk.write_approval = s.skillLearning === 'off';
  cfg.skills = sk;

  const aux = { ...(cfg.auxiliary ?? {}) };
  const review = { ...(aux.background_review ?? {}) };
  review.enabled = s.reviewTurns > 0 || s.skillLearning === 'auto';
  aux.background_review = review;
  cfg.auxiliary = aux;
  return cfg;
}

/** Patch the memory and learning keys of an agent home's config.yaml, leaving everything else as it is. */
export function writeMemoryConfig(home: string, s: MemorySettings): boolean {
  const file = path.join(home, 'config.yaml');
  if (!fs.existsSync(file)) return false;
  let cfg: any;
  try { cfg = YAML.parse(fs.readFileSync(file, 'utf8')) ?? {}; } catch { return false; }
  applyMemoryToConfig(cfg, s);
  try {
    fs.writeFileSync(file, YAML.stringify(cfg), { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    return true;
  } catch { return false; }
}

/** Human-readable cap used by hints; also keeps the limits in one place. */
export function memoryCharLimits(s: MemorySettings): { memory: number; user: number } {
  return { memory: Math.max(2200, Math.round(s.maxMemories * 62)), user: Math.max(1375, Math.round(s.maxMemories * 38)) };
}
