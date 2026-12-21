// Per-tab client view: the owner opens a client in a new tab through `/?client=<token>`. The token
// lives in this tab's sessionStorage (never a cookie), is sent as X-Corbot-Client on every API call
// and as ?client= on the event stream, so the owner's own session in other tabs is untouched.

const KEY = 'corbot.clientView';
let token: string | null = null;

export function captureClientViewFromUrl() {
  try {
    const url = new URL(location.href);
    const fromUrl = url.searchParams.get('client');
    if (fromUrl) {
      sessionStorage.setItem(KEY, fromUrl);
      url.searchParams.delete('client');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
    token = sessionStorage.getItem(KEY);
  } catch { token = null; }
  return token;
}

export function clientViewToken(): string | null {
  if (token === null) { try { token = sessionStorage.getItem(KEY); } catch { token = null; } }
  return token;
}

/** Drop the stored token of this tab only (no server call): used after a sign-out that already revoked it. */
export function forgetClientView() {
  try { sessionStorage.removeItem(KEY); } catch { /* private mode */ }
  token = null;
}

/** Forget this tab's client view: tell the server and drop the stored token (no navigation). */
export async function clearClientView() {
  const t = clientViewToken();
  try { if (t) await fetch('/api/auth/view/leave', { method: 'POST', headers: { 'X-Corbot-Client': t }, credentials: 'include' }); } catch { /* leaving anyway */ }
  forgetClientView();
}

/** Leave the client view: drop the tab token and go back to the owner's own session. */
export async function leaveClientView() {
  await clearClientView();
  location.replace('/');
}

/** Add the tab token to every same-origin /api call the page makes (also FormData uploads and previews). */
export function installClientViewFetch() {
  const orig = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const t = clientViewToken();
    if (!t) return orig(input, init);
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    let sameOrigin = true;
    try { sameOrigin = new URL(raw, location.href).origin === location.origin; } catch { /* keep */ }
    if (!sameOrigin) return orig(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has('X-Corbot-Client')) headers.set('X-Corbot-Client', t);
    if (input instanceof Request) {
      return orig(new Request(input, { ...init, headers }));
    }
    return orig(input, { ...init, headers });
  };
}
