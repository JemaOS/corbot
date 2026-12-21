// Composer dictation: hold the mic to talk (or tap to start, tap again to stop). Records with MediaRecorder,
// transcribes through the server's STT proxy, and hands the text back to the composer.
import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { voiceApi } from './api';
import { micErrorMessage, openMic } from './audio';
import { stopReadAloud } from './call';

export type DictationState = 'idle' | 'recording' | 'transcribing';

const HOLD_MS = 350;
const MAX_MS = 120_000;
/** Silence after speech that ends a dictation by itself. */
const SILENCE_MS = 1000;
/** First moments are used to learn the room's noise floor, not to detect speech. */
const CALIBRATE_MS = 300;
/** No speech at all after this long: the recording is dropped quietly. */
const NO_SPEECH_MS = 15_000;
const VAD_TICK_MS = 80;

function pickMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  for (const m of ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/mp4']) if (MediaRecorder.isTypeSupported?.(m)) return m;
  return undefined;
}

export function useDictation(onText: (text: string) => void, onError: (msg: string) => void, language?: string) {
  const [state, setState] = useState<DictationState>('idle');
  const rec = useRef<{ mr: MediaRecorder; stream: MediaStream; chunks: Blob[]; downAt: number; cancelled: boolean; timer: ReturnType<typeof setTimeout> } | null>(null);
  const vad = useRef<{ ctx: AudioContext; timer: ReturnType<typeof setInterval> } | null>(null);
  const starting = useRef(false);
  const toggleMode = useRef(false);
  const cb = useRef({ onText, onError, language });
  cb.current = { onText, onError, language };

  const stopVad = useCallback(() => {
    const v = vad.current;
    if (!v) return;
    clearInterval(v.timer);
    try { void v.ctx.close(); } catch { /* already closed */ }
    vad.current = null;
  }, []);

  const finish = useCallback((cancel = false) => {
    const r = rec.current;
    if (!r) return;
    r.cancelled = cancel;
    clearTimeout(r.timer);
    stopVad();
    if (r.mr.state !== 'inactive') r.mr.stop();
    else r.stream.getTracks().forEach((t) => t.stop());
  }, [stopVad]);

  const begin = useCallback(async () => {
    if (rec.current || starting.current) return;
    // Dictating again stops a reply being read aloud.
    stopReadAloud();
    if (typeof MediaRecorder === 'undefined') { cb.current.onError(t('Dictation isn’t supported in this browser.')); return; }
    starting.current = true;
    const downAt = Date.now();
    try {
      const stream = await openMic();
      const mime = pickMime();
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const r = { mr, stream, chunks: [] as Blob[], downAt, cancelled: false, timer: setTimeout(() => finish(), MAX_MS) };
      rec.current = r;
      mr.ondataavailable = (e) => { if (e.data.size) r.chunks.push(e.data); };
      mr.onstop = async () => {
        stopVad();
        stream.getTracks().forEach((t) => t.stop());
        rec.current = null;
        toggleMode.current = false;
        if (r.cancelled || !r.chunks.length || Date.now() - r.downAt < 250) { setState('idle'); return; }
        setState('transcribing');
        try {
          const text = await voiceApi.transcribe(new Blob(r.chunks, { type: mr.mimeType || mime || 'audio/webm' }), cb.current.language);
          if (text) cb.current.onText(text);
        } catch (e) {
          cb.current.onError((e as Error).message || t('Transcription failed'));
        } finally {
          setState('idle');
        }
      };
      // End-of-speech detection: once the person has spoken, a short silence stops the recording
      // and sends it for transcription, like a real voice recogniser. The noise floor is learned
      // during the first quiet ticks, so a noisy room does not count as speech.
      try {
        const AC: typeof AudioContext | undefined = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AC) {
          const actx = new AC();
          void actx.resume().catch(() => {});
          const src = actx.createMediaStreamSource(stream);
          const an = actx.createAnalyser();
          an.fftSize = 1024;
          an.smoothingTimeConstant = 0.35;
          const sink = actx.createGain();
          sink.gain.value = 0;
          src.connect(an);
          an.connect(sink);
          sink.connect(actx.destination);
          const buf = new Float32Array(an.fftSize);
          let noiseSum = 0;
          let noiseCount = 0;
          let noise = 0.006;
          let speaking = false;
          let lastLoud = 0;
          const started = performance.now();
          const timer = setInterval(() => {
            if (rec.current !== r) return;
            an.getFloatTimeDomainData(buf);
            let sum = 0;
            for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
            const rms = Math.sqrt(sum / buf.length);
            const now = performance.now();
            const elapsed = now - started;
            if (elapsed < CALIBRATE_MS) {
              noiseSum += rms;
              noiseCount++;
              return;
            }
            if (noiseCount) { noise = Math.max(0.003, Math.min(0.05, noiseSum / noiseCount)); noiseCount = 0; }
            if (!speaking) {
              if (rms > Math.max(0.015, noise * 2.6)) { speaking = true; lastLoud = now; }
              else {
                noise = noise * 0.98 + rms * 0.02;
                if (elapsed > NO_SPEECH_MS) finish(true);
              }
            } else if (rms > Math.max(0.008, noise * 1.6)) {
              lastLoud = now;
            } else if (now - lastLoud >= SILENCE_MS) {
              finish();
            }
          }, VAD_TICK_MS);
          vad.current = { ctx: actx, timer };
        }
      } catch { stopVad(); }
      mr.start(250);
      setState('recording');
    } catch (e) {
      cb.current.onError(micErrorMessage(e));
      setState('idle');
    } finally {
      starting.current = false;
    }
  }, [finish, stopVad]);

  // Pointer handlers: press-and-hold records until release; a quick tap toggles recording on, tap again stops.
  const onPointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* ignore */ }
    if (rec.current && toggleMode.current) { finish(); return; }
    void begin();
  }, [begin, finish]);

  const onPointerUp = useCallback(() => {
    const r = rec.current;
    if (!r) {
      // Still waiting on the permission prompt: treat as a tap.
      if (starting.current) toggleMode.current = true;
      return;
    }
    if (toggleMode.current) return;
    if (Date.now() - r.downAt < HOLD_MS) toggleMode.current = true; // tap: keep recording
    else finish();
  }, [finish]);

  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    if (rec.current) finish();
    else { toggleMode.current = true; void begin(); }
  }, [begin, finish]);

  // Esc cancels; unmount stops.
  useEffect(() => {
    if (state !== 'recording') return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') finish(true); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [state, finish]);
  useEffect(() => () => finish(true), [finish]);

  return { state, onPointerDown, onPointerUp, onKeyDown, cancel: () => finish(true) };
}
