/**
 * What models cost, to turn tokens into an estimate in US dollars. List prices per million tokens,
 * input and output, as published by the providers. They change: this is an estimate for the usage
 * page, never an invoice.
 */

interface Price { match: RegExp; input: number; output: number }

const PRICES: Price[] = [
  // xAI
  { match: /grok-4.*(fast|mini)/i, input: 0.20, output: 0.50 },
  { match: /grok-4/i, input: 3.00, output: 15.00 },
  { match: /grok-3.*mini/i, input: 0.30, output: 0.50 },
  { match: /grok/i, input: 3.00, output: 15.00 },
  // OpenAI
  { match: /gpt-5.*(mini|nano)/i, input: 0.25, output: 2.00 },
  { match: /gpt-5/i, input: 1.25, output: 10.00 },
  { match: /gpt-4\.1.*mini/i, input: 0.40, output: 1.60 },
  { match: /gpt-4\.1/i, input: 2.00, output: 8.00 },
  { match: /gpt-4o.*mini/i, input: 0.15, output: 0.60 },
  { match: /gpt-4o/i, input: 2.50, output: 10.00 },
  { match: /o[34].*mini/i, input: 1.10, output: 4.40 },
  { match: /^o[34]/i, input: 15.00, output: 60.00 },
  // Anthropic
  { match: /claude.*(haiku)/i, input: 1.00, output: 5.00 },
  { match: /claude.*(sonnet)/i, input: 3.00, output: 15.00 },
  { match: /claude.*(opus)/i, input: 15.00, output: 75.00 },
  { match: /claude/i, input: 3.00, output: 15.00 },
  // Google
  { match: /gemini.*(flash-lite)/i, input: 0.10, output: 0.40 },
  { match: /gemini.*(flash)/i, input: 0.30, output: 2.50 },
  { match: /gemini.*(pro)/i, input: 1.25, output: 10.00 },
  { match: /gemini/i, input: 1.25, output: 10.00 },
  // Others
  { match: /deepseek.*(reasoner|r1)/i, input: 0.55, output: 2.19 },
  { match: /deepseek/i, input: 0.27, output: 1.10 },
  { match: /mistral.*(small|mini)/i, input: 0.10, output: 0.30 },
  { match: /mistral/i, input: 2.00, output: 6.00 },
  { match: /llama|qwen|kimi|glm/i, input: 0.30, output: 0.80 },
];

/** When nothing matches, a middle-of-the-road price: the estimate is then clearly approximate. */
const FALLBACK: Price = { match: /.*/, input: 1.00, output: 3.00 };

export function priceOf(model: string | null | undefined): { input: number; output: number; known: boolean } {
  const m = String(model ?? '');
  const p = PRICES.find((x) => x.match.test(m));
  return p ? { input: p.input, output: p.output, known: true } : { input: FALLBACK.input, output: FALLBACK.output, known: false };
}

/** The cost of one turn, in US dollars. */
export function turnCost(model: string | null | undefined, input: number, output: number): number {
  const p = priceOf(model);
  return (input / 1_000_000) * p.input + (output / 1_000_000) * p.output;
}
