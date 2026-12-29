import type { ServerEvent } from '@shared/types';
import { useStore } from '../store';
import { api } from './api';
import { clientViewToken } from './clientView';

/**
 * One EventSource for the whole app. EventSource retries on its own, but a server restart
 * can leave it CLOSED, so we also reconnect manually with backoff and resync on reconnect.
 */
export function startEvents(): () => void {
  let es: EventSource | null = null;
  let stopped = false;
  let retry = 1000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let everConnected = false;

  const resync = () => {
    const st = useStore.getState();
    st.loadBots().catch(() => {});
    st.loadComputer().catch(() => {});
    if (st.selectedBotId) { st.loadRows(st.selectedBotId).catch(() => {}); st.loadRoutines(st.selectedBotId).catch(() => {}); st.loadUsage(st.selectedBotId).catch(() => {}); }
  };

  const open = () => {
    if (stopped) return;
    const ct = clientViewToken();
    es = new EventSource(ct ? `/api/events?client=${encodeURIComponent(ct)}` : '/api/events', { withCredentials: true });
    es.onopen = () => {
      retry = 1000;
      useStore.getState().set({ sseConnected: true });
      if (everConnected) resync();
      everConnected = true;
    };
    es.onmessage = (m) => {
      try { useStore.getState().handleEvent(JSON.parse(m.data) as ServerEvent); } catch (e) { console.warn('bad event', e); }
    };
    es.onerror = () => {
      useStore.getState().set({ sseConnected: false });
      // The stream is refused when the session ended from another device (sign out everywhere) or the
      // gate expired: ask the server who we still are instead of staying on a dead screen.
      api.me().then((me) => {
        const st = useStore.getState();
        if (!me.user && st.user) st.set({ user: null });
        if (me.gate === false && st.gate) st.set({ gate: false });
      }).catch(() => {});
      if (es?.readyState === EventSource.CLOSED) {
        es = null;
        timer = setTimeout(open, retry);
        retry = Math.min(retry * 2, 15_000);
      }
    };
  };
  open();
  return () => { stopped = true; clearTimeout(timer); es?.close(); };
}
