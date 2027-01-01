// realtime factor measurement, shell path (oz 2027-01-01:
// sluggish/underruns on battery). quanta/sec through ToolSession
// (the shell's step path) vs each core's declared quantum hz.
// realtime factor > 1 keeps audio cushion full; headroom is what
// battery throttling eats. wall-clock tool, not a test assertion.
import { readFileSync } from 'node:fs';
import { CORE_REGISTRY } from '../src/cores.js';
import { DEFAULT_ASSEMBLY_PROFILE, runtimeAssemblyFromProfile } from '../src/assembly.js';
import { Runtime } from '../src/runtime.js';
import { ToolSession } from '../src/tools.js';

const FIXTURES = {
  '.ch8': 'fixtures/fixture.ch8',
  '.gb': 'fixtures/fixture.gb',
  '.gbc': 'fixtures/fixture.gbc',
  '.nes': 'fixtures/fixture.nes',
  '.sfc': 'fixtures/fixture.sfc',
  '.gba': 'fixtures/fixture.gba',
};

for (const descriptor of CORE_REGISTRY) {
  const path = FIXTURES[descriptor.mediaExtensions[0]];
  if (!path) continue;
  let bytes;
  try {
    bytes = readFileSync(new URL(`../${path}`, import.meta.url));
  } catch {
    console.log(`${descriptor.id}: fixture ${path} absent, skipped`);
    continue;
  }
  const runtime = new Runtime(
    runtimeAssemblyFromProfile(DEFAULT_ASSEMBLY_PROFILE, { coreId: descriptor.id }),
  );
  runtime.loadMedia(bytes);
  const session = new ToolSession(runtime);
  const inputs = {};
  for (const field of descriptor.inputManifest.fields) inputs[field] = 0;
  for (let index = 0; index < 30; index += 1) session.step(inputs);
  const quanta = 300;
  const start = performance.now();
  for (let index = 0; index < quanta; index += 1) {
    session.step(inputs);
    runtime.pickupPersistentStorage();
  }
  const elapsedMs = performance.now() - start;
  const targetHz = descriptor.declaration().quantum.hz;
  const quantaPerSecond = quanta / (elapsedMs / 1000);
  console.log(
    `${descriptor.id}: ${(elapsedMs / quanta).toFixed(2)} ms/quantum shell-path, `
    + `${quantaPerSecond.toFixed(1)} quanta/s vs target ${targetHz.toFixed(1)}, `
    + `realtime factor ${(quantaPerSecond / targetHz).toFixed(2)}x`,
  );
}
