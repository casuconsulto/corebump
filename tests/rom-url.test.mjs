import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRomPlayPath, resolveRomUrlId, romPlayPath, romSlug, romUrlId } from '../src/rom-url.js';

const HASH = 'abcdef0123456789'.repeat(4);

test('rom url id slug + hash12 stable', () => {
  assert.equal(romSlug('Pokemon - Gold Version (USA).gbc'), 'pokemon-gold-version-usa');
  assert.equal(romUrlId('Pokemon - Gold Version (USA).gbc', HASH), 'pokemon-gold-version-usa-abcdef012345');
  assert.equal(romPlayPath('fixture.ch8', HASH), '/play/fixture-abcdef012345');
  assert.throws(() => romUrlId('x.gb', 'nope'), /rom-url-bad-hash/);
});

test('parse play path, bare hash, non-play null', () => {
  assert.deepEqual(parseRomPlayPath('/play/fixture-abcdef012345'),
    { id: 'fixture-abcdef012345', hashPrefix: 'abcdef012345' });
  assert.equal(parseRomPlayPath('/play/abcdef012345').hashPrefix, 'abcdef012345');
  assert.equal(parseRomPlayPath('/'), null);
  assert.equal(parseRomPlayPath('/play/'), null);
  assert.equal(parseRomPlayPath('/api/library/catalog'), null);
});

test('resolve entry, missing named, ambiguous named', () => {
  const entries = [{ hash: HASH, name: 'a.gb' }];
  assert.equal(resolveRomUrlId(parseRomPlayPath('/play/a-abcdef012345'), entries).entry.name, 'a.gb');
  assert.match(resolveRomUrlId(parseRomPlayPath('/play/a-000000000000'), entries).reason, /rom-url-not-found/);
  assert.match(resolveRomUrlId(parseRomPlayPath('/play/nohash'), entries).reason, /rom-url-malformed/);
  const dup = [{ hash: HASH }, { hash: `abcdef012345${'f'.repeat(52)}` }];
  assert.match(resolveRomUrlId(parseRomPlayPath('/play/a-abcdef012345'), dup).reason, /rom-url-ambiguous/);
});
