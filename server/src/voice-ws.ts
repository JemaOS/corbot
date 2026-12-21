import type { IncomingMessage, Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { userFromCookieHeader } from './lib/auth.js';
import { userFromClientViewToken } from './client-view.js';
import { voiceCallBridge } from './voice.js';

/**
 * Relay for an OpenAI-compatible voice server: browser <-> our server <-> the voice server.
 * The browser never sees the server's API key: it connects to our own WebSocket with its session
 * cookie, and we open the upstream connection with the Authorization header.
 */
export function attachVoiceRelay(server: Server) {
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => (protocols.has('corbot-voice') ? 'corbot-voice' : false) });

  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const m = url.pathname.match(/^\/api\/voice\/ws\/([^/]+)$/);
    if (!m) return;
    const clientTok = url.searchParams.get('client')?.trim();
    const user = (clientTok ? userFromClientViewToken(clientTok) : null) ?? userFromCookieHeader(req.headers.cookie);
    const bridge = user ? voiceCallBridge(m[1], user.id) : null;
    if (!bridge) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (client) => relay(client, bridge));
  });
}

function relay(client: WebSocket, bridge: { url: string; headers: Record<string, string>; setSocket: (ws: WebSocket | null) => void }) {
  let upstream: WebSocket;
  try {
    upstream = new WebSocket(bridge.url, { headers: bridge.headers, handshakeTimeout: 15_000 });
  } catch {
    try { client.send(JSON.stringify({ type: 'error', error: { message: 'The voice server address is not usable.' } })); } catch { /* gone */ }
    try { client.close(1011, 'voice server'); } catch { /* gone */ }
    return;
  }
  bridge.setSocket(upstream);
  // Text frames both ways: the realtime protocol is JSON, and a Buffer would arrive as a Blob in the browser.
  client.on('message', (data) => { if (upstream.readyState === WebSocket.OPEN) upstream.send(String(data)); });
  upstream.on('message', (data) => { if (client.readyState === WebSocket.OPEN) client.send(String(data)); });
  upstream.on('error', (e) => {
    console.warn('[voice-ws] voice server error', String((e as Error)?.message ?? e).slice(0, 160));
    try { client.send(JSON.stringify({ type: 'error', error: { message: 'The voice server is unreachable.' } })); } catch { /* gone */ }
    try { client.close(1011, 'voice server unreachable'); } catch { /* gone */ }
  });
  upstream.on('close', (code, reason) => {
    bridge.setSocket(null);
    try { client.close(code === 1000 ? 1000 : 1011, String(reason || '').slice(0, 100)); } catch { /* gone */ }
  });
  client.on('close', () => {
    bridge.setSocket(null);
    try { upstream.close(); } catch { /* gone */ }
  });
}
