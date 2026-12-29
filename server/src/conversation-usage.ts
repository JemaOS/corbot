import { db } from './db.js';
import { providerLabel } from './engine.js';
import type { ConversationUsage, ConversationUsageGroup, ConversationUsageModel } from './types.js';

const hitRate = (input: number, cacheRead: number, cacheWrite: number): number => {
  const prompt = input + cacheRead + cacheWrite;
  return prompt > 0 ? (cacheRead / prompt) * 100 : 0;
};

const tokensPerSecond = (output: number, durationMs: number): number => (durationMs > 0 ? output / (durationMs / 1000) : 0);

const sum = (rows: ConversationUsageModel[], key: 'steps' | 'turns' | 'input' | 'output' | 'reasoning' | 'cacheRead' | 'cacheWrite' | 'total' | 'durationMs') =>
  rows.reduce((n, r) => n + r[key], 0);

/** Token usage of one conversation (one generation of a Bot), grouped by provider/gateway then model. */
export function conversationUsage(botId: string, conversation: number): ConversationUsage {
  const rows = db.prepare(`
    SELECT provider, model,
      COUNT(*) AS turns,
      COALESCE(SUM(CASE WHEN COALESCE(steps, 0) > 0 THEN steps ELSE 1 END), 0) AS steps,
      COALESCE(SUM(input_tokens), 0) AS input,
      COALESCE(SUM(output_tokens), 0) AS output,
      COALESCE(SUM(reasoning_tokens), 0) AS reasoning,
      COALESCE(SUM(cache_read_tokens), 0) AS cacheRead,
      COALESCE(SUM(cache_write_tokens), 0) AS cacheWrite,
      COALESCE(SUM(duration_ms), 0) AS durationMs,
      COALESCE(SUM(CASE WHEN COALESCE(stream_ms, 0) > 0 THEN stream_ms ELSE 0 END), 0) AS streamMs,
      COALESCE(SUM(CASE WHEN COALESCE(stream_ms, 0) > 0 THEN output_tokens ELSE 0 END), 0) AS streamOutput,
      COALESCE(SUM(CASE WHEN COALESCE(generation_ms, 0) > 0 THEN generation_ms ELSE 0 END), 0) AS genMs,
      COALESCE(SUM(CASE WHEN COALESCE(generation_ms, 0) > 0 THEN output_tokens ELSE 0 END), 0) AS genOutput
    FROM turn_usage
    WHERE bot_id=? AND conversation=?
    GROUP BY provider, model
    ORDER BY COALESCE(SUM(total_tokens), 0) DESC, model ASC
  `).all(botId, conversation) as any[];

  const models: ConversationUsageModel[] = rows.map((r) => {
    const input = Number(r.input) || 0;
    const output = Number(r.output) || 0;
    const cacheRead = Number(r.cacheRead) || 0;
    const cacheWrite = Number(r.cacheWrite) || 0;
    const wallMs = Number(r.durationMs) || 0;
    const streamMs = Number(r.streamMs) || 0;
    const streamOutput = Number(r.streamOutput) || 0;
    const genMs = Number(r.genMs) || 0;
    const genOutput = Number(r.genOutput) || 0;
    const durationMs = genMs > 0 ? genMs : wallMs;
    // Prefer the newer streaming-only measure when a conversation has one; older turns stay usable.
    const speedMs = streamMs > 0 ? streamMs : genMs > 0 ? genMs : wallMs;
    const speedOutput = streamMs > 0 ? streamOutput : genMs > 0 ? genOutput : output;
    const provider = r.provider ? String(r.provider) : null;
    return {
      provider,
      gateway: providerLabel(provider) || provider || '',
      model: r.model ? String(r.model) : '',
      steps: Number(r.steps) || 0,
      turns: Number(r.turns) || 0,
      input, output,
      reasoning: Number(r.reasoning) || 0,
      cacheRead, cacheWrite,
      total: input + output + cacheRead + cacheWrite,
      hitRate: hitRate(input, cacheRead, cacheWrite),
      durationMs,
      tokensPerSecond: tokensPerSecond(speedOutput, speedMs),
    };
  });

  const timedByProvider = new Map<string, { streamOut: number; streamMs: number; genOut: number; genMs: number }>();
  for (const r of rows) {
    const key = r.provider ? String(r.provider) : '';
    const cur = timedByProvider.get(key) ?? { streamOut: 0, streamMs: 0, genOut: 0, genMs: 0 };
    cur.streamOut += Number(r.streamOutput) || 0;
    cur.streamMs += Number(r.streamMs) || 0;
    cur.genOut += Number(r.genOutput) || 0;
    cur.genMs += Number(r.genMs) || 0;
    timedByProvider.set(key, cur);
  }
  const totalTimed = rows.reduce((acc, r) => ({
    streamOut: acc.streamOut + (Number(r.streamOutput) || 0), streamMs: acc.streamMs + (Number(r.streamMs) || 0),
    genOut: acc.genOut + (Number(r.genOutput) || 0), genMs: acc.genMs + (Number(r.genMs) || 0),
  }), { streamOut: 0, streamMs: 0, genOut: 0, genMs: 0 });
  const speedOf = (t: { streamOut: number; streamMs: number; genOut: number; genMs: number }, fallbackOut: number, fallbackMs: number) =>
    t.streamMs > 0 ? tokensPerSecond(t.streamOut, t.streamMs)
      : t.genMs > 0 ? tokensPerSecond(t.genOut, t.genMs)
        : tokensPerSecond(fallbackOut, fallbackMs);

  const byProvider = new Map<string, ConversationUsageModel[]>();
  for (const m of models) {
    const key = m.provider ?? '';
    const list = byProvider.get(key) ?? [];
    list.push(m);
    byProvider.set(key, list);
  }
  const groups: ConversationUsageGroup[] = [...byProvider.entries()].map(([provider, list]) => {
    const input = sum(list, 'input');
    const output = sum(list, 'output');
    const cacheRead = sum(list, 'cacheRead');
    const cacheWrite = sum(list, 'cacheWrite');
    const durationMs = sum(list, 'durationMs');
    const timed = timedByProvider.get(provider);
    return {
      provider: provider || null,
      gateway: list[0]?.gateway ?? providerLabel(provider),
      steps: sum(list, 'steps'),
      turns: sum(list, 'turns'),
      input, output,
      reasoning: sum(list, 'reasoning'),
      cacheRead, cacheWrite,
      total: input + output + cacheRead + cacheWrite,
      hitRate: hitRate(input, cacheRead, cacheWrite),
      durationMs,
      tokensPerSecond: timed ? speedOf(timed, output, durationMs) : 0,
      models: list,
    };
  }).sort((a, b) => b.total - a.total);

  const input = sum(models, 'input');
  const output = sum(models, 'output');
  const cacheRead = sum(models, 'cacheRead');
  const cacheWrite = sum(models, 'cacheWrite');
  const durationMs = sum(models, 'durationMs');
  return {
    botId,
    conversation,
    steps: sum(models, 'steps'),
    turns: sum(models, 'turns'),
    input, output,
    reasoning: sum(models, 'reasoning'),
    cacheRead, cacheWrite,
    total: input + output + cacheRead + cacheWrite,
    hitRate: hitRate(input, cacheRead, cacheWrite),
    durationMs,
    tokensPerSecond: speedOf(totalTimed, output, durationMs),
    groups,
  };
}
