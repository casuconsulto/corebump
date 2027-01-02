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

// custody amendment (oz, 2027-01-01): analysis crosses as a
// structured report, not bytes. two fallthroughs, both explicit
// and logged: script-to-bytes (the client sends a script, the
// runner executes it locally against the rom, only capped results
// return) and bytes-to-client (named range + reason, per-request
// cap, session budget, whole-rom refused). default is still no
// bytes; unrequested bytes are refused exactly as before.

import { createContext, runInContext } from 'node:vm';

import { analyzeRom } from './analyzer.js';
import {
  createAtlasLayer,
  differentialWatch,
  ingestAtlasClaim,
  promoteAtlasEntry,
  resolveAtlasLayers,
  verifyAtlasEntry,
} from './atlas-layers.js';
import { readAtlasEntryLive } from './atlas.js';
import { sha256Hex } from './hash.js';
import { Runtime, runtimeAssemblyForCore } from './runtime.js';
import { normalizeScenario, parseScenarioPlain, runScenario } from './scenario.js';

export const RUNNER_BRIDGE_API_VERSION = 2;

// custody fallthrough caps (oz amendment): targeted ranges are
// debugging, bulk is distribution. the numbers are the line.
export const BYTES_PER_REQUEST_CAP = 4096;
export const BYTES_SESSION_BUDGET = 65536;
export const SCRIPT_OUTPUT_CAP = 65536;
export const SCRIPT_TIMEOUT_MS = 2000;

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

