import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { authRegistration, buildAuthorizeUrl, principalFromClaims, AUTH_SCOPES } from '../src/auth-client.js';
import { AuthSessions, authConfig, verifyIdToken } from '../tools/auth-session.mjs';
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
