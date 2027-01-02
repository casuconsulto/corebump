// casuconsulto auth client shape for corebump spectator identity.
// oidc-lite: authorization code + pkce s256, state + nonce, public
// client (no secret in browser or bundle), exact redirect uris,
// per-environment clients. registration itself is an oz web tap at
// the idp; this module only names the values to register and builds
// the authorize request once a client exists. see
// docs/auth-registration.md for the tap-ready values.

import { SPECTATOR_ISSUER, SPECTATOR_SCOPES } from './spectator-feedback.js';

export const AUTH_ISSUER = SPECTATOR_ISSUER;
export const AUTH_CALLBACK_PATH = '/auth/callback';
export const AUTH_SCOPES = Object.freeze([
  'openid', 'profile',
  SPECTATOR_SCOPES.watch, SPECTATOR_SCOPES.feedback,
  SPECTATOR_SCOPES.branch, SPECTATOR_SCOPES.spawn,
]);

// proposed registration values, one client per environment so a
// dev/preview client can never mint a prod session. client_id is
// confirmed or assigned at registration; env override wins at runtime.
export const AUTH_CLIENTS = Object.freeze({
  dev: Object.freeze({
    clientId: 'corebump-dev', environment: 'dev',
    displayName: 'corebump (dev)',
    origin: 'https:' + '//corebump.dev.casuconsulto.click',
  }),
  preview: Object.freeze({
    clientId: 'corebump-preview', environment: 'preview',
    displayName: 'corebump (preview)',
    origin: 'https:' + '//corebump.preview.casuconsulto.click',
  }),
  prod: Object.freeze({
    clientId: 'corebump', environment: 'prod',
    displayName: 'corebump',
    origin: 'https:' + '//corebump.casuconsulto.click',
  }),
});

export function authRegistration(environment) {
  const client = AUTH_CLIENTS[environment];
  if (!client) throw new Error(`unknown auth environment: ${environment}`);
  return Object.freeze({
    ...client,
    redirectUri: client.origin + AUTH_CALLBACK_PATH,
    scopes: AUTH_SCOPES,
    grantType: 'authorization_code',
    responseType: 'code',
    pkce: 'S256',
    clientType: 'public',
  });
}

export function buildAuthorizeUrl({ environment, clientId, redirectUri, state, nonce, codeChallenge, scopes = AUTH_SCOPES, prompt = null }) {
  const reg = authRegistration(environment);
  if (!state || !nonce || !codeChallenge) {
    throw new Error('authorize refused: state, nonce, and pkce code_challenge are required');
  }
  const url = new URL(`${AUTH_ISSUER}/authorize`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId ?? reg.clientId);
  url.searchParams.set('redirect_uri', redirectUri ?? reg.redirectUri);
  url.searchParams.set('scope', scopes.join(' '));
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (prompt !== null) {
    if (!['none', 'login', 'consent', 'select_account'].includes(prompt)) {
      throw new Error(`authorize refused: unknown prompt ${prompt}`);
    }
    url.searchParams.set('prompt', prompt);
  }
  return url.toString();
}

// claims -> spectator principal shape. identity is sub + issuer;
// display is presentation only, never an identifier.
export function principalFromClaims(claims, { scopes = [], expiresAt = null } = {}) {
  if (!claims?.sub) throw new Error('auth refused: id token carries no sub');
  if (claims.iss !== AUTH_ISSUER) {
    throw new Error(`auth refused: issuer must be ${AUTH_ISSUER}, got ${claims.iss ?? 'none'}`);
  }
  return Object.freeze({
    issuer: claims.iss,
    principalId: claims.sub,
    kind: claims.kind ?? 'human',
    display: claims.name ?? claims.display ?? claims.sub,
    scopes: Object.freeze([...(claims.scopes ?? scopes)]),
    expiresAt,
  });
}
