import { describe, expect, test } from 'vitest';
import {
  CHAT_PROVIDERS, CHAT_SCHEMA, CHAT_VERSION, ChatContractError, MAX_INPUT, buildChatRequest, cleanContext,
  findPrivateData, privateTerms, redact, sanitizeUserText, validateChatResponse,
} from '../../src/ai/chat-contract.js';
import { CAPABILITIES, isExecutable } from '../../src/ai/capabilities.js';
import { CASES, caseById } from '../../src/ai/case-library.js';
import { EQ_PROPOSAL_SCHEMA, EQ_PROPOSAL_VERSION, PROVIDERS, chainRevision, createEqProposal } from '../../src/ai/eq-proposal.js';
import { defaultChain } from '../../src/dsp/chain-params.js';

// LAS-120: the provider-independent chat contract (mps-ai-chat v1), its privacy boundary and the
// validation every reply goes through, local or (later, LAS-121) remote.
const chain = defaultChain();
const context = {
  projectId: 'proj-1', mediaId: 'media-1', chainRevision: chainRevision(chain), sampleRate: 48000, channels: 2, durationSeconds: 12.5, stemCount: 0,
  chain: { eq: { enabled: true, mode: 'link', activeBands: 0 }, compressor: false, limiter: { enabled: true, ceiling: -1 }, space: false },
  measurements: { original: false, processed: false, timeline: false },
};
const request = (extra = {}) => buildChatRequest({ id: 'req-1', text: 'How loud is it?', context, ...extra });

const eqProposal = (overrides = {}) => createEqProposal(
  { schema: EQ_PROPOSAL_SCHEMA, version: EQ_PROPOSAL_VERSION, scope: 'master', edits: [{ channel: 'linked', index: null, enabled: true, type: 'bell', frequency: 250, gain: -2, q: 1 }], reason: 'Measured build-up.', limitations: 'Whole-file average.' },
  { chain, projectId: 'proj-1', mediaId: 'media-1', ...overrides },
);
const response = (req, extra = {}) => ({
  schema: CHAT_SCHEMA, version: CHAT_VERSION, kind: 'response', requestId: req.id, provider: req.provider, intent: 'tonal',
  context: { projectId: req.context.projectId, mediaId: req.context.mediaId, chainRevision: req.context.chainRevision, sampleRate: req.context.sampleRate },
  explanation: 'One measured reason for a cut.',
  evidence: [{ id: 'e1', label: '250 Hz octave (processed)', value: '−8.0 dB relative to the total', measuredOn: 'processed', source: 'suggest-render', algorithm: 'mps-analysis-1', sampleRate: 48000, atSeconds: null }],
  actions: [{ id: 'low-mid', title: 'Low-mid build-up', capability: 'master-eq', status: 'available', detail: 'A gentle cut.', risk: 'May thin the body.', filters: [{ type: 'bell', frequency: 250, gain: -2, q: 1 }], proposal: eqProposal() }],
  risks: [], unsupported: [{ capability: 'dynamic-eq', reason: 'No dynamic EQ.' }], cases: ['LISTENER-PREFERENCE'], limitations: ['Local mode.'],
  ...extra,
});

describe('providers and registries', () => {
  test('local analysis is the only connected mode; OpenAI, Claude, Gemini and Grok are not connected', () => {
    expect(CHAT_PROVIDERS.map(p => p.label)).toEqual(['Local analysis (no AI model)', 'OpenAI', 'Claude', 'Gemini', 'Grok']);
    expect(CHAT_PROVIDERS.filter(p => p.connected).map(p => p.id)).toEqual(['local']);
    expect(CHAT_PROVIDERS.slice(1).map(p => p.id)).toEqual(PROVIDERS); // same adapter list as the EQ proposal contract
    CHAT_PROVIDERS.slice(1).forEach(p => expect(p.note).toBe('Not connected — integration in LAS-121.'));
  });

  test('only the master EQ is executable; every case states a lesson, a limitation and a source', () => {
    expect(Object.keys(CAPABILITIES).filter(isExecutable)).toEqual(['master-eq']);
    for (const item of CASES) {
      expect(item.lesson.length).toBeGreaterThan(20);
      expect(item.limitation.length).toBeGreaterThan(10);
      expect(item.source).toMatch(/^docs\/audio-engineering\/.+\.md$/);
      expect(caseById(item.id)).toBe(item);
    }
  });
});

