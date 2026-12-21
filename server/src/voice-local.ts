import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db } from './db.js';
import './db-config.js';
import { env } from './env.js';

/**
 * Local voice models: speech recognition with Parakeet TDT 0.6B v3 (sherpa-onnx, 25 European
 * languages) and spoken answers with Supertonic 3 (31 languages). They run on this computer, in a
 * small Python environment of their own under /opt/corbot/voice, and are downloaded on demand.
 * xAI stays available as the cloud engine; account settings choose which one is used.
 */

export type VoiceModelKind = 'stt' | 'tts';

export const VOICE_ROOT = process.env.CORBOT_VOICE_DIR ?? '/opt/corbot/voice';
const VENV_PY = path.join(VOICE_ROOT, 'venv', 'bin', 'python');
const HELPER = path.join(VOICE_ROOT, 'helper.py');
const MODELS_DIR = path.join(VOICE_ROOT, 'models');
const PARAKEET_DIR = path.join(MODELS_DIR, 'parakeet-tdt-0.6b-v3');
const SUPERTONIC_DIR = path.join(MODELS_DIR, 'supertonic-3');

export const LOCAL_VOICES = ['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5'];

export interface LocalModel {
  kind: VoiceModelKind;
  id: string;
  name: string;
  /** What the model is good at, one line. */
  note: string;
  repo: string;
  revision: string;
  patterns: string[];
  /** Download size in bytes. */
  sizeBytes: number;
  installed: boolean;
  /** Size on disk once installed. */
  installedBytes: number;
  downloading: boolean;
  /** 0..1 while downloading, null otherwise. */
  progress: number | null;
  error: string | null;
}

const MODELS: Record<VoiceModelKind, Omit<LocalModel, 'installed' | 'installedBytes' | 'downloading' | 'progress' | 'error'> & { dir: string; ready: string[] }> = {
  stt: {
    kind: 'stt', id: 'parakeet-tdt-0.6b-v3', name: 'Parakeet TDT 0.6B v3',
    note: '25 European languages, French included',
    repo: 'csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8', revision: '47ae16ffe8296c615b38407145d645adf5f9e8c0',
    patterns: ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'],
    sizeBytes: 671_607_391,
    dir: PARAKEET_DIR, ready: ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'],
  },
  tts: {
    kind: 'tts', id: 'supertonic-3', name: 'Supertonic 3',
    note: '31 languages, 10 voices', repo: 'supertone-oss-archive/supertonic-3', revision: 'aafc6e32416a594460b32413efc49d7fe4ce6d46',
    patterns: ['onnx/*', 'voice_styles/*', 'config.json'],
    sizeBytes: 401_276_918,
    dir: SUPERTONIC_DIR, ready: ['onnx/vector_estimator.onnx', 'onnx/vocoder.onnx', 'onnx/text_encoder.onnx', 'onnx/duration_predictor.onnx', 'onnx/tts.json'],
  },
};

// ---------- the small Python side ----------

