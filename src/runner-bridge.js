// runner bridge: local atlas runner custody model.
//
// the runner lives on the user's machine and is the only side that
// ever holds rom bytes. an llm (or any client) sends scenario
// suites, differential scripts, and label proposals in; observation
// diffs, verdicts, verification evidence, and atlas entries come
// out. rom identity crosses the wire as a hash pin only. state
// crosses as labeled snapshot ids resolved locally, never as bytes.
//
// custody is enforced in the protocol, not by convention:
// assertCustodyClean rejects any message (either direction)
// carrying rom/state/memory byte payloads, in any nested position,
// under the known payload key names or as a long base64 blob. the
// one labeled exception is a snapshot id: { snapshotId } naming
// state the runner holds locally.
//
// session flow: open (core id + rom hash pin) -> run-suite /
// differential / snapshot -> propose-label (lands unverified,
// llm-label provenance, proposal-only) -> verify (observe + poke
// executed locally against the real machine) -> export (atlas
// entries + evidence; importable into the layer stack, where the
// unverified -> verified path still gates bundled).

import {
  createAtlasLayer,
  differentialWatch,
  ingestAtlasClaim,
  promoteAtlasEntry,
  resolveAtlasLayers,
  verifyAtlasEntry,
} from './atlas-layers.js';
import { sha256Hex } from './hash.js';
import { Runtime, runtimeAssemblyForCore } from './runtime.js';
import { normalizeScenario, parseScenarioPlain, runScenario } from './scenario.js';

export const RUNNER_BRIDGE_API_VERSION = 1;

function runnerError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// payload keys that may never cross the bridge, at any depth.
const FORBIDDEN_PAYLOAD_KEYS = new Set([
  'romBytes', 'rom', 'stateBytes', 'snapshotBytes', 'memoryBytes',
  'memory', 'state', 'persistentBytes', 'initialPersistentBytes',
  'videoFrame', 'audioSamples',
]);

// a long base64 run is a byte payload wearing a string costume.
// hashes (64 hex), ids, labels, and plain-language suites stay
// legal; suites are text with spaces/newlines, not base64 runs.
const BASE64_BLOB = /[A-Za-z0-9+/]{256,}={0,2}/;

export function assertCustodyClean(message, direction = 'message') {
  const walk = (value, path) => {
    if (value === null || value === undefined) return;
    if (typeof value === 'string') {
      if (BASE64_BLOB.test(value)) {
        throw runnerError(
          'custody-violation',
          `${direction} carries a base64 byte payload at ${path}; rom/state bytes never cross the runner bridge`,
        );
      }
      return;
    }
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
      throw runnerError(
        'custody-violation',
        `${direction} carries raw bytes at ${path}; rom/state bytes never cross the runner bridge`,
      );
    }
    if (Array.isArray(value)) {
      // a long array of byte-valued numbers is a payload too.
      if (value.length > 512 && value.every((item) => Number.isInteger(item) && item >= 0 && item <= 255)) {
        throw runnerError(
          'custody-violation',
          `${direction} carries a byte array at ${path}; rom/state bytes never cross the runner bridge`,
        );
      }
      value.forEach((item, index) => walk(item, `${path}[${index}]`));
      return;
    }
    if (typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (FORBIDDEN_PAYLOAD_KEYS.has(key) && child !== null && child !== undefined) {
          throw runnerError(
            'custody-violation',
            `${direction} carries forbidden payload key "${key}" at ${path}; rom/state bytes never cross the runner bridge (snapshot ids are the labeled exception)`,
          );
        }
        walk(child, `${path}.${key}`);
      }
    }
  };
  walk(message, direction);
  return message;
}

// strip anything byte-shaped from a verdict before it crosses:
// replay carries the session header + event log (initial persistent
// bytes can ride there), observations carry semantic values only.
function custodyCleanVerdict(verdict) {
  const { replay, ...rest } = verdict;
  return {
    ...rest,
    replay: {
      kind: 'corebump.runner-replay-reference',
      note: 'replay stays runner-local; re-run the suite to reproduce bit-exactly',
      finalStateHash: verdict.finalStateHash,
      quantaRun: verdict.quantaRun,
    },
  };
}

