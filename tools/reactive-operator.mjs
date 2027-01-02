// reactive llm operator, server-side only. routing goes through
// the 343 harness openai-compatible gateway (oz: no direct
// provider bypass); nim lives in the harness provider pool.
// browser never sees a provider key or harness token.

export const OPERATOR_SCOPES = Object.freeze([
  'corebump:spectate:spawn', 'corebump:spectate:feedback',
]);
export const OPERATOR_BUDGET = Object.freeze({
  maxCallsPerHour: 120, maxTokensPerCall: 1200,
  maxPayloadChars: 24000, timeoutMs: 90000,
});

export function operatorConfig(env = process.env) {
  return {
    // oz preferred route: api surface with minted
    // harness:inference:use token (server-side env only).
    harnessUrl: (env.COREBUMP_HARNESS_URL || env.HARNESS_URL
      || 'https://api.casuconsulto.click/harness').replace(/\/+$/, ''),
    harnessToken: env.COREBUMP_OPERATOR_TOKEN || env.HARNESS_TOKEN || null,
    fallbackUrl: (env.COREBUMP_HARNESS_FALLBACK_URL
      || 'http://127.0.0.1:18085').replace(/\/+$/, ''),
    fallbackToken: env.HARNESS_TOKEN || null,
    // entry/model pin inside harness pool: nvidia nim lane,
    // qwen first per nim eval 2026-12-21. env overrides.
    model: env.COREBUMP_OPERATOR_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b',
    budget: { ...OPERATOR_BUDGET },
  };
}

function opError(code, message, status = 400) {
  const e = new Error(message); e.code = code; e.status = status; return e;
}

// exact secret-bearing field names, normalized (case/separator
// insensitive). substring matching refused budget counters like
// thinkingTokens/spentTokens — a count of tokens is not a token.
const CUSTODY_REFUSED_FIELDS = new Set([
  'rombytes', 'savebytes', 'snapshotbytes', 'apikey', 'token',
  'accesstoken', 'refreshtoken', 'idtoken', 'secret',
  'clientsecret', 'password', 'authorization', 'bearer',
  'privatekey', 'credential', 'credentials',
]);

export function custodyScanPayload(value, path = 'payload') {
  if (typeof value === 'string') {
    if (/^[A-Za-z0-9+/=]{200,}$/.test(value)) {
      throw opError('custody', `custody: ${path} contains long base64`, 422);
    }
    return;
  }
  if (Array.isArray(value)) value.forEach((v, i) => custodyScanPayload(v, `${path}[${i}]`));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (CUSTODY_REFUSED_FIELDS.has(k.toLowerCase().replace(/[^a-z0-9]/g, ''))) {
        throw opError('custody', `custody: ${path}.${k} refused`, 422);
      }
      custodyScanPayload(v, `${path}.${k}`);
    }
  }
}

const INPUT_LEAVES = new Set(['up', 'down', 'left', 'right', 'a', 'b',
  'x', 'y', 'l', 'r', 'start', 'select', 'home']);
