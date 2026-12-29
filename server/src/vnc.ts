import type { IncomingMessage, Server } from 'node:http';
import net from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { db } from './db.js';
import { canUse } from './access.js';
import { userFromCookieHeader } from './lib/auth.js';
import { userFromClientViewToken } from './client-view.js';
import { assertScreenOwned, readyScreen, screenFor } from './computer.js';
import { screens } from './screens.js';
import { viewerClosed, viewerOpened } from './idle.js';
import { env } from './env.js';

/**
 * VNC relay: browser <-> our server <-> the screen's VNC server.
 * Upstream is the display's own VNC port: a plain TCP connection on 127.0.0.1, so the picture
 * takes one hop. That port has no password because it only listens on this machine; this relay is
 * what people reach, and it checks who they are. The server performs the RFB handshake upstream,
 * then offers the browser its own RFB session. In "watch" mode, client input messages (KeyEvent,
 * PointerEvent, ClientCutText) are dropped server-side.
 */

/** The far end of the relay. */
interface Upstream {
  send(b: Buffer): void;
  close(): void;
  /** Hold the screen back while the browser is still digesting what it has. */
  pause(): void;
  resume(): void;
  readonly open: boolean;
}

interface UpstreamEvents { data(b: Buffer): void; closed(why: string): void; failed(e: Error): void }

/** A display's VNC server, over TCP. Resolves once connected. */
function connectSocket(options: { host?: string; port?: number; path?: string }, on: UpstreamEvents): Promise<Upstream> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(options as any);
    sock.setNoDelay(true);     // input events are tiny; waiting to batch them is what makes a remote pointer feel heavy
    let up = false;
    sock.on('data', (d) => on.data(d));
    sock.on('close', () => on.closed('closed'));
    sock.on('error', (e) => { if (up) on.failed(e); else reject(e); });
    sock.once('connect', () => {
      up = true;
      resolve({
        send: (b) => { if (!sock.destroyed) sock.write(b); },
        close: () => sock.destroy(),
        pause: () => { if (!sock.destroyed) sock.pause(); },
        resume: () => { if (!sock.destroyed) sock.resume(); },
        get open() { return !sock.destroyed; },
      });
    });
  });
}

class ByteQueue {
  private buf = Buffer.alloc(0);
  private waiters: { n: number; resolve: (b: Buffer) => void; reject: (e: Error) => void }[] = [];
  private closed: Error | null = null;
  push(b: Buffer) { this.buf = Buffer.concat([this.buf, b]); this.drain(); }
  close(e: Error) { this.closed = e; for (const w of this.waiters) w.reject(e); this.waiters = []; }
  read(n: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(this.closed);
      this.waiters.push({ n, resolve, reject });
      this.drain();
    });
  }
  takeAll(): Buffer { const b = this.buf; this.buf = Buffer.alloc(0); return b; }
  private drain() {
    while (this.waiters.length && this.buf.length >= this.waiters[0].n) {
      const w = this.waiters.shift()!;
      const out = this.buf.subarray(0, w.n);
      this.buf = this.buf.subarray(w.n);
      w.resolve(Buffer.from(out));
    }
  }
}

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };

/** SetPixelFormat: the 32-bit true-colour format noVNC decodes (little-endian, shifts 0/8/16). */
const DEFAULT_PIXEL_FORMAT = Buffer.from([0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0]);

/** SetEncodings: compressed encodings first, raw last, with the server-chosen JPEG quality and compression. */
const DEFAULT_ENCODINGS = (() => {
  // No desktop-size pseudo-encodings here: advertising them makes the screen answer the first
  // request with a layout rectangle and no picture, which a client that asks only once never recovers
  // from. The browser's own SetEncodings, when it sends one, is rewritten to the same quality below.
  const encs = [1, 7, -260, 16, 5, 2, 6, 0, -32 + env.screenQuality, -256 + env.screenCompress];
  const b = Buffer.alloc(4 + 4 * encs.length);
  b.writeUInt8(2, 0); b.writeUInt16BE(encs.length, 2);
  encs.forEach((e, i) => b.writeInt32BE(e, 4 + 4 * i));
  return b;
})();