export class AtlasRunner {
  // romBytes are constructor-local: they enter here, on the user's
  // machine, and no method returns them.
  constructor({ coreId, romBytes }) {
    if (!romBytes || romBytes.length === 0) {
      throw runnerError('bad-runner', 'runner needs rom bytes loaded locally');
    }
    this.coreId = coreId;
    this.romBytes = Uint8Array.from(romBytes);
    this.romHash = sha256Hex(this.romBytes);
    this.opened = false;
    this.entries = new Map(); // canonical id -> entry (unverified at birth)
    this.evidence = new Map(); // canonical id -> verification evidence
    this.snapshots = new Map(); // snapshot id -> snapshot (runner-local)
    this.snapshotCounter = 0;
    // validate the media loads on this core before any session.
    const probe = this.makeRuntime();
    probe.loadMedia(this.romBytes);
  }

  makeRuntime() {
    return new Runtime(runtimeAssemblyForCore(this.coreId));
  }

  resolvedAtlas() {
    const layer = createAtlasLayer({
      tier: 'registry',
      id: 'corebump.atlas.runner-session',
      romHash: this.romHash,
      entries: [...this.entries.values()],
    });
    return resolveAtlasLayers([layer]);
  }

  // one protocol message in, one custody-clean reply out.
  handle(message) {
    assertCustodyClean(message, 'request');
    if (!message || typeof message.type !== 'string') {
      throw runnerError('bad-message', 'runner message needs a type');
    }
    let reply;
    switch (message.type) {
      case 'open': reply = this.open(message); break;
      case 'run-suite': reply = this.runSuite(message); break;
      case 'differential': reply = this.differential(message); break;
      case 'snapshot': reply = this.snapshot(message); break;
      case 'propose-label': reply = this.proposeLabel(message); break;
      case 'verify': reply = this.verify(message); break;
      case 'export': reply = this.exportPack(); break;
      case 'close': reply = this.close(); break;
      default:
        throw runnerError('bad-message', `unknown runner message type: ${message.type}`);
    }
    return assertCustodyClean(reply, 'reply');
  }

  requireOpen() {
    if (!this.opened) {
      throw runnerError('not-open', 'runner session not open; send open with core id + rom hash pin first');
    }
  }

  open({ coreId, romHash }) {
    if (coreId !== this.coreId) {
      throw runnerError('core-mismatch', `runner holds core ${this.coreId}, session asked ${coreId}`);
    }
    if (romHash !== this.romHash) {
      throw runnerError('rom-mismatch', 'rom hash pin does not match the rom loaded in the runner');
    }
    this.opened = true;
    return {
      type: 'opened',
      version: RUNNER_BRIDGE_API_VERSION,
      coreId: this.coreId,
      romHash: this.romHash,
      custody: 'rom bytes stay in the runner; suites in, observations/verdicts/maps out',
    };
  }

  close() {
    this.opened = false;
    return { type: 'closed', coreId: this.coreId, romHash: this.romHash };
  }

  runSuite({ suite, suitePlain }) {
    this.requireOpen();
    const ast = suitePlain ? parseScenarioPlain(suitePlain) : normalizeScenario(suite);
    if (ast.apparatus.coreId !== this.coreId) {
      throw runnerError('core-mismatch', `suite apparatus core ${ast.apparatus.coreId} != runner core ${this.coreId}`);
    }
    if (ast.apparatus.romHash && ast.apparatus.romHash !== this.romHash) {
      throw runnerError('rom-mismatch', 'suite rom hash pin does not match the runner rom');
    }
    const seedSnapshots = {};
    if (ast.apparatus.seedSnapshot) {
      const snapshot = this.snapshots.get(ast.apparatus.seedSnapshot.id);
      if (!snapshot) {
        throw runnerError('unknown-snapshot-id', `snapshot id not held by runner: ${ast.apparatus.seedSnapshot.id}`);
      }
      seedSnapshots[ast.apparatus.seedSnapshot.id] = snapshot;
    }
    const verdict = runScenario(ast, {
      romBytes: this.romBytes,
      atlas: this.resolvedAtlas(),
      seedSnapshots,
    });
    return { type: 'verdict', verdict: custodyCleanVerdict(verdict) };
  }

  differential({ baselineScript = [], variantScript = [] }) {
    this.requireOpen();
    const result = differentialWatch({
      makeRuntime: () => this.makeRuntime(),
      romBytes: this.romBytes,
      baselineScript,
      variantScript,
    });
    return { type: 'differential-result', ...result };
  }

