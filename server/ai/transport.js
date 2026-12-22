import { HttpError } from '../http.js';
import { ADAPTERS } from './adapters.js';

// Sends one approved request to one provider. The address comes only from the adapter table, HTTPS is
// fixed, redirects are refused rather than followed, and the time limit covers all attempts together.
// Provider error bodies are discarded unread: they can quote the request or the key.
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_ATTEMPTS = 3;
const MAX_WAIT_MS = 5000;
// Only answers that say "not processed, try later" are repeated. A timeout, a cut connection or a 500
// may already have been billed, so those are not.
const RETRY = new Set([429, 503, 529]);

function failure(status) {
  if (status >= 300 && status < 400) return new HttpError(502, 'provider_redirect', 'The provider answered with a redirect, which is not followed.');
  if (status === 401 || status === 403) return new HttpError(502, 'provider_auth', 'The provider did not accept this server\'s access. The operator has to check it.');
  if (status === 402) return new HttpError(502, 'provider_billing', 'The provider account has a billing problem. The operator has to check it.');
  if (status === 404) return new HttpError(502, 'model_unavailable', 'The chosen model is not available at the provider.');
  if (status === 429) return new HttpError(503, 'provider_rate_limited', 'The provider is limiting requests. Try again later.');
  if (status >= 500) return new HttpError(503, 'provider_unavailable', 'The provider is not available right now. Try again later.');
  return new HttpError(502, 'provider_rejected', 'The provider rejected the request.');
}

async function readLimited(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_RESPONSE_BYTES) throw new HttpError(502, 'response_too_large', 'The provider sent more data than allowed.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(502, 'invalid_response', 'The provider did not send valid JSON.'); }
}

const pause = (ms, signal) => new Promise((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
  signal.addEventListener('abort', stop, { once: true });
});

// `fetchImpl` has no default: only server/index.js passes the real fetch, so code that forgets to
// choose (a test) cannot reach a provider by accident. onAttempt() runs
// right before each send, so every attempt is counted against the budget (it throws to stop).
export async function sendToProvider({ providerId, key, input, timeoutMs, signal, onAttempt = () => {}, fetchImpl, retryBaseMs = 500, random = Math.random }) {
  if (typeof fetchImpl !== 'function') throw new Error('The AI gateway has no transport.');
  const adapter = ADAPTERS[providerId];
  const url = `https://${adapter.host}${adapter.path(input.model)}`;
  const limit = AbortSignal.timeout(timeoutMs);
  const either = AbortSignal.any([limit, signal]);
  const stopped = () => (signal.aborted
    ? new HttpError(499, 'cancelled', 'The request was cancelled.')
    : new HttpError(504, 'provider_timeout', 'The provider did not answer in time.'));
  for (let attempt = 1; ; attempt++) {
    if (either.aborted) throw stopped();
    onAttempt();
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST', redirect: 'manual', signal: either,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...adapter.headers(key) },
        body: JSON.stringify(adapter.body(input)),
      });
      if (response.status === 200) return await readLimited(response);
      await response.body?.cancel();
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (either.aborted) throw stopped();
      throw new HttpError(503, 'provider_unreachable', 'The provider could not be reached.');
    }
    const asked = Number(response.headers.get('retry-after')) * 1000;
    const wait = Math.max(retryBaseMs * 2 ** (attempt - 1) * (0.5 + random() / 2), Number.isFinite(asked) ? asked : 0);
    if (!RETRY.has(response.status) || attempt >= MAX_ATTEMPTS || wait > MAX_WAIT_MS) throw failure(response.status);
    try { await pause(wait, either); } catch { throw stopped(); }
  }
}
