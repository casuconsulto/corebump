# corebump — casuconsulto auth registration

status 2027-01-02: clients registered live. mechanism is
code-seeded: clients live in the auth estate `clients.js`, added by
the unified-auth lane under oz's register instruction; there is no
admin-ui client registration (account page is sessions/passkeys/
devices/step-up/recovery/invites only) and `casu auth` stays
read-only. registered ids: `corebump-dev`, `corebump-preview`,
`corebump` (prod). authorize probes answer 303. oz's admin `*:*`
covers the spectate scopes. dev server env
`COREBUMP_AUTH_CLIENT_ID=corebump-dev` + `COREBUMP_AUTH_ENV=dev`
set in `/etc/corebump/library.env` on ec2, service restarted;
`/auth/login` redirects to the idp authorize endpoint. spec stays
pending until oz's live session proof (`GET /auth/session`
returning his principal after sign-in).

## where

- idp: https://auth.casuconsulto.click (issuer, discovery at
  `/.well-known/openid-configuration`, jwks `/jwks.json`, es256)
- account surface https://auth.casuconsulto.click/account has no
  client registration; clients are code-seeded in auth `clients.js`.
- flow: authorization code + pkce s256, state + nonce, public
  client (no secret), exact redirect uris, no dynamic registration.

## registered values (one client per environment)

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
- client_id: `corebump`
- display name: `corebump`
- environment: `prod`
- redirect uri: `https://corebump.casuconsulto.click/auth/callback`
- scopes: same four spectate scopes + `openid profile`

oz's admin `*:*` passes every scope check; explicit spectate
grants for non-admin spectators are a later grant change. server
env per environment: `COREBUMP_AUTH_CLIENT_ID` +
`COREBUMP_AUTH_ENV=dev|preview|prod`.

## proof step

1. oz opens `https://corebump.dev.casuconsulto.click/auth/login`,
   signs in at the idp, lands back with host-only session cookie.
2. `GET /auth/session` returns principal id + display + scopes —
   that response is the live proof oz is identified as oz, and
   closes the spectator-feedback auth blocker.
