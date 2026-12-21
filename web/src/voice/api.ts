import { useSyncExternalStore } from 'react';
import type { VoiceOption } from '@shared/types';
import { t } from '../i18n';

export interface VoiceSession {
  callId: string;
  clientSecret: string;
  expiresAt: number;
  model: string;
  websocketUrl: string;
  sampleRate: number;
  instructions: string;
  voice: string;
  speed: number;
  language: string;
  pauseMs: number;
  pushToTalkKey: string;
  protocols?: string[];
  tools: unknown[];
  session: Record<string, unknown>;
}

export interface VoiceOptions { voices: VoiceOption[]; languages: { code: string; name: string }[]; speeds: number[] }

/** A local voice model (speech recognition or answer voice) that can be downloaded on this computer. */
export interface LocalVoiceModel {
  kind: 'stt' | 'tts'; id: string; name: string; note: string;
  sizeBytes: number; installed: boolean; installedBytes: number;
  downloading: boolean; progress: number | null; error: string | null;
}
export interface VoiceAccountSettings {
  stt: 'xai' | 'local'; tts: 'xai' | 'local'; localVoice: string;
  dictationLanguage: string;
  useWhisper: boolean;
  readAloud: boolean;
  replyVoice: string; replySpeed: number;
  pauseMs: number; pushToTalkKey: string;
  liveProvider: 'xai' | 'server'; liveVoice: string;
  liveServerUrl: string; liveServerModel: string; liveServerKeySet: boolean;
  xaiKeySet: boolean;
}

export interface VoiceEngines {
  xaiAvailable: boolean; localAvailable: boolean;
  settings: VoiceAccountSettings;
  models: { stt: LocalVoiceModel; tts: LocalVoiceModel; whisper: LocalVoiceModel };
  localVoices: string[]; xaiVoiceModel: string; xaiSttModel: string;
  replySpeeds: number[]; pauseChoices: number[];
}

let enginesState: VoiceEngines | null = null;
const engineListeners = new Set<() => void>();
export function setVoiceEngines(e: VoiceEngines) { enginesState = e; engineListeners.forEach((l) => l()); }
export function voiceEnginesSnapshot(): VoiceEngines | null { return enginesState; }
export function useVoiceEngines(): VoiceEngines | null {
  return useSyncExternalStore((cb) => { engineListeners.add(cb); return () => engineListeners.delete(cb); }, () => enginesState, () => null);
}
export async function loadVoiceEngines(force = false): Promise<VoiceEngines | null> {
  if (!force && enginesState) return enginesState;
  try {
    const res = await fetch('/api/voice/engines', { credentials: 'include' });
    if (!res.ok) return enginesState;
    const e = await res.json() as VoiceEngines;
    setVoiceEngines(e);
    return e;
  } catch { return enginesState; }
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`/api/voice${path}`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = ((await res.json()) as { error?: string }).error ?? msg; } catch { /* not json */ }
    throw new Error(msg || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

let optionsPromise: Promise<VoiceOptions> | null = null;

export const voiceApi = {
  options: () => (optionsPromise ??= fetch('/api/voice/options', { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json() as Promise<VoiceOptions>;
  }).catch((e) => { optionsPromise = null; throw e; })),
  session: (botId: string) => post<VoiceSession>('/session', { botId }),
  tool: (botId: string, callId: string, name: string, args: unknown) => post<{ output: string; taskSeq?: number }>('/tool', { botId, callId, name, args }),
  end: (botId: string, callId: string, transcript: { role: 'user' | 'assistant'; text: string }[], error?: string) => post<{ ok: true }>('/end', { botId, callId, transcript, error }),
  /** Best-effort end on tab close. */
  endBeacon: (botId: string, callId: string, transcript: { role: 'user' | 'assistant'; text: string }[]) => {
    try { navigator.sendBeacon('/api/voice/end', new Blob([JSON.stringify({ botId, callId, transcript })], { type: 'application/json' })); } catch { /* ignore */ }
  },
  async preview(p: { botId: string; voice?: string; speed?: number; language?: string; text?: string }): Promise<Int16Array> {
    const res = await fetch('/api/voice/preview', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...p, codec: 'pcm' }) });
    if (!res.ok) throw new Error(t('Preview unavailable'));
    const buf = await res.arrayBuffer();
    return new Int16Array(buf, 0, buf.byteLength >> 1);
  },
  engines: (): Promise<VoiceEngines> => fetch('/api/voice/engines', { credentials: 'include' }).then(async (r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const e = await r.json() as VoiceEngines;
    setVoiceEngines(e);
    return e;
  }),
  setEngines: (patch: Partial<VoiceEngines['settings']> & { liveServerKey?: string }) => fetch('/api/voice/engines', { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }).then(async (r) => {
    if (!r.ok) { let msg = `HTTP ${r.status}`; try { msg = ((await r.json()) as { error?: string }).error ?? msg; } catch { /* not json */ } throw new Error(msg); }
    const e = await r.json() as VoiceEngines;
    setVoiceEngines(e);
    return e;
  }),
  downloadModel: (kind: 'stt' | 'tts' | 'whisper') => fetch(`/api/voice/models/${kind}/download`, { method: 'POST', credentials: 'include' }).then(async (r) => {
    if (!r.ok) { let msg = `HTTP ${r.status}`; try { msg = ((await r.json()) as { error?: string }).error ?? msg; } catch { /* not json */ } throw new Error(msg); }
    const e = await r.json() as VoiceEngines;
    setVoiceEngines(e);
    return e;
  }),
  async transcribe(blob: Blob, language?: string): Promise<string> {
    const fd = new FormData();
    if (language) fd.append('language', language);
    const ext = blob.type.includes('ogg') ? 'ogg' : blob.type.includes('mp4') ? 'm4a' : 'webm';
    fd.append('file', blob, `dictation.${ext}`);
    const res = await fetch('/api/voice/stt', { method: 'POST', credentials: 'include', body: fd });
    if (!res.ok) {
      let msg = t('Transcription failed');
      try { msg = ((await res.json()) as { error?: string }).error ?? msg; } catch { /* not json */ }
      throw new Error(msg);
    }
    return ((await res.json()) as { text: string }).text;
  },
};
