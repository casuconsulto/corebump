# corebump — casuconsulto auth registration (oz tap)

status 2027-01-02: client not yet registered. registration and
scope grants mutate only from oz web tap at the idp; no cli verb
grants (`casu auth status|sessions|grants` is read-only, grants
need the web ui). code is wired and waits on this tap:
`/auth/login` answers 503 `auth-client-unregistered` with these
values until `COREBUMP_AUTH_CLIENT_ID` is set on the server.

## where

- idp: https://auth.casuconsulto.click (issuer, discovery at
  `/.well-known/openid-configuration`, jwks `/jwks.json`, es256)
- sign in, then account/admin surface: https://auth.casuconsulto.click/account
  (admin routes through host-router). no public `/clients` or
  `/grants` route exists unauthenticated; client registry and
  grants are behind oz's signed-in admin session.
- flow: authorization code + pkce s256, state + nonce, public
  client (no secret), exact redirect uris, no dynamic registration.

## exact values to register (one client per environment)

dev:
- client_id: `corebump-dev`
- display name: `corebump (dev)`
- environment: `dev`
- redirect uri: `https://corebump.dev.casuconsulto.click/auth/callback`
- scopes: `openid profile corebump:spectate:watch corebump:spectate:feedback corebump:spectate:branch corebump:spectate:spawn`

preview:
- client_id: `corebump-preview`
- display name: `corebump (preview)`
- environment: `preview`
- redirect uri: `https://corebump.preview.casuconsulto.click/auth/callback`
- scopes: same four spectate scopes + `openid profile`

prod:
- client_id: `corebump-prod`
- display name: `corebump`
- environment: `prod`
- redirect uri: `https://corebump.casuconsulto.click/auth/callback`
- scopes: same four spectate scopes + `openid profile`

grant oz's principal the four spectate scopes (admin `*:*` already
passes every scope check; explicit grants make the matrix real for
non-admin spectators later). if the registry assigns different
client ids, the assigned id goes in server env
`COREBUMP_AUTH_CLIENT_ID` (+ `COREBUMP_AUTH_ENV=dev|preview|prod`),
no code change.

## after the tap

1. set `COREBUMP_AUTH_CLIENT_ID` / `COREBUMP_AUTH_ENV` on the
   corebump server, restart.
2. oz opens `https://corebump.dev.casuconsulto.click/auth/login`,
   signs in at the idp, lands back with host-only session cookie.
3. `GET /auth/session` returns principal id + display + scopes —
   that response is the live proof oz is identified as oz, and
   closes the spectator-feedback auth blocker.