const HELPER_SOURCE = String.raw`#!/usr/bin/env python3
import argparse, json, os, sys

def cmd_download(a):
    from huggingface_hub import snapshot_download
    snapshot_download(repo_id=a.repo, revision=a.revision, local_dir=a.dest, allow_patterns=[p for p in a.patterns.split(',') if p])
    print(json.dumps({"ok": True}))

def decode_audio(path, rate):
    import av
    import numpy as np
    container = av.open(path)
    stream = container.streams.audio[0]
    resampler = av.AudioResampler(format="s16", layout="mono", rate=rate)
    chunks = []
    for frame in container.decode(stream):
        for out in resampler.resample(frame) or []:
            chunks.append(out.to_ndarray().reshape(-1))
    for out in resampler.resample(None) or []:
        chunks.append(out.to_ndarray().reshape(-1))
    container.close()
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return (np.concatenate(chunks).astype(np.float32) / 32768.0)

def cmd_stt(a):
    import sherpa_onnx
    pcm = decode_audio(a.input, 16000)
    if pcm.size == 0:
        print(json.dumps({"text": ""}))
        return
    rec = sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=os.path.join(a.model, "encoder.int8.onnx"),
        decoder=os.path.join(a.model, "decoder.int8.onnx"),
        joiner=os.path.join(a.model, "joiner.int8.onnx"),
        tokens=os.path.join(a.model, "tokens.txt"),
        num_threads=a.threads, sample_rate=16000, feature_dim=80,
        decoding_method="greedy_search", model_type="nemo_transducer",
    )
    stream = rec.create_stream()
    stream.accept_waveform(16000, pcm)
    rec.decode_stream(stream)
    text = getattr(getattr(stream, "result", None), "text", "") or ""
    print(json.dumps({"text": text.strip()}))

def cmd_tts(a):
    import numpy as np
    from supertonic import TTS
    tts = TTS(model_dir=a.model, auto_download=False, intra_op_num_threads=a.threads)
    try:
        style = tts.get_voice_style(voice_name=a.voice)
    except TypeError:
        style = tts.get_voice_style(a.voice)
    wav, _ = tts.synthesize(a.text, voice_style=style, speed=max(0.7, min(2.0, a.speed)), lang=a.lang or "na", total_steps=a.steps)
    x = np.asarray(wav, dtype=np.float32)
    if x.ndim > 1:
        x = x.reshape(-1) if x.shape[0] == 1 else x.mean(axis=0)
    sr = int(getattr(tts, "sample_rate", 44100) or 44100)
    if sr != a.rate and x.size > 1:
        n = max(1, int(round(x.size * a.rate / sr)))
        x = np.interp(np.linspace(0, x.size - 1, n), np.arange(x.size), x).astype(np.float32)
    x = np.clip(x, -1.0, 1.0)
    pcm = (x * 32767.0).astype(np.int16).tobytes()
    with open(a.out, "wb") as f:
        f.write(pcm)
    print(json.dumps({"bytes": len(pcm), "rate": a.rate, "source_rate": sr}))

def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    d = sub.add_parser("download"); d.add_argument("--repo", required=True); d.add_argument("--revision", required=True); d.add_argument("--dest", required=True); d.add_argument("--patterns", default="")
    s = sub.add_parser("stt"); s.add_argument("--model", required=True); s.add_argument("--input", required=True); s.add_argument("--threads", type=int, default=4)
    t = sub.add_parser("tts"); t.add_argument("--model", required=True); t.add_argument("--text", required=True); t.add_argument("--voice", default="F1"); t.add_argument("--speed", type=float, default=1.0); t.add_argument("--lang", default="na"); t.add_argument("--rate", type=int, default=24000); t.add_argument("--steps", type=int, default=8); t.add_argument("--threads", type=int, default=4); t.add_argument("--out", required=True)
    a = ap.parse_args()
    {"download": cmd_download, "stt": cmd_stt, "tts": cmd_tts}[a.cmd](a)

if __name__ == "__main__":
    main()
`;

function ensureHelper(write: boolean): boolean {
  try {
    const cur = fs.existsSync(HELPER) ? fs.readFileSync(HELPER, 'utf8') : '';
    if (cur !== HELPER_SOURCE) {
      if (!write) return false;
      fs.mkdirSync(VOICE_ROOT, { recursive: true });
      fs.writeFileSync(HELPER, HELPER_SOURCE, { mode: 0o644 });
    }
    return true;
  } catch {
    return false;
  }
}

/** True when the Python environment for the local models is installed on this computer. */
export function localVoiceAvailable(): boolean {
  try {
    if (!fs.existsSync(VENV_PY)) return false;
    if (!ensureHelper(true)) return false;
    return true;
  } catch {
    return false;
  }
}

function dirBytes(dir: string): number {
  let total = 0;
  try {
    const stack: string[] = [dir];
    while (stack.length) {
      const d = stack.pop()!;
      let entries: fs.Dirent[] = [];
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) stack.push(p);
        else { try { total += fs.statSync(p).size; } catch { /* gone */ } }
      }
    }
  } catch { /* nothing there */ }
  return total;
}

