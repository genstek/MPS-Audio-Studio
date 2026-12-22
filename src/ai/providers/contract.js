import { CAPABILITIES, CHAT_SCHEMA, CHAT_VERSION, MAX_USER_TEXT, providerById } from '../chat-contract.js';

// LAS-121 slice 1: provider-independent adapter contract. It is mock-backed only. No network call,
// no credential and no live endpoint exists in this module; `mode: 'live'` is refused until the
// separate native-helper / gateway slices (docs/ai/PROVIDER_BOUNDARY.md) are reviewed and enabled.
export const REMOTE_PROVIDER_IDS = Object.freeze(['openai', 'anthropic', 'google-gemini', 'xai-grok']);
export const LIMITS = Object.freeze({ minTimeoutMs: 1000, maxTimeoutMs: 60000, minOutputTokens: 64, maxOutputTokens: 4096 });

export const ERROR_CODES = Object.freeze(['invalid-config', 'invalid-request', 'consent-required', 'consent-mismatch', 'live-disabled', 'cancelled', 'timeout', 'rate-limited', 'unavailable', 'invalid-response']);
export class ProviderError extends Error {
  constructor(code, message, { retryable = false } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.retryable = retryable;
  }
}
const fail = (code, message, opts) => { throw new ProviderError(code, message, opts); };

const CONFIG_KEYS = ['providerId', 'model', 'mode', 'timeoutMs', 'maxOutputTokens'];
// Configuration never carries secrets. Credentials belong to the native helper / gateway slice.
export function validateProviderConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('invalid-config', 'Configuration must be an object.');
  for (const key of Object.keys(input)) {
    if (/key|token|secret|password|credential|auth/i.test(key)) fail('invalid-config', `Configuration must not carry credentials (“${key}”).`);
    if (!CONFIG_KEYS.includes(key)) fail('invalid-config', `Unknown configuration field “${key}”.`);
  }
  if (!REMOTE_PROVIDER_IDS.includes(input.providerId)) fail('invalid-config', 'Unknown provider.');
  if (typeof input.model !== 'string' || !/^[\w.:-]{1,64}$/.test(input.model)) fail('invalid-config', 'Model must be 1–64 safe characters.');
  const mode = input.mode ?? 'mock';
  if (mode === 'live') fail('live-disabled', 'Live provider traffic is gated and not available.');
  if (mode !== 'mock') fail('invalid-config', 'Mode must be “mock”.');
  const timeoutMs = input.timeoutMs ?? 15000;
  const maxOutputTokens = input.maxOutputTokens ?? 1024;
  if (!Number.isInteger(timeoutMs) || timeoutMs < LIMITS.minTimeoutMs || timeoutMs > LIMITS.maxTimeoutMs) fail('invalid-config', 'Timeout is out of range.');
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < LIMITS.minOutputTokens || maxOutputTokens > LIMITS.maxOutputTokens) fail('invalid-config', 'Output token limit is out of range.');
  return Object.freeze({ providerId: input.providerId, model: input.model, mode, timeoutMs, maxOutputTokens });
}

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const only = (obj, keys) => Object.keys(obj).every(k => keys.includes(k));
// Walks a value and refuses anything that is not plain JSON numbers/strings/booleans/null.
const plain = v => v === null || ['number', 'boolean', 'string'].includes(typeof v) || (Array.isArray(v) && v.every(plain)) || (isObj(v) && Object.values(v).every(plain));

