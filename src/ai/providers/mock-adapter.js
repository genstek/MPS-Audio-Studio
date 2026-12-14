import { validateReply } from '../chat-contract.js';
import { ProviderError, consumeConsent, normalizeReply, validateOutboundRequest, validateProviderConfig } from './contract.js';

// Synthetic, provider-shaped payloads. They mimic where each vendor puts the text, with no real
// endpoint, SDK or credential involved. Content is fixed text, never derived from user audio.
const SHAPES = {
  openai: { wrap: t => ({ choices: [{ message: { content: t } }] }), read: r => r?.choices?.[0]?.message?.content },
  anthropic: { wrap: t => ({ content: [{ type: 'text', text: t }] }), read: r => r?.content?.find?.(c => c.type === 'text')?.text },
  'google-gemini': { wrap: t => ({ candidates: [{ content: { parts: [{ text: t }] } }] }), read: r => r?.candidates?.[0]?.content?.parts?.[0]?.text },
  'xai-grok': { wrap: t => ({ choices: [{ message: { content: t } }] }), read: r => r?.choices?.[0]?.message?.content },
};
const SYNTHETIC_BODY = { explanation: 'Synthetic mock response. No provider was contacted.', unsupported: [], risks: ['Mock output; not a recommendation.'] };

// scenario: { latencyMs, error: code, responseText }  (all optional; for tests and the later consent UI)
export function createMockAdapter(rawConfig, scenario = {}) {
  const config = validateProviderConfig(rawConfig);
  const shape = SHAPES[config.providerId];
  let inFlight = 0;
  return Object.freeze({
    config,
    get inFlight() { return inFlight; },
    // Requires per-request consent, honours AbortSignal and config.timeoutMs, and validates output.
    async send(request, { consent, signal } = {}) {
      validateOutboundRequest(request);
      consumeConsent(consent, { providerId: config.providerId, request });
      if (signal?.aborted) throw new ProviderError('cancelled', 'Cancelled before sending.');
      inFlight += 1;
      try {
        const latency = scenario.latencyMs ?? 0;
        await new Promise((resolve, reject) => {
          const done = fn => { clearTimeout(timer); clearTimeout(limit); signal?.removeEventListener('abort', onAbort); fn(); };
          const onAbort = () => done(() => reject(new ProviderError('cancelled', 'Cancelled by the user.')));
          const timer = setTimeout(() => done(resolve), latency);
          const limit = setTimeout(() => done(() => reject(new ProviderError('timeout', `No answer within ${config.timeoutMs} ms.`, { retryable: true }))), config.timeoutMs);
          signal?.addEventListener('abort', onAbort, { once: true });
        });
        if (scenario.error) {
          const retryable = ['rate-limited', 'unavailable'].includes(scenario.error);
          throw new ProviderError(scenario.error, `Mock ${scenario.error}.`, { retryable });
        }
        const raw = shape.wrap(scenario.responseText ?? JSON.stringify(SYNTHETIC_BODY));
        const text = shape.read(raw);
        if (typeof text !== 'string') throw new ProviderError('invalid-response', 'The provider reply had no text.');
        return normalizeReply({ providerId: config.providerId, text, validateReply });
      } finally { inFlight -= 1; }
    },
  });
}