export function validateOperatorActions(raw = {}) {
  const actions = {
    thinking: typeof raw.thinking === 'string' ? raw.thinking.slice(0, 2000) : null,
    degree: ['glance', 'reflect', 'deep'].includes(raw.degree) ? raw.degree : 'reflect',
    hypotheses: (Array.isArray(raw.hypotheses) ? raw.hypotheses : [])
      .slice(0, 5).filter((h) => h?.id && h?.claim)
      .map((h) => ({ id: String(h.id).slice(0, 80), claim: String(h.claim).slice(0, 500) })),
    hooks: (Array.isArray(raw.hooks) ? raw.hooks : []).slice(0, 5)
      .filter((h) => h?.name && ['work', 'thinking', 'sentinel'].includes(h.kind))
      .map((h) => ({
        name: String(h.name).slice(0, 80), kind: h.kind,
        priority: Math.max(0, Math.min(9, Number(h.priority) || 1)),
        cooldownQuanta: Math.max(60, Math.min(36000, Number(h.cooldownQuanta) || 600)),
        // output contract authored by llm. missing fields stay
        // missing: downstream violation, never fabricated here.
        output: h.output && typeof h.output === 'object' ? {
          ...(typeof h.output.tag === 'string' ? { tag: h.output.tag.slice(0, 80) } : {}),
          ...(typeof h.output.statement === 'string' ? { statement: h.output.statement.slice(0, 500) } : {}),
          ...(typeof h.output.effect === 'string' ? { effect: h.output.effect.slice(0, 500) } : {}),
          ...(h.output.evidence != null ? { evidence: h.output.evidence } : {}),
          ...(typeof h.output.thinking === 'string' ? { thinking: h.output.thinking.slice(0, 1000) } : {}),
        } : null,
      })),
    procedure: null,
    verdict: typeof raw.verdict === 'string' ? raw.verdict.slice(0, 1000) : null,
  };
  if (raw.procedure?.steps?.length) {
    const steps = raw.procedure.steps.slice(0, 24).map((s) => ({
      inputs: (Array.isArray(s.inputs) ? s.inputs : [])
        .map((i) => String(i).toLowerCase().split('.').at(-1))
        .filter((i) => INPUT_LEAVES.has(i)).slice(0, 4),
      quanta: Math.max(5, Math.min(600, Number(s.quanta) || 45)),
    })).filter((s) => s.inputs.length);
    if (steps.length) {
      actions.procedure = {
        name: String(raw.procedure.name || 'llm-procedure').slice(0, 80), steps,
        ...(typeof raw.procedure.statement === 'string'
          ? { statement: raw.procedure.statement.slice(0, 500) } : {}),
        ...(raw.procedure.evidence != null
          ? { evidence: raw.procedure.evidence } : {}),
      };
    }
  }
  return actions;
}

export function parseOperatorReply(text) {
  const match = String(text ?? '').match(/\{[\s\S]*\}/);
  if (!match) throw opError('operator-bad-reply', 'operator reply carried no json actions', 502);
  let raw;
  try { raw = JSON.parse(match[0]); } catch {
    throw opError('operator-bad-reply', 'operator reply json unparseable', 502);
  }
  return validateOperatorActions(raw);
}

export class ReactiveOperator {
  constructor({ config = operatorConfig(), fetchFn = fetch, now = () => Date.now() } = {}) {
    this.config = config; this.fetchFn = fetchFn; this.now = now;
    this.calls = new Map(); // principalId -> [timestamps]
  }

  status() {
    return {
      configured: true, route: '343-harness-api', harnessUrl: this.config.harnessUrl,
      fallbackUrl: this.config.fallbackUrl,
      model: this.config.model, budget: this.config.budget,
      note: 'nim via harness pool; no direct provider route',
    };
  }