interface Job { startedAt: number; child: ReturnType<typeof spawn>; error: string | null; done: boolean }
const jobs = new Map<VoiceModelKind, Job>();

function modelInstalled(kind: VoiceModelKind): boolean {
  const m = MODELS[kind];
  if (!fs.existsSync(m.dir)) return false;
  return m.ready.every((f) => {
    try { return fs.statSync(path.join(m.dir, f)).size > 1024; } catch { return false; }
  });
}

/** The state of the two local models (installed or not, downloading progress, last error). */
export function localModels(): { stt: LocalModel; tts: LocalModel } {
  const one = (kind: VoiceModelKind): LocalModel => {
    const m = MODELS[kind];
    const job = jobs.get(kind);
    const installed = modelInstalled(kind);
    if (job?.done && installed) jobs.delete(kind);
    const active = !!job && !job.done && !job.error;
    const progress = active ? Math.max(0.01, Math.min(0.99, dirBytes(m.dir) / m.sizeBytes)) : installed ? 1 : null;
    return {
      kind, id: m.id, name: m.name, note: m.note, repo: m.repo, revision: m.revision, patterns: m.patterns, sizeBytes: m.sizeBytes,
      installed, installedBytes: installed ? dirBytes(m.dir) : 0,
      downloading: active, progress, error: job?.error ?? null,
    };
  };
  return { stt: one('stt'), tts: one('tts') };
}

/** Start downloading a local model once (no-op when it is there or already downloading). */
export function startModelDownload(kind: VoiceModelKind): LocalModel {
  if (!localVoiceAvailable()) throw new Error('The local voice engine is not installed on this computer.');
  if (!modelInstalled(kind)) {
    const m = MODELS[kind];
    if (!jobs.has(kind)) {
      fs.mkdirSync(m.dir, { recursive: true });
      const child = spawn(VENV_PY, [HELPER, 'download', '--repo', m.repo, '--revision', m.revision, '--dest', m.dir, '--patterns', m.patterns.join(',')], {
        env: { ...process.env, HF_HOME: path.join(VOICE_ROOT, 'hf') },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const job: Job = { startedAt: Date.now(), child, error: null, done: false };
      let log = '';
      child.stdout?.on('data', (d) => { log += String(d); });
      child.stderr?.on('data', (d) => { log = (log + String(d)).slice(-4000); });
      child.once('error', (e) => { job.done = true; job.error = String(e?.message ?? e).slice(0, 300); });
      child.once('exit', (code) => {
        job.done = true;
        if (code === 0 && modelInstalled(kind)) { job.error = null; return; }
        const tail = log.trim().split('\n').filter(Boolean).slice(-2).join(' · ');
        job.error = tail ? tail.slice(0, 300) : `The download stopped (code ${code}).`;
      });
      jobs.set(kind, job);
    }
  }
  return localModels()[kind];
}

function runHelper(args: string[], timeoutMs: number, envEnv: Record<string, string> = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(VENV_PY, [HELPER, ...args], { env: { ...process.env, HF_HOME: path.join(VOICE_ROOT, 'hf'), ...envEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout?.on('data', (d) => { out += String(d); });
    child.stderr?.on('data', (d) => { err = (err + String(d)).slice(-4000); });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } reject(new Error('the local voice model took too long')); }, timeoutMs);
    child.once('error', (e) => { clearTimeout(timer); reject(new Error(String(e?.message ?? e).slice(0, 200))); });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout: out, stderr: err });
      else {
        const tail = err.trim().split('\n').filter(Boolean).slice(-2).join(' · ');
        reject(new Error(tail ? tail.slice(0, 300) : `the local voice model failed (code ${code})`));
      }
    });
  });
}

function lastJson(text: string): any {
  const lines = text.trim().split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch { /* not json */ }
  }
  return null;
}

