import fs from 'node:fs';
import path from 'node:path';
import { env } from './env.js';

/**
 * What models cost, to turn tokens into an estimate in US dollars. When Hermes has cached the
 * provider's own model catalogue (same prices it uses for its session estimates), those exact
 * rates win, cached input included. Otherwise list prices per million tokens are used, with the
 * usual discount for cached input (and Anthropic's extra charge for cache writes).
 */

interface Price { match: RegExp; input: number; output: number; cacheRead?: number; cacheWrite?: number }
export interface ModelPrice { input: number; output: number; cacheRead: number; cacheWrite: number; known: boolean }

const p = (match: RegExp, input: number, output: number, cacheRead = input * 0.25, cacheWrite = input): Price =>
  ({ match, input, output, cacheRead, cacheWrite });

const PRICES: Price[] = [
  // xAI
  p(/grok-4.*(fast|mini)/i, 0.20, 0.50),
  p(/grok-4/i, 3.00, 15.00),
  p(/grok-3.*mini/i, 0.30, 0.50),
  p(/grok/i, 3.00, 15.00),
  // OpenAI
  p(/gpt-5.*(mini|nano)/i, 0.25, 2.00, 0.025),
  p(/gpt-5/i, 1.25, 10.00, 0.125),
  p(/gpt-4\.1.*mini/i, 0.40, 1.60, 0.10),
  p(/gpt-4\.1/i, 2.00, 8.00, 0.50),
  p(/gpt-4o.*mini/i, 0.15, 0.60, 0.075),
  p(/gpt-4o/i, 2.50, 10.00, 1.25),
  p(/o[34].*mini/i, 1.10, 4.40, 0.275),
  p(/^o[34]/i, 15.00, 60.00, 3.75),
  // Anthropic: cache reads cost 10% of input, writing the cache 25% more than input
  p(/claude.*(haiku)/i, 1.00, 5.00, 0.10, 1.25),
  p(/claude.*(sonnet)/i, 3.00, 15.00, 0.30, 3.75),
  p(/claude.*(opus)/i, 15.00, 75.00, 1.50, 18.75),
  p(/claude/i, 3.00, 15.00, 0.30, 3.75),
  // Google
  p(/gemini.*(flash-lite)/i, 0.10, 0.40),
  p(/gemini.*(flash)/i, 0.30, 2.50),
  p(/gemini.*(pro)/i, 1.25, 10.00),
  p(/gemini/i, 1.25, 10.00),
  // Others
  p(/deepseek.*(reasoner|r1)/i, 0.55, 2.19, 0.14),
  p(/deepseek/i, 0.27, 1.10, 0.07),
  p(/mistral.*(small|mini)/i, 0.10, 0.30),
  p(/mistral/i, 2.00, 6.00),
  p(/llama|qwen|kimi|glm/i, 0.30, 0.80),
];

/** When nothing matches, a middle-of-the-road price: the estimate is then clearly approximate. */
const FALLBACK: Required<Price> = { match: /.*/, input: 1.00, output: 3.00, cacheRead: 0.25, cacheWrite: 1.00 };

// ---------- the provider catalogue cached by Hermes (prompt, completion, cache_read, cache_write) ----------

let catalogue: { file: string; at: number; prices: Map<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> } | null = null;

function providerCatalogue(): Map<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> {
  const file = path.join(env.hermesHome, 'cache', 'endpoint_model_metadata.json');
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch { return catalogue?.prices ?? new Map(); }
  if (catalogue && catalogue.file === file && catalogue.at === mtime) return catalogue.prices;
  const prices = new Map<string, { input: number; output: number; cacheRead: number; cacheWrite: number }>();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const endpoint of Object.values(raw ?? {}) as any[]) {
      for (const [id, info] of Object.entries(endpoint?.models ?? {}) as [string, any][]) {
        const pr = info?.pricing;
        if (!pr || pr.prompt === undefined || pr.completion === undefined) continue;
        const input = Number(pr.prompt) * 1_000_000;
        const output = Number(pr.completion) * 1_000_000;
        if (!Number.isFinite(input) || !Number.isFinite(output)) continue;
        const read = pr.cache_read !== undefined ? Number(pr.cache_read) * 1_000_000 : input * 0.25;
        const write = pr.cache_write !== undefined ? Number(pr.cache_write) * 1_000_000 : input;
        if (Number.isFinite(read) && Number.isFinite(write)) prices.set(id, { input, output, cacheRead: read, cacheWrite: write });
      }
    }
  } catch { /* unreadable catalogue: keep the list prices */ }
  catalogue = { file, at: mtime, prices };
  return prices;
}

export function priceOf(model: string | null | undefined): ModelPrice {
  const m = String(model ?? '');
  const exact = providerCatalogue().get(m);
  if (exact) return { ...exact, known: true };
  const price = PRICES.find((x) => x.match.test(m));
  if (price) return { input: price.input, output: price.output, cacheRead: price.cacheRead ?? price.input * 0.25, cacheWrite: price.cacheWrite ?? price.input, known: true };
  return { input: FALLBACK.input, output: FALLBACK.output, cacheRead: FALLBACK.cacheRead, cacheWrite: FALLBACK.cacheWrite, known: false };
}

/**
 * The cost of one turn, in US dollars. `input` is uncached input only; cache reads and cache
 * writes are billed at their own rates (a cache hit is usually 4 to 50 times cheaper than input).
 */
export function turnCost(model: string | null | undefined, input: number, output: number, cacheRead = 0, cacheWrite = 0): number {
  const p = priceOf(model);
  return (Math.max(0, input) * p.input + Math.max(0, cacheRead) * p.cacheRead + Math.max(0, cacheWrite) * p.cacheWrite + Math.max(0, output) * p.output) / 1_000_000;
}