export function assertCustodyClean(message, direction = 'message', options = {}) {
  const walk = (value, path, key = null) => {
    if (value === null || value === undefined) return;
    if (typeof value === 'string') {
      // a run-script body is code travelling in, not a byte payload
      // travelling out; it is exempt from the base64 scan and its
      // output is scanned instead.
      if (options.allowScript && key === 'script') return;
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
      // a long array of byte-valued numbers is a payload too. the
      // one exception is a granted bytes reply: explicit request,
      // capped range, logged — see requestBytes.
      const granted = options.allowGrantedBytes && path === `${direction}.bytes`;
      if (!granted && value.length > 512 && value.every((item) => Number.isInteger(item) && item >= 0 && item <= 255)) {
        throw runnerError(
          'custody-violation',
          `${direction} carries a byte array at ${path}; rom/state bytes never cross the runner bridge unrequested`,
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
        walk(child, `${path}.${key}`, key);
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
  constructor({ coreId, romBytes, persistentBytes = undefined }) {
    if (!romBytes || romBytes.length === 0) {
      throw runnerError('bad-runner', 'runner needs rom bytes loaded locally');
    }
    this.coreId = coreId;
    this.romBytes = Uint8Array.from(romBytes);
    // holder-local save bytes, same custody as the rom: they seed
    // every fresh runtime (pokemon checkpoints live in the save)
    // and no protocol message returns them.
    this.persistentBytes = persistentBytes ? Uint8Array.from(persistentBytes) : undefined;
    this.pack = null; // candidate pack metadata {id, generation, titles}
    this.romHash = sha256Hex(this.romBytes);
    this.opened = false;
    this.entries = new Map(); // canonical id -> entry (unverified at birth)
    this.evidence = new Map(); // canonical id -> verification evidence
    this.snapshots = new Map(); // snapshot id -> snapshot (runner-local)
    this.snapshotCounter = 0;
    this.custodyLog = []; // analyze / run-script / request-bytes, in order
    this.bytesGrantedTotal = 0;
    // validate the media loads on this core before any session.
    const probe = this.makeRuntime();
    probe.loadMedia(this.romBytes, { persistentBytes: this.persistentBytes });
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
    assertCustodyClean(message, 'request', { allowScript: message?.type === 'run-script' });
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
      case 'ingest-claims': reply = this.ingestClaims(message); break;
      case 'observe-entries': reply = this.observeEntries(message); break;
      case 'verify': reply = this.verify(message); break;
      case 'analyze': reply = this.analyze(); break;
      case 'run-script': reply = this.runScript(message); break;
      case 'request-bytes': reply = this.requestBytes(message); break;
      case 'export': reply = this.exportPack(); break;
      case 'close': reply = this.close(); break;
      default:
        throw runnerError('bad-message', `unknown runner message type: ${message.type}`);
    }
    return assertCustodyClean(reply, 'reply', {
      allowGrantedBytes: reply?.type === 'bytes-granted',
    });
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
      persistentBytes: this.persistentBytes,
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
      persistentBytes: this.persistentBytes,
    });
    return { type: 'differential-result', ...result };
  }

  // run an input script locally, keep the snapshot here, return
  // only its labeled id + state hash.
  snapshot({ script = [], label = '' }) {
    this.requireOpen();
    const runtime = this.makeRuntime();
    runtime.loadMedia(this.romBytes, { persistentBytes: this.persistentBytes });
    for (const frame of script) runtime.step(frame);
    this.snapshotCounter += 1;
    const snapshotId = `runner-snapshot-${this.snapshotCounter}`;
    this.snapshots.set(snapshotId, runtime.snapshot());
    return {
      type: 'snapshot-created',
      snapshotId,
      label,
      quantum: runtime.quantumIndex(),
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

  // candidate pack ingestion: claims from any provenance tier
  // land unverified exactly as ingestAtlasClaim makes them. pack
  // metadata rides the export; entries earn status only through
  // verify, locally.
  ingestClaims({ pack = null, claims = [] }) {
    this.requireOpen();
    if (pack) {
      this.pack = {
        id: pack.id ?? null,
        generation: pack.generation ?? null,
        titles: pack.titles ?? [],
      };
    }
    const landed = [];
    for (const claim of claims) {
      const entry = ingestAtlasClaim({
        source: claim.sourceKind ?? claim.provenance?.sourceKind ?? 'llm-label',
        id: claim.id,
        ourLabel: claim.label,
        sourceLabel: claim.sourceLabel ?? claim.provenance?.detail?.sourceLabel ?? null,
        sourceDetail: claim.sourceDetail ?? claim.provenance?.source ?? 'runner bridge claim',
        machineAddress: claim.machineAddress ?? null,
        machineBank: claim.machineBank ?? null,
        stateSchemaPath: claim.stateSchemaPath ?? null,
        type: claim.type ?? 'byte',
        claim: claim.claim ?? '',
        aliases: claim.aliases ?? [],
        confidence: claim.confidence ?? claim.provenance?.detail?.confidence ?? null,
        pokeable: claim.pokeable !== false,
      });
      const withPlan = {
        ...entry,
        verification: {
          status: 'unverified',
          ...(claim.verification?.observe ? { observe: claim.verification.observe } : {}),
          ...(claim.verification?.poke ? { poke: claim.verification.poke } : {}),
          ...(claim.verification?.fidelity ? { fidelity: claim.verification.fidelity } : {}),
        },
      };
      this.entries.set(withPlan.id, withPlan);
      landed.push(withPlan);
    }
    return { type: 'claims-ingested', pack: this.pack, entries: landed };
  }

  // probe + observe: run an input script locally from the save
  // seed, report candidate values and their transitions. values
  // and transitions cross; state does not.
  observeEntries({ script = [], entryIds = null }) {
    this.requireOpen();
    const entries = entryIds
      ? entryIds.map((id) => {
        const entry = this.entries.get(id);
        if (!entry) throw runnerError('unknown-entry', `no proposed entry in this session: ${id}`);
        return entry;
      })
      : [...this.entries.values()];
    const runtime = this.makeRuntime();
    runtime.loadMedia(this.romBytes, { persistentBytes: this.persistentBytes });
    const tracks = new Map(entries.map((entry) => [entry.id, {
      entry,
      transitions: [readAtlasEntryLive(runtime, entry).stateSchemaValue],
    }]));
    for (const frame of script) {
      runtime.step(frame);
      for (const track of tracks.values()) {
        const value = readAtlasEntryLive(runtime, track.entry).stateSchemaValue;
        if (value !== track.transitions[track.transitions.length - 1]) {
          track.transitions.push(value);
        }
      }
    }
    return {
      type: 'observation',
      quantum: runtime.quantumIndex(),
      stateHash: runtime.stateHash(),
      values: [...tracks.values()].map(({ entry, transitions }) => {
        const live = readAtlasEntryLive(runtime, entry);
        return {
          id: entry.id,
          label: entry.label,
          value: live.stateSchemaValue,
          machineValue: live.machineValue,
          pointersAgree: live.machineValue === live.stateSchemaValue,
          transitions,
          status: entry.verification.status,
        };
      }),
    };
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
      persistentBytes: this.persistentBytes,
    });
    this.evidence.set(entryId, evidence);
    const promoted = promoteAtlasEntry(entry, evidence);
    this.entries.set(entryId, promoted);
    return { type: 'verification', entryId, evidence, status: promoted.verification.status };
  }

  // static analysis: the structured report crosses, bytes do not.
  analyze() {
    this.requireOpen();
    const report = analyzeRom(this.coreId, this.romBytes);
    this.custodyLog.push({ kind: 'analyze', coreId: this.coreId, romHash: this.romHash });
    return { type: 'analyzer-report', report };
  }

  // script-to-bytes: the client's script executes here, against
  // the rom, and only its capped, scanned result returns. the
  // script is a function body; `rom` (Uint8Array copy), `report`
  // (analyzer report, when the core has one), and `log(...)` are
  // bound. no fs/network/process/require globals are bound.
  // honest limit: node vm in-process is a convenience boundary,
  // not a security boundary against a hostile script; the pairing
  // token is who may ask, the output cap + scan is what may leave.
  runScript({ script, reason = '' }) {
    this.requireOpen();
    if (typeof script !== 'string' || script.trim() === '') {
      throw runnerError('bad-script', 'run-script needs a non-empty script body');
    }
    let report = null;
    try {
      report = analyzeRom(this.coreId, this.romBytes);
    } catch {
      report = null; // core without analyzer: script still runs
    }
    const logLines = [];
    const context = createContext({
      rom: Uint8Array.from(this.romBytes),
      report,
      log: (...args) => {
        if (logLines.length < 64) logLines.push(args.map(String).join(' ').slice(0, 512));
      },
    });
    let result;
    try {
      result = runInContext(
        `(function () { 'use strict';\n${script}\n})()`,
        context,
        { timeout: SCRIPT_TIMEOUT_MS },
      );
    } catch (error) {
      this.custodyLog.push({ kind: 'run-script', reason, outcome: `error: ${error.message}` });
      throw runnerError('script-error', `script failed locally: ${error.message}`);
    }
    const serialized = JSON.stringify(result ?? null);
    if (serialized.length > SCRIPT_OUTPUT_CAP) {
      this.custodyLog.push({ kind: 'run-script', reason, outcome: 'refused: output over cap' });
      throw runnerError(
        'custody-violation',
        `script result is ${serialized.length} bytes serialized, over the ${SCRIPT_OUTPUT_CAP} cap; bulk bytes do not leave through script results`,
      );
    }
    // encoding scan: base64 blobs and byte arrays in the result
    // are smuggling, whatever the script intended.
    assertCustodyClean({ result: result ?? null }, 'script-result');
    this.custodyLog.push({
      kind: 'run-script', reason, outcome: 'ok', resultBytes: serialized.length,
    });
    return { type: 'script-result', result: result ?? null, log: logLines };
  }

  // bytes-to-client fallthrough: explicit named range + reason,
  // per-request cap, session budget, whole-rom refused, logged.
  requestBytes({ offset, length, reason }) {
    this.requireOpen();
    if (typeof reason !== 'string' || reason.trim() === '') {
      throw runnerError('bad-bytes-request', 'request-bytes needs a named reason');
    }
    if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length <= 0) {
      throw runnerError('bad-bytes-request', 'request-bytes needs integer offset >= 0 and length > 0');
    }
    if (length >= this.romBytes.length) {
      throw runnerError('custody-violation', 'whole-rom request refused; targeted ranges only');
    }
    if (length > BYTES_PER_REQUEST_CAP) {
      throw runnerError(
        'custody-violation',
        `request of ${length} bytes over per-request cap ${BYTES_PER_REQUEST_CAP}; ask for a targeted range or send a script`,
      );
    }
    if (offset + length > this.romBytes.length) {
      throw runnerError('bad-bytes-request', `range ${offset}+${length} past end of rom (${this.romBytes.length})`);
    }
    if (this.bytesGrantedTotal + length > BYTES_SESSION_BUDGET) {
      throw runnerError(
        'custody-violation',
        `session bytes budget ${BYTES_SESSION_BUDGET} exhausted (${this.bytesGrantedTotal} granted); send a script instead`,
      );
    }
    this.bytesGrantedTotal += length;
    const grant = {
      offset, length, reason,
      sessionGrantedTotal: this.bytesGrantedTotal,
      sessionBudget: BYTES_SESSION_BUDGET,
    };
    this.custodyLog.push({ kind: 'request-bytes', ...grant });
    return {
      type: 'bytes-granted',
      grant,
      bytes: [...this.romBytes.slice(offset, offset + length)],
    };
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
        pack: this.pack,
        entries: [...this.entries.values()],
        evidence: Object.fromEntries(this.evidence),
        custodyLog: this.custodyLog,
        bytesGrantedTotal: this.bytesGrantedTotal,
      },
    };
  }
}

