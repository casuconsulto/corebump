// registry (slice 5): listing immediate labeled unreviewed, llm
// triage behind the listing flags only and never approves,
// deterministic heuristics + llm high-severity flags hold for manual
// review, human decides, no queue delay (oz, 2027-01-01).
//
// this is the registry logic, not a hosted canonical registry:
// hosting/canonical flip is oz's gate. the same class runs locally,
// in a preview instance, or behind a future hosted endpoint; every
// transition lands in the governance decision log.
//
// submission shape (manifest fields bundle, ratified 2027-01-01):
// { id, kind, version, contentHash, permissions: {declared},
//   networkHosts, apiPins, provenance: {regime}, license, accuracy? }

import { DecisionLog } from './governance.js';
import { checkApiPins } from './library.js';
import { validatePermissionDeclaration } from './sandbox.js';

export const REGISTRY_API_VERSION = 1;
export const LISTING_STATES = Object.freeze(['unreviewed', 'held', 'approved', 'rejected']);
export const PROVENANCE_REGIMES = Object.freeze([
  'two-team', 'self-attested', 'reviewed', 'undisclosed',
]);

// scary permission combinations: deterministic heuristics, evaluated
// before listing. a hit holds the submission for manual review; it
// is not a rejection and not a queue — the hold names its reason.
export const SCARY_PERMISSION_COMBOS = Object.freeze([
  Object.freeze({ permissions: ['rom.export', 'network'], reason: 'rom.export + network can exfiltrate roms to a declared host' }),
  Object.freeze({ permissions: ['memory.write', 'network'], reason: 'memory.write + network can take remote control of the machine' }),
  Object.freeze({ permissions: ['rom.export', 'files.save'], reason: 'rom.export + files.save can write rom bytes to disk' }),
  Object.freeze({ permissions: ['input.inject', 'network'], reason: 'input.inject + network can drive the machine remotely' }),
]);

function registryError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function heuristicFlags(submission, previous = null) {
  const flags = [];
  const declared = submission.permissions?.declared ?? [];
  for (const combo of SCARY_PERMISSION_COMBOS) {
    if (combo.permissions.every((permission) => declared.includes(permission))) {
      flags.push({ source: 'heuristic', severity: 'high', reason: combo.reason });
    }
  }
  if (previous) {
    const before = new Set(previous.permissions?.declared ?? []);
    const added = declared.filter((permission) => !before.has(permission));
    if (added.length > 0) {
      flags.push({
        source: 'heuristic',
        severity: 'high',
        reason: `permission escalation on update: adds ${added.join(', ')} over v${previous.version}`,
      });
    }
  }
  if (!submission.license) {
    flags.push({ source: 'heuristic', severity: 'medium', reason: 'no license declared' });
  }
  if (submission.kind === 'core' && !PROVENANCE_REGIMES.includes(submission.provenance?.regime)) {
    flags.push({
      source: 'heuristic',
      severity: 'high',
      reason: `core provenance regime missing/unknown: ${submission.provenance?.regime ?? 'none'} (label it, undisclosed included)`,
    });
  }
  return flags;
}

export class PluginRegistry {
  // triage: optional async/sync fn(submission) -> flags[]
  //   flag: { severity: 'low'|'medium'|'high', reason }
  // triage output is flags only; any approval-shaped field in its
  // return is ignored and recorded, never acted on.
  constructor({ triage = null, decisionLog = new DecisionLog() } = {}) {
    this.triage = triage;
    this.log = decisionLog;
    this.listings = new Map(); // `${id}@${version}` -> listing
  }

  key(id, version) { return `${id}@${version}`; }

  latest(id) {
    const versions = [...this.listings.values()].filter((listing) => listing.id === id);
    return versions.length ? versions[versions.length - 1] : null;
  }

  get(id, version) {
    return this.listings.get(this.key(id, version)) ?? null;
  }

  // listed = visible in the registry. unreviewed and approved list;
  // held and rejected do not.
  listed() {
    return [...this.listings.values()]
      .filter((listing) => listing.state === 'unreviewed' || listing.state === 'approved')
      .map((listing) => this.publicView(listing));
  }

  publicView(listing) {
    return {
      id: listing.id,
      kind: listing.kind,
      version: listing.version,
      state: listing.state,
      label: listing.state === 'unreviewed' ? 'unreviewed' : listing.state,
      permissions: [...listing.submission.permissions.declared],
      provenanceRegime: listing.submission.provenance?.regime ?? null,
      flags: listing.flags.map((flag) => ({ ...flag })),
    };
  }