async function upstreamHandshake(q: ByteQueue, send: (b: Buffer) => void): Promise<Buffer> {
  await q.read(12); // server ProtocolVersion
  send(Buffer.from('RFB 003.008\n'));
  const n = (await q.read(1))[0];
  if (n === 0) {
    const len = (await q.read(4)).readUInt32BE();
    throw new Error(`VNC refused: ${(await q.read(len)).toString()}`);
  }
  const types = [...(await q.read(n))];
  // The display's VNC server is set up without a password (security type 1, "None").
  if (!types.includes(1)) throw new Error(`Unsupported VNC security types: ${types.join(',')}`);
  send(Buffer.from([1]));
  const result = (await q.read(4)).readUInt32BE();
  if (result !== 0) {
    let reason = '';
    try { const len = (await q.read(4)).readUInt32BE(); reason = (await q.read(len)).toString(); } catch { /* none */ }
    throw new Error(`VNC auth failed ${reason}`);
  }
  send(Buffer.from([1])); // ClientInit: shared
  const head = await q.read(24); // w,h,pixfmt(16),nameLen
  const nameLen = head.readUInt32BE(20);
  const name = await q.read(nameLen);
  return Buffer.concat([head, name]);
}

async function browserHandshake(q: ByteQueue, send: (b: Buffer) => void, serverInit: Buffer) {
  send(Buffer.from('RFB 003.008\n'));
  await q.read(12);
  send(Buffer.from([1, 1])); // one security type: None
  await q.read(1);
  send(u32(0)); // SecurityResult OK
  await q.read(1); // ClientInit
  send(serverInit);
}

/**
 * Rewrites a client's SetEncodings: drops H.264, and caps the JPEG quality and compression at the
 * server's choice (CORBOT_QUALITY / CORBOT_COMPRESS). The adaptive loop in the relay then re-issues
 * the encoding list at the quality that fits what the screen is doing (sharp at rest, light in motion).
 * H.264 is dropped because Android Chrome offers it (WebCodecs is there) and then closes the socket
 * within a second of the first frames; Tight and JPEG decode in JavaScript and behave the same everywhere.
 * Quality/compression are pseudo-encodings (-32..-23 and -256..-247); if the client sent none, the
 * server's is appended so there is always a defined level.
 */
function rewriteSetEncodings(b: Buffer): Buffer {
  if (b.length < 4 || b[0] !== 2) return b;
  const n = b.readUInt16BE(2);
  if (b.length < 4 + 4 * n) return b;
  const keep: number[] = [];
  let hasQuality = false, hasCompress = false;
  for (let i = 0; i < n; i++) {
    const e = b.readInt32BE(4 + 4 * i);
    if (e === 50) continue;                       // H.264
    if (e >= -32 && e <= -23) {                   // client JPEG quality: cap, keep lighter
      keep.push(-32 + Math.min(e + 32, env.screenQuality)); hasQuality = true; continue;
    }
    if (e >= -256 && e <= -247) {                 // client compression level: cap, keep lighter
      keep.push(-256 + Math.min(e + 256, env.screenCompress)); hasCompress = true; continue;
    }
    keep.push(e);
  }
  if (!hasQuality) keep.push(-32 + env.screenQuality);
  if (!hasCompress) keep.push(-256 + env.screenCompress);
  const out = Buffer.alloc(4 + 4 * keep.length);
  out.writeUInt8(2, 0);
  out.writeUInt16BE(keep.length, 2);
  keep.forEach((e, i) => out.writeInt32BE(e, 4 + 4 * i));
  return out;
}

/** Rebuilds a SetEncodings with the given JPEG quality and compression, keeping the encoding list. */
function withQuality(b: Buffer, quality: number, compress: number): Buffer {
  const n = b.readUInt16BE(2);
  const keep: number[] = [];
  for (let i = 0; i < n; i++) {
    const e = b.readInt32BE(4 + 4 * i);
    if (e >= -32 && e <= -23) continue;   // old quality pseudo
    if (e >= -256 && e <= -247) continue; // old compression pseudo
    keep.push(e);
  }
  keep.push(-32 + quality, -256 + compress);
  const out = Buffer.alloc(4 + 4 * keep.length);
  out.writeUInt8(2, 0);
  out.writeUInt16BE(keep.length, 2);
  keep.forEach((e, i) => out.writeInt32BE(e, 4 + 4 * i));
  return out;
}

/** Filters a client->server RFB stream, dropping input events. Returns bytes to forward. */
class WatchFilter {
  private pending = Buffer.alloc(0);
  /** The last SetEncodings the client sent (rewritten), so the relay can re-issue it at another quality. */
  lastEncodings: Buffer | null = null;
  feed(chunk: Buffer): Buffer {
    this.pending = Buffer.concat([this.pending, chunk]);
    const out: Buffer[] = [];
    for (;;) {
      const b = this.pending;
      if (!b.length) break;
      const len = msgLength(b);
      if (len === -1) { this.pending = Buffer.alloc(0); break; } // unknown: fail closed
      if (len === 0 || b.length < len) break; // need more bytes
      const msg = b.subarray(0, len);
      const t = b[0];
      if (t === 2) { this.lastEncodings = rewriteSetEncodings(Buffer.from(msg)); out.push(this.lastEncodings); }
      else if (t !== 4 && t !== 5 && t !== 6) out.push(Buffer.from(msg));
      this.pending = b.subarray(len);
    }
    return Buffer.concat(out);
  }
}