const METRIC_KEYS = ['integratedLufs', 'rangeLu', 'truePeakDbtp', 'samplePeakDbfs', 'correlation', 'octaveBandsDb'];
// Accepts only the shape `outboundPreview()` produces. Audio, samples, bytes and file names have no field.
export function validateOutboundRequest(request) {
  if (!isObj(request) || !only(request, ['schema', 'version', 'userText', 'context'])) fail('invalid-request', 'Request has unknown fields.');
  if (request.schema !== `${CHAT_SCHEMA}-request` || request.version !== CHAT_VERSION) fail('invalid-request', 'Unsupported request schema.');
  if (typeof request.userText !== 'string' || request.userText.length > MAX_USER_TEXT) fail('invalid-request', 'Request text is invalid.');
  const ctx = request.context;
  if (!isObj(ctx) || !only(ctx, ['track', 'stemCount', 'chainRevision', 'original', 'processed', 'capabilities']) || !plain(ctx)) fail('invalid-request', 'Request context is invalid.');
  if (ctx.track !== null && (!isObj(ctx.track) || !only(ctx.track, ['sampleRate', 'channels', 'durationSeconds']))) fail('invalid-request', 'Track description may only hold format numbers.');
  // Measurements are numbers (or null) under known names, so no text such as a file name fits in them.
  const number = v => v === null || (typeof v === 'number' && Number.isFinite(v));
  const metrics = m => m === null || (isObj(m) && only(m, METRIC_KEYS) && Object.entries(m).every(([k, v]) => (k === 'octaveBandsDb'
    ? Array.isArray(v) && v.length <= 12 && v.every(b => Array.isArray(b) && b.length === 2 && b.every(number)) : number(v))));
  if (!metrics(ctx.original) || !metrics(ctx.processed)) fail('invalid-request', 'Measurements may only be numbers.');
  if (ctx.track !== null && !Object.values(ctx.track).every(number)) fail('invalid-request', 'Track description may only hold format numbers.');
  if (!Number.isInteger(ctx.stemCount) || (ctx.chainRevision !== null && !/^[\w-]{1,32}$/.test(ctx.chainRevision))) fail('invalid-request', 'Request context is invalid.');
  if (!Array.isArray(ctx.capabilities) || !ctx.capabilities.every(c => isObj(c) && only(c, ['id', 'available', 'executable']) && Object.hasOwn(CAPABILITIES, c.id) && typeof c.available === 'boolean' && typeof c.executable === 'boolean')) fail('invalid-request', 'Request context is invalid.');
  return request;
}

// Stable JSON (sorted keys) so the consent hash is the same for equal content.
export const canonicalJson = v => (Array.isArray(v) ? `[${v.map(canonicalJson).join(',')}]`
  : isObj(v) ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}` : JSON.stringify(v));

// FNV-1a 64-bit-ish (two 32-bit lanes). Binds consent to content for the mock slice; the real
// helper/gateway slice replaces this with SHA-256 over the same canonical JSON.
export function requestDigest(request) {
  const text = canonicalJson(request);
  let a = 0x811c9dc5; let b = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b ^ text.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

// Per-request consent: one grant = one provider + one exact request. Single use, never persisted.
export function grantConsent({ providerId, request }) {
  validateOutboundRequest(request);
  if (!REMOTE_PROVIDER_IDS.includes(providerId)) fail('invalid-config', 'Unknown provider.');
  return Object.freeze({ providerId, digest: requestDigest(request), used: { value: false } });
}
export function consumeConsent(consent, { providerId, request }) {
  if (!consent || !consent.used) fail('consent-required', 'The user has not approved this request.');
  if (consent.used.value) fail('consent-required', 'This approval was already used.');
  if (consent.providerId !== providerId || consent.digest !== requestDigest(request)) fail('consent-mismatch', 'The request differs from what the user approved.');
  consent.used.value = true;
}

// Raw provider payload → { explanation, … } reply body, then the shared validator. Providers get no privileged path.
export const REPLY_BODY_KEYS = ['intent', 'explanation', 'evidence', 'actions', 'risks', 'unsupported', 'cases'];
export function normalizeReply({ providerId, text, validateReply }) {
  let body;
  try { body = JSON.parse(text); } catch { fail('invalid-response', 'The provider did not return JSON.'); }
  if (!isObj(body) || !only(body, REPLY_BODY_KEYS)) fail('invalid-response', 'The provider reply has unknown fields.');
  const reply = { schema: `${CHAT_SCHEMA}-reply`, version: CHAT_VERSION, provider: providerId, intent: 'general', evidence: [], actions: [], risks: [], unsupported: [], cases: [], context: null, ...body };
  if (!providerById(providerId)) fail('invalid-response', 'Unknown provider.');
  try { return validateReply(reply, { requireConnected: false }); } catch (e) { fail('invalid-response', `The provider reply was rejected: ${e.message}`); }
}
