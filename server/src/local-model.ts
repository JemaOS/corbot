import { db } from './db.js';
import { configProvider, engineInfo } from './engine.js';

/**
 * A model that runs on the machine keeps what it computed for a conversation in memory, and nobody
 * sees it go when the conversation does. When a Bot starts a new conversation, the local server it
 * talks to is asked to let go of that.
 *
 * What is asked depends on what the server knows how to do, and the gentlest way comes first: a
 * server that can drop a cache or release an idle slot is never unloaded. Only when nothing else
 * worked is the model unloaded, which frees everything it held and costs a reload on the next message.
 * Nothing here can fail a turn: every call is short, and a server that does not answer is left alone.
 */

const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i;

export interface ReleaseResult { server: string | null; released: string[]; failed: string[] }

export async function releaseLocalModel(botId: string): Promise<ReleaseResult> {
  const released: string[] = [];
  const failed: string[] = [];
  let server: string | null = null;
  let providerId = '';
  try {
    const row = db.prepare('SELECT provider, model FROM bots WHERE id=?').get(botId) as { provider?: string; model?: string } | undefined;
    const info = await engineInfo(botId);
    providerId = row?.provider || configProvider(botId) || info.provider || '';
    const provider = info.providers.find((p) => p.id === providerId);
    const base = provider?.url?.replace(/\/+$/, '') ?? '';
    if (!base || !LOCAL.test(base)) return { server: null, released, failed };
    server = base;
    const model = row?.model ?? info.model ?? '';
    // The address of a provider ends with /v1; what is asked of the server itself is asked at its root.
    const root = base.replace(/\/v1$/, '');

    const call = async (path: string, init: RequestInit = {}) => {
      try {
        const r = await fetch(`${root}${path}`, { ...init, signal: AbortSignal.timeout(3000) });
        if (r.ok) released.push(path); else failed.push(`${path} → ${r.status}`);
      } catch (e: any) { failed.push(`${path} → ${e?.message ?? e}`); }
    };

    // vLLM and the servers built like it: forget the prefix cache.
    await call('/reset_prefix_cache', { method: 'POST' });

    // llama.cpp and its family: let go of the slots that are not working right now.
    try {
      const slots = (await (await fetch(`${root}/slots`, { signal: AbortSignal.timeout(3000) })).json()) as any[];
      for (const s of Array.isArray(slots) ? slots : []) {
        const id = s?.id ?? s?.id_slot;
        if (id === undefined || s?.is_processing) continue;
        await call(`/slots/${encodeURIComponent(String(id))}?action=release`, { method: 'POST' });
      }
    } catch { /* this server has no slots to release */ }

    // Nothing was let go of: the server has no way to drop a cache, so the model itself is unloaded.
    if (!released.length && model) {
      await call(`/api/v0/models/${encodeURIComponent(model)}/unload`, { method: 'POST' }); // LM Studio
      await call('/api/generate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, prompt: '', keep_alive: 0, stream: false }) }); // Ollama
    }
  } catch (e: any) {
    failed.push(String(e?.message ?? e));
  }
  if (server) console.info(`[local-model] ${botId} on ${server}: released ${released.length ? released.join(', ') : 'nothing'}${failed.length ? ` · refused: ${failed.join(', ')}` : ''}`);
  else console.info(`[local-model] ${botId}: no model server on this machine to ask (provider: ${providerId || 'none'})`);
  return { server, released, failed };
}
