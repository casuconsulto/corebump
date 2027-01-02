// corebump host session from casuconsulto auth (oidc-lite).
// public client, authorization code + pkce s256, state + nonce.
// property mints its own host-only session cookie from verified
// claims; no domain-wide cookie. unconfigured (client not yet
// registered by oz web tap) answers named refusal with the exact
// registration values, never a fake login.

import { createHash, createPublicKey, randomBytes, verify as cryptoVerify } from 'node:crypto';
import { AUTH_ISSUER, authRegistration, buildAuthorizeUrl, principalFromClaims } from '../src/auth-client.js';
import { AUTH_MESSAGE_TYPE, AUTH_MODES, isAuthState } from '../src/auth-renew.js';

export const SESSION_COOKIE = '__Host-corebump-session';
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export function authConfig(env = process.env) {
  const environment = env.COREBUMP_AUTH_ENV || 'dev';
  const reg = authRegistration(environment);
  return {
    environment,
    clientId: env.COREBUMP_AUTH_CLIENT_ID || null,
    redirectUri: env.COREBUMP_AUTH_REDIRECT_URI || reg.redirectUri,
    registration: reg,
  };
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');
export function pkcePair(random = randomBytes) {
  const verifier = b64url(random(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export async function verifyIdToken(token, { fetchFn = fetch, nonce = null, clientId = null, now = Date.now() } = {}) {
  const [head, body, sig] = String(token).split('.');
  if (!head || !body || !sig) throw new Error('auth refused: malformed id token');
  const header = JSON.parse(Buffer.from(head, 'base64url').toString());
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
  if (header.alg !== 'ES256') throw new Error(`auth refused: id token alg ${header.alg ?? 'none'}, want ES256`);
  const jwks = await (await fetchFn(`${AUTH_ISSUER}/jwks.json`)).json();
  const jwk = (jwks.keys ?? []).find((k) => !header.kid || k.kid === header.kid);
  if (!jwk) throw new Error('auth refused: no matching jwks key');
  const ok = cryptoVerify('sha256', Buffer.from(`${head}.${body}`),
    { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
    Buffer.from(sig, 'base64url'));
  if (!ok) throw new Error('auth refused: id token signature invalid');
  if (claims.iss !== AUTH_ISSUER) throw new Error('auth refused: issuer mismatch');
  if (clientId && claims.aud && claims.aud !== clientId) throw new Error('auth refused: audience mismatch');
  if (claims.exp && claims.exp * 1000 <= now) throw new Error('auth refused: id token expired');
  if (nonce && claims.nonce !== nonce) throw new Error('auth refused: nonce mismatch');
  return claims;
}

export class AuthSessions {
  constructor({ config = authConfig(), fetchFn = fetch, now = () => Date.now() } = {}) {
    this.config = config; this.fetchFn = fetchFn; this.now = now;
    this.pending = new Map(); this.sessions = new Map();
  }
  get configured() { return Boolean(this.config.clientId); }
  // mode silent = hidden iframe, authorize prompt=none, callback
  // postMessages the parent. mode popup = interactive sign-in
  // window, callback postMessages the opener and closes. mode
  // redirect = classic same-tab flow (popup-blocked fallback).
  // the parent generates state so it can check the postMessage
  // against the attempt it opened; pkce verifier + nonce are
  // generated here and bound to that state, never sent out.
  loginUrl({ mode = 'redirect', state = null } = {}) {
    if (!this.configured) return null;
    if (!AUTH_MODES.includes(mode)) throw new Error(`auth refused: unknown mode ${mode}`);
    if (state !== null && !isAuthState(state)) throw new Error('auth refused: malformed state');
    const { verifier, challenge } = pkcePair();
    const boundState = state ?? b64url(randomBytes(32));
    const nonce = b64url(randomBytes(16));
    // pending attempts die after ten minutes; sweep on each start.
    for (const [key, value] of this.pending) {
      if (this.now() - value.at > 10 * 60 * 1000) this.pending.delete(key);
    }
    this.pending.set(boundState, { verifier, nonce, mode, at: this.now() });
    return buildAuthorizeUrl({
      environment: this.config.environment, clientId: this.config.clientId,
      redirectUri: this.config.redirectUri, state: boundState, nonce,
      codeChallenge: challenge, prompt: mode === 'silent' ? 'none' : null,
    });
  }
  // idp error redirect (prompt=none with no idp session answers
  // error=login_required): consume the pending attempt and name
  // its mode so the callback can postMessage instead of dumping
  // json into a hidden iframe.
  callbackError(url) {
    const error = url.searchParams.get('error');
    if (!error) return null;
    const state = url.searchParams.get('state');
    const pending = state ? this.pending.get(state) : null;
    if (state) this.pending.delete(state);
    return { error, state, mode: pending?.mode ?? 'redirect' };
  }
  async callback(url) {
    if (!this.configured) throw new Error('auth unconfigured: client not registered');
    const code = url.searchParams.get('code'); const state = url.searchParams.get('state');
    const pending = state ? this.pending.get(state) : null;
    if (!code || !pending) throw new Error('auth refused: missing code or unknown state');
    this.pending.delete(state);
    const tokenRes = await this.fetchFn(`${AUTH_ISSUER}/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code, client_id: this.config.clientId,
        redirect_uri: this.config.redirectUri, code_verifier: pending.verifier,
      }),
    });
    const tokens = await tokenRes.json();
    if (!tokenRes.ok || !tokens.id_token) {
      throw new Error(`auth refused: token exchange failed (${tokens.error ?? tokenRes.status})`);
    }
    const claims = await verifyIdToken(tokens.id_token, {
      fetchFn: this.fetchFn, nonce: pending.nonce, clientId: this.config.clientId, now: this.now(),
    });
    let scopes = typeof tokens.scope === 'string' ? tokens.scope.split(' ') : [];
    if (tokens.access_token) {
      const info = await (await this.fetchFn(`${AUTH_ISSUER}/userinfo`, {
        headers: { authorization: `Bearer ${tokens.access_token}` },
      })).json().catch(() => ({}));
      if (Array.isArray(info.scopes)) scopes = info.scopes;
      Object.assign(claims, { name: claims.name ?? info.name, kind: claims.kind ?? info.kind });
    }
    const expiresAt = this.now() + SESSION_TTL_MS;
    const principal = principalFromClaims(claims, { scopes, expiresAt });
    const id = b64url(randomBytes(32));
    this.sessions.set(id, { principal, expiresAt });
    return { id, principal, mode: pending.mode ?? 'redirect', state };
  }
  principalFor(request) {
    const cookie = request.headers?.cookie ?? '';
    const id = cookie.split(';').map((s) => s.trim())
      .find((s) => s.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
    const session = id ? this.sessions.get(id) : null;
    if (!session || session.expiresAt <= this.now()) return null;
    return session.principal;
  }
  logout(request) {
    const cookie = request.headers?.cookie ?? '';
    const id = cookie.split(';').map((s) => s.trim())
      .find((s) => s.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
    if (id) this.sessions.delete(id);
  }
}

export function sessionCookie(id) {
  return `${SESSION_COOKIE}=${id}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}`;
}

// returns true when the route was handled.
export async function handleAuthRoute(auth, request, response, url) {
  const json = (status, body, headers = {}) => {
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(JSON.stringify(body)); return true;
  };
  if (url.pathname === '/auth/login') {
    if (!auth.configured) {
      return json(503, {
        error: 'auth-client-unregistered',
        detail: 'corebump oidc client not registered yet; oz web tap at the idp registers it',
        register: auth.config.registration,
        accountUrl: `${AUTH_ISSUER}/account`,
      });
    }
    try {
      const location = auth.loginUrl({
        mode: url.searchParams.get('mode') ?? 'redirect',
        state: url.searchParams.get('state'),
      });
      response.writeHead(303, { location, 'cache-control': 'no-store' });
    } catch (error) { return json(400, { error: 'auth-login-refused', detail: error.message }); }
    response.end(); return true;
  }
  if (url.pathname === '/auth/callback') {
    // silent/popup attempts answer with a postMessage page aimed
    // at exactly the registered redirect origin; the parent
    // checks origin + source window + state before trusting it.
    const targetOrigin = new URL(auth.config.redirectUri).origin;
    const messagePage = (payload, headers = {}) => {
      const body = JSON.stringify({ type: AUTH_MESSAGE_TYPE, ...payload })
        .replaceAll('<', '\\u003c');
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers,
      });
      response.end(`<!doctype html><title>corebump sign-in</title><script>`
        + `const payload=${body};`
        + `const target=${JSON.stringify(targetOrigin)};`
        + `(window.opener??window.parent)?.postMessage(payload,target);`
        + `if(window.opener)window.close();`
        + `document.body.textContent=payload.authenticated?'signed in — you can close this window.':'sign-in needed in the main window.';`
        + `</script>`);
      return true;
    };
    const failure = auth.callbackError(url);
    if (failure) {
      if (failure.mode === 'silent' || failure.mode === 'popup') {
        return messagePage({
          authenticated: false, error: failure.error,
          state: failure.state, mode: failure.mode,
        });
      }
      response.writeHead(303, {
        location: `/?auth=${encodeURIComponent(failure.error)}`, 'cache-control': 'no-store',
      });
      response.end(); return true;
    }
    try {
      const { id, principal, mode, state } = await auth.callback(url);
      if (mode === 'silent' || mode === 'popup') {
        return messagePage(
          { authenticated: true, principal, state, mode },
          { 'set-cookie': sessionCookie(id) },
        );
      }
      response.writeHead(303, { location: '/?auth=ok', 'set-cookie': sessionCookie(id), 'cache-control': 'no-store' });
      response.end(); return true;
    } catch (error) { return json(401, { error: 'auth-callback-refused', detail: error.message }); }
  }
  if (url.pathname === '/auth/session') {
    const principal = auth.principalFor(request);
    return json(principal ? 200 : 401, principal
      ? { authenticated: true, principal }
      : { authenticated: false, configured: auth.configured, login: '/auth/login' });
  }
  if (url.pathname === '/auth/logout') {
    auth.logout(request);
    return json(200, { authenticated: false },
      { 'set-cookie': `${SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0` });
  }
  return false;
}