// client side: llm-facing helper over any transport function
// (message -> reply). the client never sees rom bytes; open pins
// identity by hash, which the user reads off their own runner.
export function createRunnerClient(transport) {
  const send = async (message) => {
    assertCustodyClean(message, 'request', { allowScript: message?.type === 'run-script' });
    const reply = await transport(message);
    return assertCustodyClean(reply, 'reply', {
      allowGrantedBytes: reply?.type === 'bytes-granted',
    });
  };
  return {
    open: (coreId, romHash) => send({ type: 'open', coreId, romHash }),
    runSuite: (suite) => send(
      typeof suite === 'string' ? { type: 'run-suite', suitePlain: suite } : { type: 'run-suite', suite },
    ),
    differential: (baselineScript, variantScript) => send({ type: 'differential', baselineScript, variantScript }),
    snapshot: (script, label) => send({ type: 'snapshot', script, label }),
    proposeLabel: (entry) => send({ type: 'propose-label', entry }),
    ingestClaims: (pack, claims) => send({ type: 'ingest-claims', pack, claims }),
    observeEntries: (script = [], entryIds = null) => send({ type: 'observe-entries', script, entryIds }),
    verify: (request) => send({ type: 'verify', ...request }),
    analyze: () => send({ type: 'analyze' }),
    runScript: (script, reason = '') => send({ type: 'run-script', script, reason }),
    requestBytes: (offset, length, reason) => send({ type: 'request-bytes', offset, length, reason }),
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