  // run an input script locally, keep the snapshot here, return
  // only its labeled id + state hash.
  snapshot({ script = [], label = '' }) {
    this.requireOpen();
    const runtime = this.makeRuntime();
    runtime.loadMedia(this.romBytes);
    for (const frame of script) runtime.step(frame);
    this.snapshotCounter += 1;
    const snapshotId = `runner-snapshot-${this.snapshotCounter}`;
    this.snapshots.set(snapshotId, runtime.snapshot());
    return {
      type: 'snapshot-created',
      snapshotId,
      label,
      quantum: runtime.getState().quantumIndex,
      stateHash: runtime.stateHash(),
    };
  }

  proposeLabel({ entry }) {
    this.requireOpen();
    const claim = ingestAtlasClaim({
      source: 'llm-label',
      id: entry.id,
      label: entry.label,
      sourceDetail: entry.sourceDetail ?? 'runner bridge llm label proposal',
      machineAddress: entry.machineAddress ?? null,
      stateSchemaPath: entry.stateSchemaPath ?? null,
      type: entry.type ?? 'byte',
      claim: entry.claim ?? '',
      pokeable: entry.pokeable !== false,
    });
    this.entries.set(claim.id, claim);
    return { type: 'label-proposed', entry: claim };
  }

  verify({
    entryId,
    observeScript = [],
    expectedFinalValue = undefined,
    pokeSetupScript = [],
    pokeValue = undefined,
    pokeSettleScript = [],
  }) {
    this.requireOpen();
    const entry = this.entries.get(entryId);
    if (!entry) throw runnerError('unknown-entry', `no proposed entry in this session: ${entryId}`);
    const evidence = verifyAtlasEntry({
      makeRuntime: () => this.makeRuntime(),
      romBytes: this.romBytes,
      entry,
      observeScript,
      expectedFinalValue,
      pokeSetupScript,
      pokeValue,
      pokeSettleScript,
    });
    this.evidence.set(entryId, evidence);
    const promoted = promoteAtlasEntry(entry, evidence);
    this.entries.set(entryId, promoted);
    return { type: 'verification', entryId, evidence, status: promoted.verification.status };
  }

  exportPack() {
    this.requireOpen();
    return {
      type: 'atlas-export',
      pack: {
        kind: 'corebump.atlas-runner-export',
        version: RUNNER_BRIDGE_API_VERSION,
        coreId: this.coreId,
        romHash: this.romHash,
        entries: [...this.entries.values()],
        evidence: Object.fromEntries(this.evidence),
      },
    };
  }
}

// client side: llm-facing helper over any transport function
// (message -> reply). the client never sees rom bytes; open pins
// identity by hash, which the user reads off their own runner.
export function createRunnerClient(transport) {
  const send = async (message) => {
    assertCustodyClean(message, 'request');
    const reply = await transport(message);
    return assertCustodyClean(reply, 'reply');
  };
  return {
    open: (coreId, romHash) => send({ type: 'open', coreId, romHash }),
    runSuite: (suite) => send(
      typeof suite === 'string' ? { type: 'run-suite', suitePlain: suite } : { type: 'run-suite', suite },
    ),
    differential: (baselineScript, variantScript) => send({ type: 'differential', baselineScript, variantScript }),
    snapshot: (script, label) => send({ type: 'snapshot', script, label }),
    proposeLabel: (entry) => send({ type: 'propose-label', entry }),
    verify: (request) => send({ type: 'verify', ...request }),
    exportPack: () => send({ type: 'export' }),
    close: () => send({ type: 'close' }),
  };
}

// import an exported pack into the atlas layer stack. entries land
// in a registry layer at their earned status; bundled still gates
// on observe-and-poke at layer construction, so an unverified
// export cannot launder itself into the bundled snapshot.
export function importRunnerExport(pack, { tier = 'registry' } = {}) {
  if (pack?.kind !== 'corebump.atlas-runner-export') {
    throw runnerError('bad-export', 'not a corebump atlas runner export');
  }
  return createAtlasLayer({
    tier,
    id: 'corebump.atlas.runner-export',
    romHash: pack.romHash,
    entries: pack.entries,
  });
}