  submit(submission) {
    if (!submission?.id || !submission?.kind || submission?.version === undefined) {
      throw registryError('bad-submission', 'submission needs id, kind, version');
    }
    if (this.get(submission.id, submission.version)) {
      throw registryError('duplicate-submission', `${submission.id}@${submission.version} already submitted; versions are immutable`);
    }
    // declaration validity is a hard gate (not moderation): unknown
    // permission, network without hosts, api pin below floor/mismatch
    // refuse the submission itself, by name.
    validatePermissionDeclaration(
      submission.permissions?.declared ?? [],
      submission.networkHosts ?? [],
    );
    checkApiPins(submission.apiPins ?? {});

    const previous = this.latest(submission.id);
    const flags = heuristicFlags(submission, previous?.submission ?? null);
    const held = flags.some((flag) => flag.severity === 'high');
    const listing = {
      id: submission.id,
      kind: submission.kind,
      version: submission.version,
      submission: JSON.parse(JSON.stringify(submission)),
      state: held ? 'held' : 'unreviewed',
      flags,
      triageRun: false,
    };
    this.listings.set(this.key(listing.id, listing.version), listing);
    this.log.record({
      kind: 'registry-listing',
      subject: this.key(listing.id, listing.version),
      decision: held ? 'held-for-manual-review' : 'listed-unreviewed',
      actor: 'registry-rules',
      rule: 'listing.immediate-unreviewed',
      note: flags.map((flag) => `${flag.severity}: ${flag.reason}`).join('; ') || null,
    });
    return this.publicView(listing);
  }

  // llm triage runs behind the listing. flags append; a high-severity
  // flag holds a listed item for manual review. triage can never
  // approve, release a hold, or reject — those are human decisions,
  // and an approval-shaped triage return is recorded as ignored.
  async runTriage(id, version) {
    const listing = this.get(id, version);
    if (!listing) throw registryError('unknown-listing', `no listing ${id}@${version}`);
    if (!this.triage) {
      throw registryError('no-triage-configured', 'registry has no llm triage configured; listing stands unreviewed');
    }
    const result = await this.triage(JSON.parse(JSON.stringify(listing.submission)));
    const flags = (Array.isArray(result) ? result : result?.flags ?? [])
      .map((flag) => ({ source: 'llm-triage', severity: flag.severity, reason: flag.reason }));
    for (const flag of flags) {
      if (!['low', 'medium', 'high'].includes(flag.severity) || !flag.reason) {
        throw registryError('bad-triage-flag', `triage flag needs severity + reason: ${JSON.stringify(flag)}`);
      }
    }
    listing.flags.push(...flags);
    listing.triageRun = true;
    const attemptedApproval = Boolean(
      result && !Array.isArray(result) && (result.approve || result.decision === 'approved'),
    );
    const high = flags.some((flag) => flag.severity === 'high');
    if (high && listing.state === 'unreviewed') listing.state = 'held';
    this.log.record({
      kind: 'registry-triage',
      subject: this.key(id, version),
      decision: high ? 'held-for-manual-review' : 'flags-recorded',
      actor: 'llm-triage',
      rule: 'triage.flags-only',
      note: [
        flags.map((flag) => `${flag.severity}: ${flag.reason}`).join('; ') || 'no flags',
        attemptedApproval ? 'triage attempted approval; ignored (flags only)' : null,
      ].filter(Boolean).join('; '),
    });
    return this.publicView(listing);
  }

  // human decides: approve (reviewed listing), reject, hold, or
  // release a hold back to unreviewed. actor must be a named human;
  // 'llm-triage' and 'registry-rules' cannot decide.
  decide(id, version, { actor, decision, note = null }) {
    const listing = this.get(id, version);
    if (!listing) throw registryError('unknown-listing', `no listing ${id}@${version}`);
    if (!actor || actor === 'llm-triage' || actor === 'registry-rules') {
      throw registryError('human-decision-required', `registry decisions are human; ${actor ?? 'anonymous'} cannot decide`);
    }
    const transitions = {
      approve: 'approved',
      reject: 'rejected',
      hold: 'held',
      release: 'unreviewed',
    };
    if (!transitions[decision]) {
      throw registryError('bad-decision', `unknown registry decision: ${decision}`);
    }
    listing.state = transitions[decision];
    this.log.record({
      kind: 'registry-decision',
      subject: this.key(id, version),
      decision,
      actor,
      rule: 'triage.flags-only',
      note,
    });
    return this.publicView(listing);
  }
}