/** Length of the client message at the head of `b`, 0 if more bytes are needed to know, -1 if unknown. */
function msgLength(b: Buffer): number {
  const t = b[0];
  switch (t) {
    case 0: return 20; // SetPixelFormat
    case 2: return b.length < 4 ? 0 : 4 + 4 * b.readUInt16BE(2); // SetEncodings
    case 3: return 10; // FramebufferUpdateRequest
    case 4: return 8; // KeyEvent
    case 5: return 6; // PointerEvent
    case 6: return b.length < 8 ? 0 : 8 + Math.abs(b.readInt32BE(4)); // ClientCutText (+extended)
    case 150: return 10; // EnableContinuousUpdates
    case 248: return b.length < 9 ? 0 : 9 + b[8]; // ClientFence
    case 251: return b.length < 8 ? 0 : 8 + 16 * b[6]; // SetDesktopSize
    default: return -1;
  }
}

export function attachVncRelay(server: Server) {
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => (protocols.has('binary') ? 'binary' : false) });

  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const m = url.pathname.match(/^\/api\/bots\/([^/]+)\/screen$/);
    if (!m) return; // not ours
    const clientTok = url.searchParams.get('client')?.trim();
    const user = (clientTok ? userFromClientViewToken(clientTok) : null) ?? userFromCookieHeader(req.headers.cookie);
    const bot = user && canUse(user.id, m[1]) ? (db.prepare('SELECT * FROM bots WHERE id=?').get(m[1]) as any) : null;
    if (!user || !bot) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    // A guest may watch; driving the screen stays with the owner.
    const mode = url.searchParams.get('mode') === 'control' && bot.user_id === user.id ? 'control' : 'watch';
    // The screen belongs to the owner's computer, whoever is watching.
    wss.handleUpgrade(req, socket, head, (client) => relay(client, bot.user_id, bot.id, mode));
  });
}

