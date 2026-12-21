/**
 * The event bus the main agent publishes to. One way only: the agent emits, the observer listens.
 *
 * Nothing here ever waits for a listener, and a listener that throws is swallowed: publishing can
 * never slow down, break or change what the agent does. Callers write `void emit(...)`.
 */

export type ObserverEvent =
  | { type: 'USER_REQUEST'; payload: { botId: string; text: string }; timestamp: number }
  | { type: 'MESSAGE'; payload: { botId: string; text: string }; timestamp: number }
  | { type: 'TOOL_CALL'; payload: { botId: string; name: string; label: string; phase: 'start' | 'end'; summary?: string; detail?: string; failed?: boolean }; timestamp: number }
  | { type: 'STEP_CHANGE'; payload: { botId: string; kind: string; caption?: string | null; detail?: string | null; done?: boolean }; timestamp: number };

type Listener = (ev: ObserverEvent) => void;
const listeners = new Set<Listener>();

/** Publish an event. It returns at once and never awaits anything. */
export function emit(ev: ObserverEvent): void {
  for (const l of listeners) {
    try { l(ev); } catch { /* a listener must never reach the agent */ }
  }
}

export function subscribe(l: Listener): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}
