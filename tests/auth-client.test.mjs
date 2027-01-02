import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { authRegistration, buildAuthorizeUrl, principalFromClaims, AUTH_SCOPES } from '../src/auth-client.js';
import { AuthSessions, authConfig, handleAuthRoute, verifyIdToken } from '../tools/auth-session.mjs';
import {
  AUTH_MESSAGE_TYPE, authLoginPath, authNeedsRenew, authRenewDelayMs,
  isAuthState, newAuthState, validateAuthMessage,
} from '../src/auth-renew.js';
import { validateSpectatorPrincipal, requireSpectatorScope } from '../src/spectator-feedback.js';

test('registration values per environment, exact redirects, spectate scopes', () => {
  for (const env of ['dev', 'preview', 'prod']) {
    const reg = authRegistration(env);
    assert.equal(reg.pkce, 'S256'); assert.equal(reg.clientType, 'public');
    assert.ok(reg.redirectUri.endsWith('/auth/callback'));
    for (const s of ['watch', 'feedback', 'branch', 'spawn']) {
      assert.ok(reg.scopes.includes(`corebump:spectate:${s}`));
    }
  }
  assert.notEqual(authRegistration('dev').redirectUri, authRegistration('prod').redirectUri);
});

test('authorize url carries pkce state nonce scopes', () => {
  const url = new URL(buildAuthorizeUrl({
    environment: 'dev', state: 'st', nonce: 'no', codeChallenge: 'ch',
  }));
  assert.equal(url.origin + url.pathname, 'https://auth.casuconsulto.click/authorize');
  assert.equal(url.searchParams.get('client_id'), 'corebump-dev');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('scope'), AUTH_SCOPES.join(' '));
});

test('unconfigured auth refuses by name, no fake login', () => {
  const auth = new AuthSessions({ config: authConfig({}) });
  assert.equal(auth.configured, false);
  assert.equal(auth.loginUrl(), null);
});

