// observation language (slice 4): the byte-to-language bridge.
// llms and humans read semantic state — atlas names, labels, values,
// provenance, verification status — not bytes. bytes stay available
// on drill-down, explicitly requested and budgeted, never dumped by
// default. observations are budgeted (max entries, max chars) and
// truncation is labeled in the output, because a silent truncation
// reads as "nothing else changed" and that is a lie by omission.
//
// an observation is structured data plus a rendered text form; the
// text is what an llm consumes, the structure is what tests and the
// scenario harness assert on. diffs between observations report only
// what changed, in the same language.

import { readAtlasEntryLive, resolveStateSchemaPath } from './atlas.js';
import { base64ToBytes } from './hash.js';

export const OBSERVATION_API_VERSION = 1;

function observationError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// observe a runtime through a resolved atlas (resolveAtlasLayers
// result) plus optional machine state-schema paths. options:
// { points: [atlas id-or-alias | 'machine:<path>'], budget:
// { maxEntries, maxChars } }. with no points, every atlas entry is
// observed. values read through the state-schema pointer when the
// entry has one, else the machine address; pointer disagreement is
// surfaced, not hidden.
export function observeMachine(runtime, atlas, options = {}) {
  const state = runtime.getState();
  const points = options.points ?? atlas.entries.map((entry) => entry.id);
  const maxEntries = options.budget?.maxEntries ?? 64;
  const maxChars = options.budget?.maxChars ?? 4096;
  const values = [];
  for (const point of points) {
    if (typeof point === 'string' && point.startsWith('machine:')) {
      const path = point.slice('machine:'.length);
      values.push({
        id: point,
        label: path,
        value: resolveStateSchemaPath(state, path),
        source: 'machine',
      });
      continue;
    }
    const entry = atlas.get(point); // alias -> canonical, throws named
    const live = entry.machineAddress !== null && entry.stateSchemaPath
      ? readAtlasEntryLive(runtime, entry)
      : null;
    const value = entry.stateSchemaPath
      ? resolveStateSchemaPath(state, entry.stateSchemaPath)
      : state.memory
        ? base64ToBytes(state.memory)[entry.machineAddress]
        : null;
    values.push({
      id: entry.id,
      label: entry.label,
      value,
      source: 'atlas',
      layer: entry.layer,
      status: entry.verification.status,
      ...(live && live.machineValue !== live.stateSchemaValue
        ? { pointerDisagreement: { machineValue: live.machineValue, stateSchemaValue: live.stateSchemaValue } }
        : {}),
    });
  }
  const truncatedEntries = Math.max(0, values.length - maxEntries);
  const kept = values.slice(0, maxEntries);
  const observation = {
    kind: 'corebump.observation',
    version: OBSERVATION_API_VERSION,
    quantum: state.quantumIndex,
    stateHash: runtime.stateHash(),
    values: kept,
    truncatedEntries,
  };
  observation.text = renderObservation(observation, maxChars);
  return observation;
}

export function renderObservation(observation, maxChars = 4096) {
  const lines = [`q=${observation.quantum} hash=${observation.stateHash.slice(0, 12)}`];
  for (const entry of observation.values) {
    const tag = entry.source === 'atlas' ? ` [${entry.layer}, ${entry.status}]` : '';
    const disagreement = entry.pointerDisagreement
      ? ` (pointers disagree: machine=${entry.pointerDisagreement.machineValue} schema=${entry.pointerDisagreement.stateSchemaValue})`
      : '';
    lines.push(`${entry.id} (${entry.label}) = ${entry.value}${tag}${disagreement}`);
  }
  if (observation.truncatedEntries > 0) {
    lines.push(`... ${observation.truncatedEntries} more entries truncated by budget`);
  }
  let text = lines.join('\n');
  if (text.length > maxChars) {
    text = `${text.slice(0, maxChars)}\n... truncated by char budget (${maxChars})`;
  }
  return text;
}

// semantic diff: only what changed, same language. entries present
// in one observation and not the other are named as appeared/gone.
export function diffObservations(previous, current) {
  const before = new Map(previous.values.map((entry) => [entry.id, entry]));
  const after = new Map(current.values.map((entry) => [entry.id, entry]));
  const changes = [];
  for (const [id, entry] of after) {
    const old = before.get(id);
    if (!old) changes.push({ id, label: entry.label, from: null, to: entry.value, change: 'appeared' });
    else if (old.value !== entry.value) {
      changes.push({ id, label: entry.label, from: old.value, to: entry.value, change: 'changed' });
    }
  }
  for (const [id, entry] of before) {
    if (!after.has(id)) {
      changes.push({ id, label: entry.label, from: entry.value, to: null, change: 'gone' });
    }
  }
  const diff = {
    kind: 'corebump.observation-diff',
    version: OBSERVATION_API_VERSION,
    fromQuantum: previous.quantum,
    toQuantum: current.quantum,
    changes,
  };
  diff.text = renderObservationDiff(diff);
  return diff;
}

export function renderObservationDiff(diff) {
  const lines = [`q=${diff.fromQuantum} -> q=${diff.toQuantum}`];
  if (diff.changes.length === 0) lines.push('no semantic change');
  for (const change of diff.changes) {
    if (change.change === 'changed') lines.push(`${change.id} (${change.label}): ${change.from} -> ${change.to}`);
    else if (change.change === 'appeared') lines.push(`${change.id} (${change.label}): appeared = ${change.to}`);
    else lines.push(`${change.id} (${change.label}): gone (was ${change.from})`);
  }
  return lines.join('\n');
}

// drill-down: bytes, only when asked, budgeted. either a machine
// address range { address, length } or a state-schema path
// { statePath }. length is capped; asking past the cap truncates
// labeled rather than dumping memory into a language context.
export function drillDownBytes(runtime, request, options = {}) {
  const maxBytes = options.maxBytes ?? 256;
  const state = runtime.getState();
  if (request.statePath) {
    const value = resolveStateSchemaPath(state, request.statePath);
    return {
      kind: 'corebump.drill-down',
      statePath: request.statePath,
      value,
      text: `${request.statePath} = ${value}`,
    };
  }
  if (typeof request.address !== 'number') {
    throw observationError('bad-drill-down', 'drill-down needs { address, length } or { statePath }');
  }
  if (!state.memory) {
    throw observationError('bad-drill-down', 'this core state carries no memory region to drill into');
  }
  const memory = base64ToBytes(state.memory);
  const length = request.length ?? 16;
  const kept = Math.min(length, maxBytes, memory.length - request.address);
  if (kept <= 0) {
    throw observationError('bad-drill-down', `address ${request.address} is outside memory (${memory.length} bytes)`);
  }
  const bytes = [...memory.slice(request.address, request.address + kept)];
  const hex = bytes.map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
  return {
    kind: 'corebump.drill-down',
    address: request.address,
    bytes,
    truncated: kept < length,
    text: `memory[0x${request.address.toString(16)}..+${kept}] = ${hex}${kept < length ? ` (truncated by budget, asked ${length})` : ''}`,
  };
}
