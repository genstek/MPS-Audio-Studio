import { describe, expect, test, vi } from 'vitest';
import { createCandidateAb } from '../../src/ai/candidate-ab.js';
import { OWNERS, PreviewOwnershipError, createPreviewCoordinator } from '../../src/ai/preview-coordinator.js';
import { createProposalSession } from '../../src/ai/proposal-session.js';
import { EQ_PROPOSAL_SCHEMA, EQ_PROPOSAL_VERSION, createEqProposal } from '../../src/ai/eq-proposal.js';
import { defaultChain } from '../../src/dsp/chain-params.js';

// LAS-120: the chat's level-matched A/B of one EQ candidate. It shares the single preview slot with the
// Suggestions panel and reference proposals but under its own owner, so nobody overwrites anybody; it
// never changes settings — only an explicit Apply commits, as one step.
function rig() {
  let chain = defaultChain();
  const sink = vi.fn();
  const coordinator = createPreviewCoordinator(sink);
  const trims = [];
  const levels = [];
  const measureLevels = vi.fn(() => {
    let settle;
    const result = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    const job = { result, cancel: vi.fn(() => settle.reject(Object.assign(new Error('Cancelled.'), { name: 'AbortError' }))), settle };
    levels.push(job);
    return job;
  });
  const onError = vi.fn();
  const ab = createCandidateAb({ coordinator, owner: OWNERS.chat, setTrim: db => trims.push(db), measureLevels, onError });
  coordinator.subscribe(holder => ab.holderChanged(holder));
  const commits = [];
  const session = (gain = -2) => createProposalSession(createEqProposal(
    { schema: EQ_PROPOSAL_SCHEMA, version: EQ_PROPOSAL_VERSION, scope: 'master', edits: [{ channel: 'linked', index: null, enabled: true, type: 'bell', frequency: 250, gain, q: 1 }], reason: 'Measured.', limitations: 'Average.' },
    { chain, projectId: 'p1', mediaId: 'm1' },
  ), {
    getChain: () => chain, getContext: () => ({ projectId: 'p1', mediaId: 'm1', sampleRate: 48000 }), coordinator,
    commit: params => { commits.push(params); chain = params; }, owner: OWNERS.chat,
  });
  return { ab, coordinator, sink, trims, levels, measureLevels, onError, session, commits, chain: () => chain, setChain: next => { chain = next; } };
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('candidate A/B (chat EQ cards)', () => {
  test('B plays the validated candidate under the chat owner; settings are untouched; the louder side is turned down', async () => {
    const r = rig();
    const before = r.chain();
    const s = r.session();
    r.ab.preview('card-1', s, r.chain());
    expect(r.coordinator.holder).toBe(OWNERS.chat);
    expect(r.sink.mock.lastCall[0].eq.left[0]).toMatchObject({ enabled: true, frequency: 250, gain: -2 });
    expect(r.ab.getSnapshot()).toMatchObject({ key: 'card-1', side: 'B', level: 'measuring' });
    expect(r.trims.at(-1)).toBe(0); // nothing trimmed until both levels are known
    r.levels[0].settle.resolve({ aLufs: -14, bLufs: -15 }); // the cut makes B 1 dB quieter
    await flush();
    expect(r.ab.getSnapshot()).toMatchObject({ level: 'ready', differenceDb: -1 });
    expect(r.trims.at(-1)).toBe(0); // B is the quieter side: it is never boosted
    r.ab.showA();
    expect(r.coordinator.holder).toBeNull(); // the committed settings play
    expect(r.sink.mock.lastCall[0]).toBeNull();
    expect(r.trims.at(-1)).toBe(-1); // A is 1 dB louder, so A plays 1 dB lower
    r.ab.end();
    expect(r.trims.at(-1)).toBe(0);
    expect(r.ab.getSnapshot()).toBeNull();
    expect(r.chain()).toBe(before);
    expect(r.commits).toEqual([]);
  });

  test('the Suggestions panel cannot take the slot while a chat candidate plays, and vice versa', () => {
    const r = rig();
    r.ab.preview('card-1', r.session(), r.chain());
    expect(() => r.coordinator.play(OWNERS.ai, defaultChain())).toThrow(PreviewOwnershipError);
    r.ab.end();
    r.coordinator.play(OWNERS.ai, defaultChain());
    expect(() => r.ab.preview('card-1', r.session(), r.chain())).toThrow(PreviewOwnershipError);
    expect(r.ab.getSnapshot()).toBeNull();
  });

  test('another owner taking the slot during A ends the comparison and drops the trim at once', async () => {
    const r = rig();
    r.ab.preview('card-1', r.session(), r.chain());
    r.levels[0].settle.resolve({ aLufs: -14, bLufs: -15 });
    await flush();
    r.ab.showA();
    expect(r.trims.at(-1)).toBe(-1);
    r.coordinator.play(OWNERS.reference, defaultChain()); // a reference proposal preview starts
    expect(r.ab.getSnapshot()).toBeNull();
    expect(r.trims.at(-1)).toBe(0);
  });

  test('a reset (Compare with a reference, project load) during B ends it', () => {
    const r = rig();
    r.ab.preview('card-1', r.session(), r.chain());
    r.coordinator.reset();
    expect(r.ab.getSnapshot()).toBeNull();
    expect(r.levels[0].cancel).toHaveBeenCalled();
  });

  test('a stale candidate cannot sound: preview throws and nothing changes', () => {
    const r = rig();
    const s = r.session();
    r.setChain({ ...r.chain(), limiter: { ...r.chain().limiter, ceiling: -3 } }); // a manual edit after the reply
    expect(() => r.ab.preview('card-1', s, r.chain())).toThrow(/settings changed/);
    expect(r.coordinator.holder).toBeNull();
    expect(r.ab.getSnapshot()).toBeNull();
  });

  test('silent audio gives no trim; a failed level match ends the A/B with a message', async () => {
    const r = rig();
    r.ab.preview('card-1', r.session(), r.chain());
    r.levels[0].settle.resolve({ aLufs: null, bLufs: null });
    await flush();
    expect(r.ab.getSnapshot()).toMatchObject({ level: 'silent' });
    expect(r.trims.at(-1)).toBe(0);
    r.ab.preview('card-2', r.session(-1), r.chain());
    r.levels[1].settle.reject(new Error('Rendering failed.'));
    await flush();
    expect(r.onError).toHaveBeenCalledWith('Rendering failed.');
    expect(r.ab.getSnapshot()).toBeNull();
    expect(r.coordinator.holder).toBeNull();
  });

  test('ending without an active comparison never touches the shared trim or another owner’s preview', () => {
    const r = rig();
    r.coordinator.play(OWNERS.ai, defaultChain()); // the Suggestions panel compares (its own trim is set)
    r.ab.end(); // e.g. the chat panel closes or is cleared
    expect(r.trims).toEqual([]);
    expect(r.coordinator.holder).toBe(OWNERS.ai);
  });

  test('switching cards cancels the first level match; Apply commits once and frees the slot', () => {
    const r = rig();
    const s1 = r.session(-2);
    const s2 = r.session(-1);
    r.ab.preview('card-1', s1, r.chain());
    r.ab.preview('card-2', s2, r.chain());
    expect(r.levels[0].cancel).toHaveBeenCalled();
    r.ab.end();
    const applied = s2.apply();
    expect(r.commits).toEqual([applied]);
    expect(r.coordinator.holder).toBeNull();
    expect(() => s1.preview(true)).toThrow(/settings changed/); // the other card is now stale
  });
});
