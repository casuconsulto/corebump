// corebump host session from casuconsulto auth (oidc-lite).
// public client, authorization code + pkce s256, state + nonce.
// property mints its own host-only session cookie from verified
// claims; no domain-wide cookie. unconfigured (client not yet
// registered by oz web tap) answers named refusal with the exact
// registration values, never a fake login.

import { createHash, createPublicKey, randomBytes, verify as cryptoVerify } from 'node:crypto';
import { AUTH_ISSUER, authRegistration, buildAuthorizeUrl, principalFromClaims } from '../src/auth-client.js';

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
  loginUrl() {
    if (!this.configured) return null;
    const { verifier, challenge } = pkcePair();
    const state = b64url(randomBytes(16)); const nonce = b64url(randomBytes(16));
    this.pending.set(state, { verifier, nonce, at: this.now() });
    return buildAuthorizeUrl({
      environment: this.config.environment, clientId: this.config.clientId,
      redirectUri: this.config.redirectUri, state, nonce, codeChallenge: challenge,
    });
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
    return { id, principal };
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
    response.writeHead(303, { location: auth.loginUrl(), 'cache-control': 'no-store' });
    response.end(); return true;
  }
  if (url.pathname === '/auth/callback') {
    try {
      const { id, principal } = await auth.callback(url);
      response.writeHead(303, { location: '/?auth=ok', 'set-cookie': sessionCookie(id), 'cache-control': 'no-store' });
      response.end();
      void principal; return true;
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
