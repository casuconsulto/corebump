// no-refresh auth renewal, pure pieces (oz 2027-01-02): silent
// renew rides a hidden iframe through authorize prompt=none;
// interactive sign-in rides a popup. both land on /auth/callback,
// which exchanges the code server-side (pkce verifier + nonce
// never leave the server pending map) and postMessages the result
// to the parent. the parent accepts a message only from its own
// origin, from the exact iframe/popup it opened, carrying the
// exact state it generated. identity swaps in place; the rom,
// runtime, and reactive session are never torn down.

export const AUTH_MESSAGE_TYPE = 'corebump:auth';
export const AUTH_MODES = Object.freeze(['silent', 'popup', 'redirect']);

// renew this long before the host session expires.
export const AUTH_RENEW_SKEW_MS = 5 * 60 * 1000;
// floor so a nearly-expired session renews soon, not in a spin.
export const AUTH_RENEW_MIN_MS = 30 * 1000;

export function authLoginPath(mode, state) {
  if (!AUTH_MODES.includes(mode)) throw new Error(`unknown auth mode: ${mode}`);
  if (!state) throw new Error('auth login refused: state is required');
  return `/auth/login?mode=${mode}&state=${encodeURIComponent(state)}`;
}

// parent-generated state: 32 random bytes, base64url. the server
// binds its pkce verifier + nonce + mode to this value, and the
// callback echoes it in postMessage for the parent to check.
export function newAuthState(randomBytes) {
  const bytes = randomBytes(32);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function isAuthState(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(value);
}

// validate one postMessage event against the attempt that opened
// the iframe/popup. returns the payload, or null for anything
// that is not exactly that attempt answering: wrong origin, wrong
// source window, wrong type, wrong state, malformed principal.
export function validateAuthMessage(event, { origin, source, state } = {}) {
  if (!event || event.origin !== origin) return null;
  if (source && event.source !== source) return null;
  const data = event.data;
  if (!data || data.type !== AUTH_MESSAGE_TYPE) return null;
  if (!state || data.state !== state) return null;
  if (data.authenticated === true) {
    const principal = data.principal;
    if (!principal?.principalId || !principal?.issuer) return null;
    if (!Array.isArray(principal.scopes)) return null;
    return Object.freeze({ authenticated: true, principal, mode: data.mode ?? null });
  }
  if (data.authenticated === false) {
    return Object.freeze({
      authenticated: false,
      error: typeof data.error === 'string' ? data.error : 'auth-failed',
      mode: data.mode ?? null,
    });
  }
  return null;
}

// ms until the next silent renew should fire, or null when there
// is no expiry to schedule against (caller falls back to
// visibilitychange / before-spectate checks).
export function authRenewDelayMs(expiresAt, now = Date.now()) {
  if (!Number.isFinite(expiresAt)) return null;
  return Math.max(AUTH_RENEW_MIN_MS, expiresAt - AUTH_RENEW_SKEW_MS - now);
}

export function authNeedsRenew(session, now = Date.now()) {
  if (!session?.authenticated) return true;
  const expiresAt = session.principal?.expiresAt;
  if (!Number.isFinite(expiresAt)) return false;
  return expiresAt - AUTH_RENEW_SKEW_MS <= now;
}