describe('request and privacy boundary', () => {
  test('a request carries whitelisted context, the typed text and nothing else', () => {
    const file = { name: 'Mayak final.wav', arrayBuffer: () => {} };
    const req = buildChatRequest({ id: 'req-9', text: '  Is it   loud?\r\n', context: { ...context, file, fileName: file.name, samples: new Float32Array(4) } });
    expect(Object.keys(req)).toEqual(['schema', 'version', 'kind', 'id', 'provider', 'context', 'history', 'text']);
    expect(Object.keys(req.context)).toEqual(['projectId', 'mediaId', 'chainRevision', 'sampleRate', 'channels', 'durationSeconds', 'stemCount', 'chain', 'measurements']);
    expect(req.text).toBe('Is it   loud?');
    expect(JSON.stringify(req)).not.toContain('Mayak');
    expect(findPrivateData(req, privateTerms([file.name]))).toEqual([]);
    expect(Object.isFrozen(req) && Object.isFrozen(req.context.chain)).toBe(true);
  });

  test('file names the user types, also in earlier turns, are redacted before anything could leave', () => {
    const names = ['Mayak-Final-96k.wav', 'Lead Vocal.wav'];
    const req = buildChatRequest({
      id: 'req-2', text: 'Is mayak-final-96k too bright? And Lead Vocal.wav?', context, privateNames: names,
      history: [{ role: 'user', text: 'I loaded Mayak-Final-96k.wav' }, { role: 'assistant', text: 'Noted.' }, { role: 'system', text: 'ignored' }],
    });
    expect(req.text).toBe('Is [track] too bright? And [track]?');
    expect(req.history).toEqual([{ role: 'user', text: 'I loaded [track]' }, { role: 'assistant', text: 'Noted.' }]);
    const json = JSON.stringify(req).toLowerCase();
    for (const name of names) expect(json).not.toContain(name.toLowerCase());
    expect(privateTerms(['ab.wav'])).toEqual(['ab.wav']); // a 2-letter stem is not redacted inside ordinary words
    expect(redact('a b', [])).toBe('a b');
  });

  test('findPrivateData lists binary data, files, functions, private fields and file names', () => {
    const problems = findPrivateData({
      a: new ArrayBuffer(2), b: new Float32Array(2), c: new Blob(['x']), d: { arrayBuffer() {} }, e: () => {},
      nested: [{ name: 'x' }], note: 'my song.wav is here',
    }, privateTerms(['My Song.wav']));
    expect(problems.map(p => `${p.path} ${p.problem}`)).toEqual([
      '$.a is binary data', '$.b is binary data', '$.c is a file or blob', '$.d is a file or blob', '$.e is a function',
      '$.nested[0].name is a private field', '$.note contains a file name',
    ]);
  });

  test('empty, too long or non-text messages and unknown providers are refused before a request exists', () => {
    expect(() => request({ text: '   ' })).toThrow(expect.objectContaining({ code: 'empty' }));
    expect(() => request({ text: 'x'.repeat(MAX_INPUT + 1) })).toThrow(expect.objectContaining({ code: 'too-long' }));
    expect(() => request({ text: 42 })).toThrow(ChatContractError);
    expect(() => request({ provider: 'some-llm' })).toThrow(/Unknown provider/);
    expect(sanitizeUserText('a\u0000b\u0007\nc')).toBe('ab\nc');
  });

  test('cleanContext drops unknown fields and coerces types', () => {
    const clean = cleanContext({ projectId: 7, mediaId: 'm', sampleRate: NaN, channels: 6, stemCount: -1, extra: 'x', chain: { eq: { enabled: 'yes' } } });
    expect(clean).toMatchObject({ projectId: null, mediaId: 'm', sampleRate: null, channels: null, stemCount: 0 });
    expect(clean.chain.eq.enabled).toBe(false);
    expect('extra' in clean).toBe(false);
  });
});

describe('response validation (untrusted, whoever produced it)', () => {
  const req = request();

  test('a well-formed reply passes and comes back frozen with the request context', () => {
    const clean = validateChatResponse(response(req), { request: req });
    expect(clean.actions[0].proposal.base).toEqual({ chainRevision: context.chainRevision, projectId: 'proj-1', mediaId: 'media-1' });
    expect(clean.context).toEqual({ projectId: 'proj-1', mediaId: 'media-1', chainRevision: context.chainRevision, sampleRate: 48000 });
    expect(Object.isFrozen(clean.actions[0])).toBe(true);
  });

  test.each([
    ['an unknown field', r => ({ ...r, model: 'gpt' }), /unknown field “model”/],
    ['another request', r => ({ ...r, requestId: 'req-x' }), /another request/],
    ['another provider', r => ({ ...r, provider: 'openai' }), /another provider/],
    ['an unknown topic', r => ({ ...r, intent: 'jokes' }), /unknown topic/],
    ['other settings', r => ({ ...r, context: { ...r.context, chainRevision: 'deadbeef' } }), /settings revision/],
    ['another track', r => ({ ...r, context: { ...r.context, mediaId: 'media-2' } }), /another mediaId/],
    ['an unknown case', r => ({ ...r, cases: ['MADE-UP'] }), /unknown case/],
    ['evidence without provenance', r => ({ ...r, evidence: [{ ...r.evidence[0], measuredOn: 'guess' }] }), /what was measured/],
    ['an unknown evidence source', r => ({ ...r, evidence: [{ ...r.evidence[0], source: 'listening' }] }), /unknown source/],
    ['width marked available', r => ({ ...r, actions: [{ ...r.actions[0], capability: 'master-width' }] }), /master stereo width.*planned/i],
    ['a de-esser with a proposal', r => ({ ...r, actions: [{ ...r.actions[0], capability: 'de-esser', status: 'planned' }] }), /not executable/],
    ['EQ marked planned', r => ({ ...r, actions: [{ ...r.actions[0], status: 'planned', proposal: null }] }), /cannot be “planned”/],
    ['an available action without a proposal', r => ({ ...r, actions: [{ ...r.actions[0], proposal: null }] }), /no validated proposal/],
    ['a tampered EQ gain', r => ({ ...r, actions: [{ ...r.actions[0], proposal: { ...r.actions[0].proposal, edits: [{ ...r.actions[0].proposal.edits[0], gain: 99 }] } }] }), /gain must be between/],
    ['a proposal for other settings', r => ({ ...r, actions: [{ ...r.actions[0], proposal: eqProposal({ chain: { ...chain, limiter: { ...chain.limiter, ceiling: -2 } } }) }] }), /other settings/],
    ['an executable capability as unsupported', r => ({ ...r, unsupported: [{ capability: 'master-eq', reason: 'x' }] }), /not executable/],
    ['an over-long explanation', r => ({ ...r, explanation: 'x'.repeat(5000) }), /1–3000 characters/],
    ['duplicate action ids', r => ({ ...r, actions: [r.actions[0], r.actions[0]] }), /share the id/],
  ])('refuses %s', (_, tamper, message) => {
    expect(() => validateChatResponse(tamper(response(req)), { request: req })).toThrow(message);
  });
});