async function relay(client: WebSocket, userId: string, botId: string, mode: 'watch' | 'control') {
  const fromClient = new ByteQueue();
  const fromUp = new ByteQueue();
  let upstream: Upstream | null = null;
  let piping = false;
  const filter = new WatchFilter();
  const closeAll = (code = 1000, reason = '') => {
    try { client.close(code, reason.slice(0, 120)); } catch { /* */ }
    upstream?.close();
  };
  // The same reasoning as for the upstream socket: small frames should leave at once.
  const clientSocket = (client as unknown as { _socket?: net.Socket })._socket;
  clientSocket?.setNoDelay(true);
  // A phone on a slow tailnet link answers slowly; without a deadline the session dies during the
  // handshake and the browser only sees a closed socket. Give it room, and keep TCP talking.
  try { clientSocket?.setKeepAlive(true, 15_000); clientSocket?.setTimeout(120_000); } catch { /* not a TCP socket */ }
  // How the session actually goes: bytes both ways and the last thing each side sent. A phone that
  // dies mid-frame and a phone that never asked for a frame look the same without this.
  let upBytes = 0;
  let downBytes = 0;
  let lastClientMsg = -1;
  let frames = 0;
  clientSocket?.on('data', (d: Buffer) => { upBytes += d.length; });
  const origSend = client.send.bind(client);
  (client as unknown as { send: typeof client.send }).send = ((data: unknown, opts?: unknown, cb?: unknown) => {
    if (Buffer.isBuffer(data) || data instanceof ArrayBuffer) downBytes += Buffer.byteLength(data as Buffer);
    return (origSend as (...a: unknown[]) => void)(data, opts, cb);
  }) as typeof client.send;
  let prevBytes = -1;
  const watchdog = setInterval(() => {
    const bytes = clientSocket?.bytesWritten ?? 0;
    if (!piping) return;
    if (bytes === prevBytes && client.readyState === WebSocket.OPEN) {
      try { client.ping(); } catch { /* closing */ }
    }
    prevBytes = bytes;
  }, 20_000);
  client.on('pong', () => { /* alive */ });
  client.on('close', () => {
    clearInterval(watchdog);
    clearInterval(drainer);
    if (adapt) clearInterval(adapt);
    console.log(`[vnc] flow up=${upBytes} down=${downBytes} lastClientMsg=${lastClientMsg} frames=${frames} peakBuffered=${peakBuffered} held=${held} updates=${updates}`);
  });

  // Adaptive picture quality. A fixed JPEG quality is either blurry at rest (text at quality 5) or too
  // heavy in motion (quality 8 video is ~6.6 MB/s). The relay watches the byte rate it forwards: while
  // the screen is busy (video, scrolling) it asks the screen for quality 5; once the screen settles it
  // asks for quality 8 (CORBOT_QUALITY) and requests one full non-incremental frame, because unchanged
  // regions are never re-sent and would otherwise keep their motion-time artifacts.
  let lastEncodings: Buffer = DEFAULT_ENCODINGS;
  let appliedQ = -1;
  let adapt: ReturnType<typeof setInterval> | null = null;
  const noteEncodings = (raw: Buffer, fwd: Buffer) => {
    const latest = mode === 'watch' ? filter.lastEncodings : (raw.length && raw[0] === 2 ? fwd : null);
    if (latest && latest !== lastEncodings) { lastEncodings = latest; appliedQ = -1; }
  };

  client.on('message', (data: Buffer) => {
    if (!piping) return fromClient.push(Buffer.from(data));
    const b = Buffer.from(data);
    if (b.length) lastClientMsg = b[0];
    if (b.length && b[0] === 3) frames++;
    const raw = Buffer.from(data);
    const fwd = mode === 'watch' ? filter.feed(raw) : (raw.length && raw[0] === 2 ? rewriteSetEncodings(raw) : raw);
    if (fwd.length && upstream?.open) upstream.send(fwd);
    noteEncodings(raw, fwd);
  });
  // Why and when the relay ends, once per session. A phone that gives up while the picture is being
  // decoded shows up here as a close with its code, instead of a bare "client closed".
  const openedAt = Date.now();
  client.on('close', (code: number, reason: Buffer) => {
    const ms = Date.now() - openedAt;
    console.log(`[vnc] session closed after ${ms} ms (piping=${piping}) code=${code} reason=${reason?.toString() || '-'}`);
    viewerClosed(userId);
    fromClient.close(new Error('client closed'));
    upstream?.close();
  });
  client.on('error', (e: Error) => console.warn('[vnc] client error', e.message));
  viewerOpened(userId); // keeps the computer awake while someone is watching (see idle.ts)

  // Backpressure. The screen produces a full frame far faster than a phone on a tailnet link can take
  // it; forwarding blindly piled a megabyte into the socket and the session died within a second. The
  // screen is held whenever the browser is behind, and let go once it has caught up. The water marks
  // are sized for video: a full 1440x900 JPEG update is a few hundred kilobytes, so a 128 KiB ceiling
  // held the screen on nearly every frame and capped a fast link well below 60 fps. Half a megabyte
  // lets a good link run at full frame rate while a slow one still fills the buffer and is held.
  const HIGH_WATER = 512 * 1024;
  const LOW_WATER = 128 * 1024;
  let held = false;
  let peakBuffered = 0;
  const release = () => {
    if (!held || !upstream?.open) return;
    if ((clientSocket?.writableLength ?? 0) + client.bufferedAmount <= LOW_WATER) { held = false; upstream.resume(); }
  };
  const drainer = setInterval(release, 25);
  clientSocket?.on('drain', release);

  // Framebuffer updates delivered to the browser, for the end-of-session line.
  let updates = 0;

  // Every byte the browser receives, on one line: the socket can be closed by the proxy, by the
  // phone, or by our own code, and only the TCP events say which.
  const sock = clientSocket;
  sock?.on('error', (e: Error) => console.warn('[vnc] sock error', e.message));
  sock?.on('end', () => console.log('[vnc] sock end (pair sent FIN)'));
  sock?.on('close', (hadError: boolean) => console.log(`[vnc] sock close hadError=${hadError} written=${sock.bytesWritten} read=${sock.bytesRead}`));
  client.on('error', (e: Error) => console.warn('[vnc] ws error', e.message));

  const events: UpstreamEvents = {
    data: (d) => {
      if (!piping) return fromUp.push(d);
      if (client.readyState !== WebSocket.OPEN) return;
      updates++;
      client.send(d, { binary: true });
      // `bufferedAmount` stays near zero: ws hands the bytes to the socket at once. What actually
      // piles up on a slow link is the socket's own write queue, so that is what is watched.
      const queued = (clientSocket?.writableLength ?? 0) + client.bufferedAmount;
      peakBuffered = Math.max(peakBuffered, queued);
      if (queued > HIGH_WATER * 4) console.warn(`[vnc] queue ${queued} bytes, wsState=${client.readyState}`);
      if (!held && queued > HIGH_WATER && upstream?.open) { held = true; upstream.pause(); }
    },
    closed: (why) => { fromUp.close(new Error(`upstream closed ${why}`)); closeAll(1000, `upstream ${why}`); },
    failed: (e) => { fromUp.close(e); closeAll(1011, String(e)); },
  };

  try {
    const { screenId } = await screenFor(userId, botId);
    assertScreenOwned(userId, botId, screenId);
    // A screen nobody has used yet is bare; set it up while the person is already watching.
    readyScreen(userId, botId).catch(() => {});
    const at = screens.vncSocket(screenId);
    upstream = await connectSocket({ path: at }, events);
    const up = upstream;

    const serverInit = await upstreamHandshake(fromUp, (b) => up.send(b));
    console.log(`[vnc] upstream ready ${botId} ${screenId} ${serverInit.readUInt16BE(0)}x${serverInit.readUInt16BE(2)}`);
    await browserHandshake(fromClient, (b) => client.send(b), serverInit);
    console.log(`[vnc] browser handshake done ${botId}`);
    // Flush anything that arrived during the handshake, then switch to piping.
    piping = true;
    console.log(`[vnc] piping ${botId}`);
    // Ask the screen for compressed pictures ourselves. Some browsers (seen on Android Chrome) never
    // send their own pixel format and encodings, and the screen then answers with raw pixels: 5 MB per
    // full frame, which a phone cannot take. The browser's own messages, when they come, override this.
    up.send(DEFAULT_PIXEL_FORMAT);
    up.send(DEFAULT_ENCODINGS);
    // And ask for the whole picture now, so a client that only asks once still receives one.
    // FramebufferUpdateRequest is type(1) + incremental(1) + x(2) + y(2) + width(2) + height(2):
    // width belongs at offset 6 and height at 8. (Writing them at 4/6 left height zero, so the
    // screen answered with nothing and a client that asked only once never saw a picture.)
    const ask = Buffer.alloc(10);
    ask.writeUInt8(3, 0);
    ask.writeUInt16BE(serverInit.readUInt16BE(0), 6);
    ask.writeUInt16BE(serverInit.readUInt16BE(2), 8);
    up.send(ask);
    const leftoverUp = fromUp.takeAll();
    if (leftoverUp.length) for (let i = 0; i < leftoverUp.length; i += 16 * 1024) client.send(leftoverUp.subarray(i, i + 16 * 1024));
    const leftoverClient = fromClient.takeAll();
    if (leftoverClient.length) {
      const fwd = mode === 'watch' ? filter.feed(leftoverClient) : (leftoverClient.length && leftoverClient[0] === 2 ? rewriteSetEncodings(leftoverClient) : leftoverClient);
      if (fwd.length) up.send(fwd);
      noteEncodings(leftoverClient, fwd);
    }

    // The adaptive-quality loop (see above). Hysteresis on the byte rate keeps a clip that pauses for
    // a breath from flipping quality every half second: busy above 800 KB/s, at rest below 300 KB/s.
    const fbW = serverInit.readUInt16BE(0), fbH = serverInit.readUInt16BE(2);
    const restQ = env.screenQuality;
    const motionQ = Math.min(5, restQ);
    let busy = false;
    let prevDown = downBytes;
    let quietUntil = 0;
    adapt = setInterval(() => {
      if (!piping || !up.open || client.readyState !== WebSocket.OPEN) return;
      // The full refresh below is itself a burst; do not read it as the screen starting to move.
      if (Date.now() < quietUntil) { prevDown = downBytes; return; }
      const rate = (downBytes - prevDown) * 2; // bytes/s over the last 500 ms
      prevDown = downBytes;
      const wasBusy = busy;
      if (!busy && rate > 800_000) busy = true;
      else if (busy && rate < 300_000) busy = false;
      const wantQ = busy ? motionQ : restQ;
      if (wantQ === appliedQ) return;
      appliedQ = wantQ;
      up.send(withQuality(lastEncodings, wantQ, busy ? env.screenCompress : 1));
      // Back at rest: re-send the whole picture once at the sharp quality, so regions that stopped
      // moving lose their motion-time blur instead of keeping it until they next change.
      if (wasBusy && !busy) {
        const refresh = Buffer.alloc(10);
        refresh.writeUInt8(3, 0);
        refresh.writeUInt16BE(fbW, 6);
        refresh.writeUInt16BE(fbH, 8);
        up.send(refresh);
        quietUntil = Date.now() + 1000;
      }
    }, 500);
  } catch (e: any) {
    console.warn('[vnc] relay failed', e?.message ?? e);
    closeAll(1011, String(e?.message ?? e));
  }
}