/** Transcribe a recording (webm/ogg/mp4) with the local Parakeet model. */
export async function localTranscribe(input: Buffer, filename: string): Promise<string> {
  if (!localVoiceAvailable()) throw new Error('The local voice engine is not installed on this computer.');
  if (!modelInstalled('stt')) throw new Error('The speech recognition model is not downloaded yet.');
  const ext = path.extname(filename || '') || '.webm';
  const file = path.join(os.tmpdir(), `corbot-stt-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`);
  fs.writeFileSync(file, input);
  try {
    const { stdout } = await runHelper(['stt', '--model', PARAKEET_DIR, '--input', file, '--threads', '4'], 120_000);
    const j = lastJson(stdout);
    return String(j?.text ?? '').trim();
  } finally {
    try { fs.rmSync(file, { force: true }); } catch { /* temp file */ }
  }
}

/** Say a text with the local Supertonic model; returns PCM16 mono at 24 kHz. */
export async function localSpeak(p: { text: string; voice: string; speed: number; language: string }): Promise<Buffer> {
  if (!localVoiceAvailable()) throw new Error('The local voice engine is not installed on this computer.');
  if (!modelInstalled('tts')) throw new Error('The answer voice model is not downloaded yet.');
  const out = path.join(os.tmpdir(), `corbot-tts-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.pcm`);
  try {
    await runHelper(['tts', '--model', SUPERTONIC_DIR, '--text', p.text, '--voice', p.voice, '--speed', String(p.speed), '--lang', p.language, '--rate', '24000', '--out', out, '--threads', '4'], 120_000);
    return fs.readFileSync(out);
  } finally {
    try { fs.rmSync(out, { force: true }); } catch { /* temp file */ }
  }
}

/** Supertonic language code for a Bot/voice language code ('auto' and unknown go to its fallback). */
export function supertonicLang(code: string | undefined): string {
  const c = String(code ?? '').toLowerCase();
  const map: Record<string, string> = {
    auto: 'na', 'ar-eg': 'ar', 'ar-sa': 'ar', 'ar-ae': 'ar', bn: 'na', zh: 'na', en: 'en', fr: 'fr', de: 'de', hi: 'hi',
    id: 'id', it: 'it', ja: 'ja', ko: 'ko', 'pt-br': 'pt', 'pt-pt': 'pt', ru: 'ru', 'es-mx': 'es', 'es-es': 'es', tr: 'tr', vi: 'vi',
  };
  return map[c] ?? (/^[a-z]{2}$/.test(c) && LOCAL_LANGS.has(c) ? c : 'na');
}
const LOCAL_LANGS = new Set(['ar', 'bg', 'cs', 'da', 'de', 'el', 'en', 'es', 'et', 'fi', 'fr', 'hi', 'hr', 'hu', 'id', 'it', 'ja', 'ko', 'lt', 'lv', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'vi']);

// ---------- the account's voice engines ----------

export interface AccountVoice { stt: 'xai' | 'local'; tts: 'xai' | 'local'; localVoice: string }

export function accountVoice(userId: string): AccountVoice {
  const r = db.prepare('SELECT stt, tts, local_voice FROM account_voice WHERE user_id=?').get(userId) as any;
  return {
    stt: r?.stt === 'local' ? 'local' : 'xai',
    tts: r?.tts === 'local' ? 'local' : 'xai',
    localVoice: LOCAL_VOICES.includes(r?.local_voice) ? r.local_voice : 'F1',
  };
}

export function setAccountVoice(userId: string, patch: Partial<AccountVoice>): AccountVoice {
  const cur = accountVoice(userId);
  const next: AccountVoice = {
    stt: patch.stt === 'local' || patch.stt === 'xai' ? patch.stt : cur.stt,
    tts: patch.tts === 'local' || patch.tts === 'xai' ? patch.tts : cur.tts,
    localVoice: patch.localVoice && LOCAL_VOICES.includes(patch.localVoice) ? patch.localVoice : cur.localVoice,
  };
  db.prepare('INSERT INTO account_voice(user_id, stt, tts, local_voice, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET stt=excluded.stt, tts=excluded.tts, local_voice=excluded.local_voice, updated_at=excluded.updated_at')
    .run(userId, next.stt, next.tts, next.localVoice, Date.now());
  return next;
}

// The helper has the environment it needs; nothing here should depend on xAI.
export const voiceModuleReady = env.dbPath.length > 0;