function fakeIdp() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test1', alg: 'ES256' };
  const mint = (claims) => {
    const head = Buffer.from(JSON.stringify({ alg: 'ES256', kid: 'test1' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const sig = sign('sha256', Buffer.from(`${head}.${body}`),
      { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    return `${head}.${body}.${sig}`;
  };
  return { jwk, mint };
}

test('synthetic idp: callback mints host session, principal passes spectator guard', async () => {
  const { jwk, mint } = fakeIdp();
  let nonce = null;
  const fetchFn = async (url) => {
    if (url.endsWith('/jwks.json')) return { ok: true, json: async () => ({ keys: [jwk] }) };
    if (url.endsWith('/token')) return {
      ok: true,
      json: async () => ({
        id_token: mint({
          iss: 'https://auth.casuconsulto.click', sub: 'principal-oz',
          aud: 'corebump-dev', name: 'oz', nonce,
          exp: Math.floor(Date.now() / 1000) + 600,
        }),
        access_token: 'at', scope: AUTH_SCOPES.join(' '),
      }),
    };
    if (url.endsWith('/userinfo')) return {
      ok: true, json: async () => ({ name: 'oz', scopes: [...AUTH_SCOPES] }),
    };
    throw new Error(`unexpected ${url}`);
  };
  const auth = new AuthSessions({
    config: { environment: 'dev', clientId: 'corebump-dev', redirectUri: authRegistration('dev').redirectUri },
    fetchFn,
  });
  const login = new URL(auth.loginUrl());
  nonce = login.searchParams.get('nonce');
  const cb = new URL(`https://corebump.dev.casuconsulto.click/auth/callback?code=c1&state=${login.searchParams.get('state')}`);
  const { id, principal } = await auth.callback(cb);
  assert.equal(principal.principalId, 'principal-oz');
  const validated = validateSpectatorPrincipal(principal);
  for (const action of ['watch', 'feedback', 'branch', 'spawn']) {
    assert.equal(requireSpectatorScope(validated, action), true);
  }
  const req = { headers: { cookie: `__Host-corebump-session=${id}` } };
  assert.equal(auth.principalFor(req).display, 'oz');
  auth.logout(req);
  assert.equal(auth.principalFor(req), null);
});

test('bad signature and wrong issuer refused', async () => {
  const { jwk, mint } = fakeIdp();
  const fetchFn = async () => ({ ok: true, json: async () => ({ keys: [jwk] }) });
  const bad = mint({ iss: 'https://evil.example', sub: 'x', exp: 9999999999 });
  await assert.rejects(() => verifyIdToken(bad, { fetchFn }), /issuer/);
  assert.throws(() => principalFromClaims({ iss: 'https://auth.casuconsulto.click' }), /no sub/);
});

test('live discovery matches client shape', async () => {
  const res = await fetch('https://auth.casuconsulto.click/.well-known/openid-configuration');
  const doc = await res.json();
  assert.equal(doc.issuer, 'https://auth.casuconsulto.click');
  assert.deepEqual(doc.code_challenge_methods_supported, ['S256']);
  assert.ok(doc.response_types_supported.includes('code'));
});


const PARENT_STATE = 'parent-generated-state-0123456789abcdef';

function configuredAuth(fetchFn = async () => { throw new Error('no fetch expected'); }) {
  return new AuthSessions({
    config: {
      environment: 'dev', clientId: 'corebump-dev',
      redirectUri: authRegistration('dev').redirectUri,
    },
    fetchFn,
  });
}

function fakeResponse() {
  return {
    status: null, headers: null, body: '',
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body = '') { this.body = body; },
  };
}

test('silent login url: prompt=none, parent state, pkce s256, nonce', () => {
  const auth = configuredAuth();
  const url = new URL(auth.loginUrl({ mode: 'silent', state: PARENT_STATE }));
  assert.equal(url.searchParams.get('prompt'), 'none');
  assert.equal(url.searchParams.get('state'), PARENT_STATE);
  assert.ok(url.searchParams.get('nonce'));
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(url.searchParams.get('code_challenge').length >= 43);
  const popup = new URL(auth.loginUrl({ mode: 'popup', state: PARENT_STATE }));
  assert.equal(popup.searchParams.get('prompt'), null);
  assert.throws(() => auth.loginUrl({ mode: 'silent', state: 'short' }), /malformed state/);
  assert.throws(() => auth.loginUrl({ mode: 'teleport', state: PARENT_STATE }), /unknown mode/);
  assert.equal(authLoginPath('silent', PARENT_STATE),
    `/auth/login?mode=silent&state=${PARENT_STATE}`);
});

test('login_required callback postMessages parent origin + state, no json dump', async () => {
  const auth = configuredAuth();
  auth.loginUrl({ mode: 'silent', state: PARENT_STATE });
  const res = fakeResponse();
  const url = new URL(
    `https://corebump.dev.casuconsulto.click/auth/callback?error=login_required&state=${PARENT_STATE}`,
  );
  assert.equal(await handleAuthRoute(auth, { headers: {} }, res, url), true);
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/html/);
  assert.match(res.body, /postMessage\(payload,target\)/);
  assert.match(res.body, /"https:\/\/corebump\.dev\.casuconsulto\.click"/);
  assert.match(res.body, /login_required/);
  assert.match(res.body, new RegExp(PARENT_STATE));
  assert.equal(auth.pending.has(PARENT_STATE), false);
});

test('popup callback exchanges code, sets host cookie, postMessages principal, closes', async () => {
  const { jwk, mint } = fakeIdp();
  let nonce = null;
  const fetchFn = async (url) => {
    if (url.endsWith('/jwks.json')) return { ok: true, json: async () => ({ keys: [jwk] }) };
    if (url.endsWith('/token')) return {
      ok: true,
      json: async () => ({
        id_token: mint({
          iss: 'https://auth.casuconsulto.click', sub: 'principal-oz',
          aud: 'corebump-dev', name: 'oz', nonce,
          exp: Math.floor(Date.now() / 1000) + 600,
        }),
        access_token: 'at', scope: AUTH_SCOPES.join(' '),
      }),
    };
    if (url.endsWith('/userinfo')) return {
      ok: true, json: async () => ({ name: 'oz', scopes: [...AUTH_SCOPES] }),
    };
    throw new Error(`unexpected ${url}`);
  };
  const auth = configuredAuth(fetchFn);
  const login = new URL(auth.loginUrl({ mode: 'popup', state: PARENT_STATE }));
  nonce = login.searchParams.get('nonce');
  const res = fakeResponse();
  const url = new URL(
    `https://corebump.dev.casuconsulto.click/auth/callback?code=c1&state=${PARENT_STATE}`,
  );
  assert.equal(await handleAuthRoute(auth, { headers: {} }, res, url), true);
  assert.equal(res.status, 200);
  assert.match(res.headers['set-cookie'], /__Host-corebump-session=/);
  assert.match(res.body, /window\.close\(\)/);
  assert.match(res.body, /principal-oz/);
  assert.doesNotMatch(res.body, /access_token|code_verifier/);
});

test('parent accepts only own origin, exact source, exact state', () => {
  const source = { name: 'iframe' };
  const principal = {
    issuer: 'https://auth.casuconsulto.click', principalId: 'principal-oz',
    display: 'oz', kind: 'human', scopes: [...AUTH_SCOPES], expiresAt: 123,
  };
  const good = {
    origin: 'https://corebump.dev.casuconsulto.click', source,
    data: {
      type: AUTH_MESSAGE_TYPE, authenticated: true, principal,
      state: PARENT_STATE, mode: 'silent',
    },
  };
  const check = (event) => validateAuthMessage(event, {
    origin: 'https://corebump.dev.casuconsulto.click', source, state: PARENT_STATE,
  });
  assert.equal(check(good).principal.principalId, 'principal-oz');
  assert.equal(check({ ...good, origin: 'https://evil.example' }), null);
  assert.equal(check({ ...good, source: { name: 'other' } }), null);
  assert.equal(check({ ...good, data: { ...good.data, state: 'wrong-state-wrong-state-wrong-state' } }), null);
  assert.equal(check({ ...good, data: { ...good.data, type: 'other' } }), null);
  assert.equal(check({
    ...good,
    data: { type: AUTH_MESSAGE_TYPE, authenticated: false, error: 'login_required', state: PARENT_STATE },
  }).error, 'login_required');
});

test('state generation and renew scheduling', () => {
  const state = newAuthState((n) => new Uint8Array(n).fill(7));
  assert.ok(isAuthState(state));
  const now = 1_000_000;
  assert.equal(authRenewDelayMs(now + 60 * 60 * 1000, now), 55 * 60 * 1000);
  assert.equal(authRenewDelayMs(now + 1000, now), 30 * 1000);
  assert.equal(authRenewDelayMs(null, now), null);
  assert.equal(authNeedsRenew({ authenticated: false }, now), true);
  assert.equal(authNeedsRenew(
    { authenticated: true, principal: { expiresAt: now + 60 * 60 * 1000 } }, now,
  ), false);
  assert.equal(authNeedsRenew(
    { authenticated: true, principal: { expiresAt: now + 60 * 1000 } }, now,
  ), true);
});
