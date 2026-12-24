import { expect, test } from 'vitest';
import { defaultChain, editBand } from '../../src/dsp/chain-params.js';
import { defaultAutomation } from '../../src/dsp/stem-automation.js';
import { DEFAULT_DELAY } from '../../src/dsp/stem-delay.js';
import { DEFAULT_DEPTH } from '../../src/dsp/stem-depth.js';
import { bypassChain } from '../../src/dsp/stem-render.js';
import { applyStrip, matchStems, parseStemSession, serializeStemSession } from '../../src/stem-session-file.js';

const sha = c => c.repeat(64);
const stems = [
  { id: 1, name: 'drums.wav', sha256: sha('a'), offset: 0, gainDb: -2, pan: 0, mute: false, solo: false, chainLabel: 'copy of master settings', params: editBand(defaultChain(), 'left', 4, { enabled: true, gain: 3 }) },
  { id: 2, name: 'bass.wav', sha256: sha('b'), offset: 0.0125, gainDb: 0, pan: -0.25, mute: true, solo: false, chainLabel: 'bypass', params: bypassChain() },
];

test('a stem session round-trips with every strip setting and chain', () => {
  const text = serializeStemSession(stems, defaultChain());
  const { master, stems: saved } = parseStemSession(text);
  expect(master).toEqual(defaultChain());
  expect(saved).toEqual(stems.map(({ name, sha256, offset, gainDb, pan, mute, solo, chainLabel, params }) => ({ name, sha256, offset, gainDb, pan, mute, solo, chainLabel, chain: params, trackId: null, width: { enabled: false, width: 1, crossoverHz: 150 }, automation: defaultAutomation(), delay: DEFAULT_DELAY, depth: DEFAULT_DEPTH }))); // files without width, automation, delay or depth load as off
  expect(text).not.toMatch(/RIFF|data:audio/); // settings only
});

test('recall applies only to stems with the same checksum; the rest are reported', () => {
  const { stems: saved } = parseStemSession(serializeStemSession(stems, defaultChain()));
  const loaded = [{ id: 7, name: 'drums (copy).wav', sha256: sha('a') }, { id: 8, name: 'other.wav', sha256: sha('c') }];
  expect(matchStems(saved, loaded)).toEqual({ matched: [{ loadedId: 7, saved: saved[0] }], missing: ['bass.wav'] });
});

test('newer, foreign, broken and out-of-range files are refused with a reason', () => {
  const good = JSON.parse(serializeStemSession(stems, defaultChain()));
  const refuse = value => { try { parseStemSession(typeof value === 'string' ? value : JSON.stringify(value)); } catch (failure) { return failure.message; } throw new Error('accepted'); };
  expect(refuse({ ...good, version: 2 })).toBe('This session was saved by a newer studio (mps-stem-session v2); update the studio to open it.');
  expect(refuse({ schema: 'mps-chain' })).toBe('The file is not an MPS stem session.');
  expect(refuse('{oops')).toBe('The file is not valid JSON.');
  expect(refuse({ ...good, stems: [{ ...good.stems[0], gainDb: 40 }] })).toBe('Stem 1 has an offset, gain or pan outside the supported range.');
  expect(refuse({ ...good, stems: [{ ...good.stems[0], sha256: 'x' }] })).toBe('Stem 1 has no valid checksum.');
  expect(refuse({ ...good, master: { ...good.master, order: ['limiter'] } })).toMatch(/^The session's settings are invalid: /);
});

test('LAS-254: identical WAVs stay distinct and recall is one-to-one', () => {
  const saved = [0, 1, 2].map(i => ({ name: 'vox.wav', sha256: sha('d'), offset: i, gainDb: 0, pan: 0, mute: false, solo: false, chainLabel: 'bypass', chain: bypassChain() }));
  const loaded = [{ id: 1, sha256: sha('d') }, { id: 2, sha256: sha('d') }];
  const { matched, missing } = matchStems(saved, loaded);
  expect(matched.map(m => [m.loadedId, m.saved.offset])).toEqual([[1, 0], [2, 1]]);
  expect(missing).toEqual(['vox.wav']);
});

test('a delay or depth that cannot start does not stop the rest of the strip from being restored', async () => {
  const done = [];
  const session = Object.fromEntries(['setTrackId', 'setOffset', 'setGain', 'setPan', 'setWidth', 'setAutomation', 'setMute', 'setSolo', 'setChain'].map(name => [name, () => { done.push(name); }]));
  session.setDelay = async () => { throw new Error('The delay stays off.'); };
  session.setDepth = async () => { throw new Error('The depth stays off.'); };
  expect(await applyStrip(session, 1, { trackId: 'a' })).toEqual(['The delay stays off.', 'The depth stays off.']);
  expect(done).toEqual(expect.arrayContaining(['setMute', 'setSolo', 'setChain']));
});
