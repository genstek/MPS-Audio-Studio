import { describe, expect, test } from 'vitest';
import { buildChatContext, outboundPreview } from '../../src/ai/chat-contract.js';
import { REMOTE_PROVIDER_IDS, ProviderError, canonicalJson, grantConsent, validateOutboundRequest, validateProviderConfig } from '../../src/ai/providers/contract.js';
import { createMockAdapter } from '../../src/ai/providers/mock-adapter.js';

// LAS-121 slice 1: mock-backed provider contract. No network, credentials or audio exist here.
const request = outboundPreview(buildChatContext({ track: { sampleRate: 48000, channels: 2, duration: 10 }, file: { name: 'Secret Name.wav' } }), 'Make it brighter');
const cfg = providerId => ({ providerId, model: 'mock-1' });
const code = p => p.then(() => null, e => (e instanceof ProviderError ? e.code : `other:${e.message}`));

describe('configuration', () => {
  test('defaults and bounds', () => {
    expect(validateProviderConfig(cfg('openai'))).toMatchObject({ mode: 'mock', timeoutMs: 15000, maxOutputTokens: 1024 });
    expect(() => validateProviderConfig({ ...cfg('openai'), timeoutMs: 10 })).toThrow(/Timeout/);
    expect(() => validateProviderConfig(cfg('nope'))).toThrow(/Unknown provider/);
  });
  test('live mode is gated and credentials are refused', () => {
    expect(() => validateProviderConfig({ ...cfg('anthropic'), mode: 'live' })).toThrow(/gated/);
    for (const k of ['apiKey', 'token', 'Authorization']) expect(() => validateProviderConfig({ ...cfg('anthropic'), [k]: 'x' })).toThrow(/credentials/);
  });
});

describe('request boundary', () => {
  test('the preview never contains the file name', () => expect(canonicalJson(request)).not.toContain('Secret'));
  test('audio-like or extra fields are refused', () => {
    expect(() => validateOutboundRequest({ ...request, samples: [0.1] })).toThrow(/unknown fields/);
    expect(() => validateOutboundRequest({ ...request, context: { ...request.context, fileName: 'a.wav' } })).toThrow(/context/);
    expect(() => validateOutboundRequest({ ...request, context: { ...request.context, track: { sampleRate: 1, channels: 1, durationSeconds: 1, name: 'a' } } })).toThrow(/format numbers/);
  });
});

describe.each(REMOTE_PROVIDER_IDS)('mock adapter %s', id => {
  const adapter = () => createMockAdapter(cfg(id));
  test('returns a validated synthetic reply with consent', async () => {
    const reply = await adapter().send(request, { consent: grantConsent({ providerId: id, request }) });
    expect(reply).toMatchObject({ provider: id, schema: 'mps-ai-chat-reply' });
    expect(reply.explanation).toMatch(/Synthetic/);
  });
  test('refuses without, reused, or mismatched consent', async () => {
    const a = adapter();
    expect(await code(a.send(request))).toBe('consent-required');
    const consent = grantConsent({ providerId: id, request });
    await a.send(request, { consent });
    expect(await code(a.send(request, { consent }))).toBe('consent-required');
    const other = { ...request, userText: 'different' };
    expect(await code(a.send(other, { consent: grantConsent({ providerId: id, request }) }))).toBe('consent-mismatch');
    const wrong = REMOTE_PROVIDER_IDS.find(p => p !== id);
    expect(await code(a.send(request, { consent: grantConsent({ providerId: wrong, request }) }))).toBe('consent-mismatch');
  });
  test('cancellation, timeout and mapped errors', async () => {
    const ac = new AbortController();
    const slow = createMockAdapter(cfg(id), { latencyMs: 5000 });
    const pending = code(slow.send(request, { consent: grantConsent({ providerId: id, request }), signal: ac.signal }));
    expect(slow.inFlight).toBe(1);
    ac.abort();
    expect(await pending).toBe('cancelled');
    expect(slow.inFlight).toBe(0);
    const pre = new AbortController(); pre.abort();
    expect(await code(adapter().send(request, { consent: grantConsent({ providerId: id, request }), signal: pre.signal }))).toBe('cancelled');
    const late = createMockAdapter({ ...cfg(id), timeoutMs: 1000 }, { latencyMs: 1500 });
    expect(await code(late.send(request, { consent: grantConsent({ providerId: id, request }) }))).toBe('timeout');
    for (const error of ['rate-limited', 'unavailable']) {
      const e = await createMockAdapter(cfg(id), { error }).send(request, { consent: grantConsent({ providerId: id, request }) }).catch(x => x);
      expect(e).toMatchObject({ code: error, retryable: true });
    }
  });
  test('malformed or over-reaching model output is rejected', async () => {
    const bad = ['not json', '{"explanation":"x","apply":true}', JSON.stringify({ explanation: 'x', actions: [{ capability: 'master-eq', executable: true }] }), JSON.stringify({ explanation: 'x', actions: [{ capability: 'master-compressor', executable: true }] })];
    for (const responseText of bad) {
      expect(await code(createMockAdapter(cfg(id), { responseText }).send(request, { consent: grantConsent({ providerId: id, request }) }))).toBe('invalid-response');
    }
  });
});
