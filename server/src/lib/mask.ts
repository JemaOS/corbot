import { env } from '../env.js';

/**
 * What must never reach a log file. Two kinds of things are hidden: the values of the secrets this
 * install was given, and anything that looks like a key or a token whatever its name.
 */

const SECRET_VARS = ['appPassword', 'composioKey', 'xaiKey', 'hermesKey', 'sessionSecret'];

const PATTERNS: [RegExp, string][] = [
  [/\b(sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, '$1-***'],
  [/\b(xai|hf|ghp|gho|ghs|github_pat|glpat|xox[baprs])-[A-Za-z0-9_-]{10,}/g, '$1-***'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi, 'Bearer ***'],
  [/(["']?(?:api[_-]?key|token|secret|password|authorization)["']?\s*[:=]\s*["']?)[^"'\s,}]{8,}/gi, '$1***'],
  [/(\/hooks\/(?:signed\/)?)[A-Za-z0-9_-]{12,}/g, '$1***'],
  [/([?&](?:token|key|secret|sig|signature)=)[^&\s]{8,}/gi, '$1***'],
];

function secrets(): string[] {
  const out: string[] = [];
  for (const name of SECRET_VARS) {
    const v = (env as Record<string, unknown>)[name];
    if (typeof v === 'string' && v.length >= 8) out.push(v);
  }
  return out;
}

/** Replaces every secret in a piece of text with ***. */
export function mask(text: string): string {
  let out = text;
  for (const s of secrets()) out = out.split(s).join('***');
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

/** Makes every console line go through the mask, from now on. Call once, at start. */
export function maskConsole(): void {
  const real = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  const wrap = (fn: (...a: unknown[]) => void) => (...args: unknown[]) => fn(...args.map((a) => (typeof a === 'string' ? mask(a) : a instanceof Error ? mask(`${a.message}\n${a.stack ?? ''}`) : a)));
  console.log = wrap(real.log);
  console.info = wrap(real.info);
  console.warn = wrap(real.warn);
  console.error = wrap(real.error);
  console.debug = wrap(real.debug);
}
