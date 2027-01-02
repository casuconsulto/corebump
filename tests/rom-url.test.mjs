import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRomPlayPath, resolveRomUrlId, romPlayPath, romSlug, romUrlId } from '../src/rom-url.js';

const HASH = 'abcdef0123456789'.repeat(4);

test('rom url id is hash12 only (oz 2027-01-01)', () => {
  assert.equal(romSlug('Pokemon - Gold Version (USA).gbc'), 'pokemon-gold-version-usa');
  assert.equal(romUrlId(HASH), 'abcdef012345');
  assert.equal(romPlayPath(HASH), '/play/abcdef012345');
  assert.throws(() => romUrlId('nope'), /rom-url-bad-hash/);
});

test('parse canonical hash12, legacy slug-hash12 compat, non-play null', () => {
  assert.deepEqual(parseRomPlayPath('/play/abcdef012345'),
    { id: 'abcdef012345', hashPrefix: 'abcdef012345', canonical: true });
  assert.deepEqual(parseRomPlayPath('/play/fixture-abcdef012345'),
    { id: 'fixture-abcdef012345', hashPrefix: 'abcdef012345', canonical: false });
  assert.equal(parseRomPlayPath('/'), null);
  assert.equal(parseRomPlayPath('/play/'), null);
  assert.equal(parseRomPlayPath('/api/library/catalog'), null);
});

test('resolve entry by hash12 and legacy slug, missing/ambiguous named', () => {
  const entries = [{ id: 'abcdef012345', hash: HASH, name: 'a.gb' }];
  assert.equal(resolveRomUrlId(parseRomPlayPath('/play/abcdef012345'), entries).entry.name, 'a.gb');
  assert.equal(resolveRomUrlId(parseRomPlayPath('/play/a-abcdef012345'), entries).entry.name, 'a.gb');
  assert.match(resolveRomUrlId(parseRomPlayPath('/play/000000000000'), entries).reason, /rom-url-not-found/);
  assert.match(resolveRomUrlId(parseRomPlayPath('/play/nohash'), entries).reason, /rom-url-malformed/);
  const dup = [{ hash: HASH }, { hash: `abcdef012345${'f'.repeat(52)}` }];
  assert.match(resolveRomUrlId(parseRomPlayPath('/play/abcdef012345'), dup).reason, /rom-url-ambiguous/);
});
