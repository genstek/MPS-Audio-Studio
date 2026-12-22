import { expect, test } from 'vitest';
import { defaultChain, editBand } from '../../src/dsp/chain-params.js';
import { modulesBetween } from '../../src/useChainSettings.js';

// #111: one history for the whole chain; the Undo button names the module its next step belongs to.
test('names the modules that differ between two states of the chain, in signal order', () => {
  const base = defaultChain();
  expect(modulesBetween(base, structuredClone(base))).toEqual([]);
  expect(modulesBetween(base, editBand(base, 'left', 3, { gain: 2 }))).toEqual(['EQ']);
  expect(modulesBetween(base, { ...base, compressor: { ...base.compressor, ratio: 9 } })).toEqual(['Dynamics']);
  expect(modulesBetween(base, { ...base, limiter: { ...base.limiter, ceiling: -3 }, eq: { ...base.eq, enabled: !base.eq.enabled } })).toEqual(['EQ', 'Limiter']);
  expect(modulesBetween(undefined, base)).toEqual([]);
});