  #budget(principalId) {
    const hourAgo = this.now() - 3600e3;
    const list = (this.calls.get(principalId) ?? []).filter((t) => t > hourAgo);
    if (list.length >= this.config.budget.maxCallsPerHour) {
      throw opError('operator-budget',
        `operator budget exhausted: ${this.config.budget.maxCallsPerHour} calls/hour`, 429);
    }
    list.push(this.now()); this.calls.set(principalId, list);
    return { callsThisHour: list.length, cap: this.config.budget.maxCallsPerHour };
  }

  async decide(principal, { payload, steer = [], charter = null } = {}) {
    if (!principal) throw opError('auth-required', 'operator refused: sign in first', 401);
    const scopes = principal.scopes ?? [];
    if (!scopes.includes('*:*') && !OPERATOR_SCOPES.some((s) => scopes.includes(s))) {
      throw opError('permission-operator',
        `operator refused: needs scope ${OPERATOR_SCOPES.join(' or ')}`, 403);
    }
    custodyScanPayload(payload);
    const serialized = JSON.stringify(payload ?? {});
    if (serialized.length > this.config.budget.maxPayloadChars) {
      throw opError('payload-too-large',
        `operator payload ${serialized.length} chars over cap ${this.config.budget.maxPayloadChars}`, 413);
    }
    const budget = this.#budget(principal.principalId);
    const system = 'you are the llm operator inside a reactive machine '
      + 'playing a classic game. human controller disconnected; you build '
      + 'hooks/procedures/hypotheses. reply ONLY json: {"thinking":str,'
      + '"degree":"glance|reflect|deep","hypotheses":[{"id":str,"claim":str}],'
      + '"hooks":[{"name":str,"kind":"work|thinking|sentinel","priority":1,'
      + '"cooldownQuanta":600,"output":{"tag":str,"statement":str,'
      + '"effect":str,"evidence":obj,"thinking":str}}],'
      + '"procedure":{"name":str,"statement":str,"evidence":obj,"steps":[{"inputs":'
      + '["right","a"],"quanta":45}]},"verdict":str}. inputs leaves: '
      + 'up down left right a b x y l r start select. act on human steer '
      + 'when present and say how in thinking. you author all hooks and '
      + 'outputs; no default behavior exists. every hook MUST carry output '
      + 'tag, plain statement, effect, evidence, thinking excerpt: missing '
      + 'fields are contract violations (pause, then block). contractNotices '
      + 'in payload name violations to fix by recommitting the hook complete.';
    const user = JSON.stringify({
      charter, humanSteer: steer.slice(0, 10), callbackPayload: payload,
    });
    const attempts = [
      { url: this.config.harnessUrl, token: this.config.harnessToken, route: '343-harness-api', model: this.config.model },
      ...(this.config.fallbackUrl && this.config.fallbackUrl !== this.config.harnessUrl
        ? [{ url: this.config.fallbackUrl, token: this.config.fallbackToken, route: '343-harness-loopback-fallback', model: this.config.model }]
        : []),
    ];
    // pinned provider family may have no eligible pool entry
    // (cooldown/key): retry autopick so a responding model drives,
    // labeled in decision. auth refusal never falls back.
    let modelFallbackUsed = false;
    let res; let body; let usedRoute; let primaryError = null;
    for (const attempt of attempts) {
      try {
        res = await this.fetchFn(`${attempt.url}/v1/chat/completions`, {
          method: 'POST',
          signal: AbortSignal.timeout(this.config.budget.timeoutMs),
          headers: {
            'content-type': 'application/json',
            'x-harness-client': 'corebump-reactive-operator',
            'x-harness-user': principal.display ?? 'oz',
            'x-harness-routing': 'cloud-first',
            ...(attempt.token ? { authorization: `Bearer ${attempt.token}` } : {}),
          },
          body: JSON.stringify({
            model: attempt.model,
            messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
            max_tokens: this.config.budget.maxTokensPerCall, temperature: 0.2,
          }),
        });
      } catch (e) {
        primaryError = `343 harness unavailable at ${attempt.url}: ${e.message}`;
        continue;
      }
      body = await res.json().catch(() => ({}));
      if (res.ok) { usedRoute = attempt.route; break; }
      const rawMsg = String(body?.error?.message ?? res.status);
      primaryError = `343 harness refused operator call: ${rawMsg.split('[')[0].trim().slice(0, 200)}`;
      // auth/scope refusal is config truth, never masked by fallback
      if (res.status === 401 || res.status === 403) break;
      if (!modelFallbackUsed && attempt.model !== 'auto'
        && /not pinned|no eligible|pool|cooldown|inference failed/i.test(rawMsg)) {
        modelFallbackUsed = true;
        attempts.splice(attempts.indexOf(attempt) + 1, 0,
          { ...attempt, model: 'auto', route: `${attempt.route}+autopick` });
      }
    }
    if (!usedRoute) throw opError('harness-unavailable', primaryError, 503);
    const text = body.choices?.[0]?.message?.content ?? '';
    return {
      kind: 'corebump.reactive-operator-decision', route: usedRoute,
      fallbackUsed: usedRoute !== '343-harness-api',
      modelFallbackUsed,
      model: body.model ?? this.config.model,
      provider: res.headers?.get?.('x-harness-provider') ?? null,
      usage: body.usage ?? null, budget,
      steerActedOn: steer.length > 0,
      actions: parseOperatorReply(text),
    };
  }
}

export async function handleOperatorRoute(operator, auth, request, response, url) {
  if (!url.pathname.startsWith('/api/reactive/operator')) return false;
  const json = (status, body) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body)); return true;
  };
  if (request.method === 'GET') return json(200, operator.status());
  if (request.method !== 'POST') return json(405, { error: 'method-not-allowed' });
  let raw = '';
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 65536) return json(413, { error: 'payload-too-large' });
  }
  let body;
  try { body = JSON.parse(raw || '{}'); } catch { return json(400, { error: 'bad-json' }); }
  try {
    const decision = await operator.decide(auth.principalFor(request), body);
    return json(200, decision);
  } catch (e) {
    return json(e.status ?? 500, { error: e.code ?? 'operator-error', detail: e.message });
  }
}
