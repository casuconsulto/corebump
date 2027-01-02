# observable reactive session

oz steps (dev):

1. sign in from the spectate tab ◆ sign in button (popup, no page
   refresh, rom keeps running), or directly:
   https://corebump.dev.casuconsulto.click/auth/login
2. trigger on the rom you are currently using: load/play any rom,
   open devtools (backquote), ◐ spectate tab,
   ▶ hand controller to reactive machine. human controller
   disconnects (keyboard/touch ignored, input source: reactive),
   reactive machine drives inputs on the current session.
   ■ take controller back reverses it. no rom loaded = named
   refusal. setup shortcut https://corebump.dev.casuconsulto.click/?observe=1
   auto-loads bundled homebrew Libbet then triggers.
3. watch run/clock/budget/hooks/hypotheses/thinking/log advance
   every second. type steer text + ✎ send feedback — consumed on
   next step. ⑂ branch / ⚙ spawn llm use the same input as charter.
4. ■ stop halts stepping; state retained in tab.

what runs: shell-local reactive machine (work/thinking/sentinel
hooks) + thinking ledger + hypothesis ledger feeding the spectator
hub, stepped 1/s from the running game's quantum. default game is
bundled rights-clean homebrew Libbet and the Magic Floor (zlib);
rom identity is hash only in spectator state.

operator: real llm via 343 harness only (no direct provider
bypass). shell posts tiered callback payload + human steer to
server `POST /api/reactive/operator` (auth session, spectate
spawn/feedback scope, custody scan, 120 calls/hour budget);
server routes to harness api surface
`https://api.casuconsulto.click/harness` with minted
`harness:inference:use` token (`COREBUMP_OPERATOR_TOKEN`,
server-side env/vault only, never browser/chat/git); named
loopback fallback `http://127.0.0.1:18085` on api
network/5xx failure, auth refusal never masked. model `COREBUMP_OPERATOR_MODEL`
(default nvidia/nemotron-3.5-lightning-30b-a3b, nim pool inside
harness; probe 2027-01-02 structured json 2/2, 29-34s. qwen/
qwen3-next-80b-a3b-instruct + nemotron-3-super-120b-a12b route
openrouter and 502 on provider cooldown; nemotron-3-ultra-
550b-a55b, llama-3.3-70b, deepseek-v3.2, mistral-small-3.2
also 502 that probe).
llm returns thinking/hypotheses/hooks/procedure/verdict json;
procedure inputs drive controller, steer acted on and named.
operator calls on hand-over, steer/spawn, and every 15 steps.
harness unavailable = named refusal in tab, machine waits with
neutral inputs labeled, no llm verdict fabricated.

output contract (oz seq 2027-01-02): the llm authors all hooks,
procedures, and outputs. only tacitus-authored behavior is the
safety sentinel, labeled tacitus. every trigger produces output
with tag (llm-named or derived fallback, author-namespaced,
collision-versioned), plain statement, effect, evidence, and
thinking excerpt where available. missing fields are violations:
first pauses the machine and invites human decide/abstain
(⏸ abstain / ▶ override buttons in spectate tab), next is logged,
runs, and notifies the llm on its next call, next blocks the hook
until recommitted complete (human override/steer still works).
outputs render plain in the spectate log (autoscroll, thinking
visible, raw record drill-down), are stored in the field guide,
and evidence-bearing outputs become atlas candidates, unverified.
limits: session lives in browser tab, no server-side baseline
run yet.
