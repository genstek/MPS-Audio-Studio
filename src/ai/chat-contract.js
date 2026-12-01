import { PROVIDERS as EQ_PROVIDERS, validateEqPayload } from './eq-proposal.js';
import { CAPABILITIES, capability, isExecutable } from './capabilities.js';
import { caseById } from './case-library.js';

// LAS-120: provider-independent conversation contract of the AI Co-Producer (mps-ai-chat v1).
//
// A REQUEST is what a provider would receive. The app builds it from whitelisted context (opaque ids,
// chain revision, sample rate, counts and on/off states) and the user's typed text. Raw audio, file
// bytes and file names never enter it: names typed by the user are redacted and findPrivateData()
// refuses the request if anything private remains. In M1 only the local mode exists and nothing is
// sent anywhere; the request is still built and checked so the boundary is tested before LAS-121.
//
// A RESPONSE is untrusted data, whoever produced it (the local mode goes through the same check as a
// future provider). validateChatResponse() refuses unknown fields, unbounded text, unknown topics,
// cases and capabilities, a context that is not the request's, and any action marked available for a
// processor without a validated implementation. EQ proposals are revalidated field by field.
export const CHAT_SCHEMA = 'mps-ai-chat';
export const CHAT_VERSION = 1;
export const MAX_INPUT = 2000; // characters the user may type in one message
export const MAX_HISTORY = 6; // earlier turns a request may carry
const MAX_TEXT = 3000;
const MAX_ITEMS = 24;
const MAX_ACTIONS = 8;
const REDACTED = '[track]';

export const INTENTS = Object.freeze(['overview', 'loudness', 'tonal', 'stereo', 'sample-rate', 'vocal', 'section', 'capabilities', 'unknown']);
export const EVIDENCE_SOURCES = Object.freeze(['track-metadata', 'settings', 'suggest-render', 'timeline-analysis', 'stem-session']);
export const MEASURED_ON = Object.freeze(['original', 'processed', 'track', 'settings', 'stems']);
export const ACTION_STATUSES = Object.freeze(['available', 'manual', 'planned']);

// Local analysis is the only connected mode. The external providers match the adapter list of the EQ
// proposal contract (MPS-AI-03 / LAS-121) and are shown as not connected; nothing calls them.
export const LOCAL_PROVIDER = 'local';
export const CHAT_PROVIDERS = Object.freeze([
  { id: LOCAL_PROVIDER, label: 'Local analysis (no AI model)', connected: true, note: 'Deterministic answers from measurements made on this device. Nothing is sent over the network.' },
  ...EQ_PROVIDERS.map(id => ({
    id,
    label: { openai: 'OpenAI', anthropic: 'Claude', 'google-gemini': 'Gemini', 'xai-grok': 'Grok' }[id],
    connected: false,
    note: 'Not connected — integration in LAS-121.',
  })),
].map(provider => Object.freeze(provider)));
export const providerById = id => CHAT_PROVIDERS.find(provider => provider.id === id) ?? null;

export class ChatContractError extends Error {
  constructor(message, code = 'invalid') {
    super(message);
    this.code = code; // invalid | empty | too-long | privacy | not-connected | busy | mismatch
  }
}
const fail = (message, code) => { throw new ChatContractError(message, code); };
const isPlain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

// ---------------------------------------------------------------------------------------- privacy

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The strings that must not leave the device: each file name and its name without the extension
// (when that is long enough not to redact ordinary words).
export function privateTerms(names = []) {
  const terms = new Set();
  for (const name of names) {
    if (typeof name !== 'string' || !name.trim()) continue;
    const full = name.trim();
    terms.add(full);
    const stem = full.replace(/\.[^./\\]{1,8}$/, '');
    if (stem !== full && stem.length >= 4) terms.add(stem);
  }
  return [...terms].sort((a, b) => b.length - a.length);
}

export function redact(text, terms) {
  let out = text;
  for (const term of terms) out = out.replace(new RegExp(escapeRegExp(term), 'gi'), REDACTED);
  return out;
}

// Keys that name private content; none is part of the contract, so their presence is a leak.
const PRIVATE_KEYS = new Set(['file', 'files', 'fileName', 'filename', 'name', 'names', 'path', 'bytes', 'samples', 'audio', 'pcm', 'blob', 'buffer', 'url']);

// Walks a payload and lists every private item: binary data, File/Blob-like objects, functions,
// private keys and strings that contain a private term. An empty list means the payload is clean.
export function findPrivateData(value, terms = [], path = '$') {
  const problems = [];
  const lowered = terms.map(term => term.toLowerCase());
  const walk = (item, at) => {
    if (item === null || item === undefined || typeof item === 'number' || typeof item === 'boolean') return;
    if (typeof item === 'string') {
      const text = item.toLowerCase();
      if (lowered.some(term => text.includes(term))) problems.push({ path: at, problem: 'contains a file name' });
      return;
    }
    if (typeof item === 'function') { problems.push({ path: at, problem: 'is a function' }); return; }
    if (typeof item !== 'object') { problems.push({ path: at, problem: `is a ${typeof item}` }); return; }
    if (item instanceof ArrayBuffer || ArrayBuffer.isView(item)) { problems.push({ path: at, problem: 'is binary data' }); return; }
    if ((typeof Blob !== 'undefined' && item instanceof Blob) || typeof item.arrayBuffer === 'function') { problems.push({ path: at, problem: 'is a file or blob' }); return; }
    if (Array.isArray(item)) { item.forEach((child, i) => walk(child, `${at}[${i}]`)); return; }
    for (const [key, child] of Object.entries(item)) {
      if (PRIVATE_KEYS.has(key)) problems.push({ path: `${at}.${key}`, problem: 'is a private field' });
      walk(child, `${at}.${key}`);
    }
  };
  walk(value, path);
  return problems;
}

// ---------------------------------------------------------------------------------------- request

// Normalises what the user typed: line breaks, no control characters, trimmed, bounded, file names
// redacted. Throws ChatContractError('empty' | 'too-long').
export function sanitizeUserText(text, terms = []) {
  if (typeof text !== 'string') fail('A message must be text.', 'invalid');
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!clean) fail('Type a question first.', 'empty');
  if (clean.length > MAX_INPUT) fail(`A message can be up to ${MAX_INPUT} characters; this one has ${clean.length}.`, 'too-long');
  return redact(clean, terms);
}

const nullableString = value => (typeof value === 'string' && value ? value.slice(0, 128) : null);
const nullableNumber = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);

// Copies only the whitelisted context fields (anything else is dropped, never forwarded).
export function cleanContext(context = {}) {
  const chain = isPlain(context.chain) ? context.chain : null;
  const measurements = isPlain(context.measurements) ? context.measurements : {};
  return {
    projectId: nullableString(context.projectId),
    mediaId: nullableString(context.mediaId),
    chainRevision: nullableString(context.chainRevision),
    sampleRate: nullableNumber(context.sampleRate),
    channels: context.channels === 1 || context.channels === 2 ? context.channels : null,
    durationSeconds: nullableNumber(context.durationSeconds),
    stemCount: Number.isInteger(context.stemCount) && context.stemCount >= 0 ? context.stemCount : 0,
    chain: chain && {
      eq: { enabled: chain.eq?.enabled === true, mode: chain.eq?.mode === 'independent' ? 'independent' : 'link', activeBands: Number.isInteger(chain.eq?.activeBands) ? chain.eq.activeBands : 0 },
      compressor: chain.compressor === true,
      limiter: { enabled: chain.limiter?.enabled === true, ceiling: nullableNumber(chain.limiter?.ceiling) },
      space: chain.space === true,
    },
    measurements: { original: measurements.original === true, processed: measurements.processed === true, timeline: measurements.timeline === true },
  };
}

// The request a provider would receive. history: [{ role: 'user' | 'assistant', text }].
export function buildChatRequest({ id, text, provider = LOCAL_PROVIDER, context, history = [], privateNames = [] }) {
  if (typeof id !== 'string' || !id) fail('A request needs an id.', 'invalid');
  if (!providerById(provider)) fail(`Unknown provider “${String(provider)}”.`, 'invalid');
  const terms = privateTerms(privateNames);
  const request = {
    schema: CHAT_SCHEMA,
    version: CHAT_VERSION,
    kind: 'request',
    id,
    provider,
    context: cleanContext(context),
    history: history
      .filter(turn => (turn.role === 'user' || turn.role === 'assistant') && typeof turn.text === 'string' && turn.text.trim())
      .slice(-MAX_HISTORY)
      .map(turn => ({ role: turn.role, text: redact(turn.text.slice(0, MAX_INPUT), terms) })),
    text: sanitizeUserText(text, terms),
  };
  const problems = findPrivateData(request, terms);
  if (problems.length) fail(`The request was not built because it would contain private data (${problems[0].path} ${problems[0].problem}).`, 'privacy');
  return deepFreeze(request);
}

// --------------------------------------------------------------------------------------- response

const RESPONSE_KEYS = ['schema', 'version', 'kind', 'requestId', 'provider', 'intent', 'context', 'explanation', 'evidence', 'actions', 'risks', 'unsupported', 'cases', 'limitations'];
const CONTEXT_KEYS = ['projectId', 'mediaId', 'chainRevision', 'sampleRate'];
const EVIDENCE_KEYS = ['id', 'label', 'value', 'measuredOn', 'source', 'algorithm', 'sampleRate', 'atSeconds'];
const ACTION_KEYS = ['id', 'title', 'capability', 'status', 'detail', 'risk', 'filters', 'proposal'];
const FILTER_KEYS = ['type', 'frequency', 'gain', 'q'];
const PROPOSAL_KEYS = ['schema', 'version', 'scope', 'edits', 'reason', 'limitations', 'id', 'base', 'analysis'];
const BASE_KEYS = ['chainRevision', 'projectId', 'mediaId'];
const UNSUPPORTED_KEYS = ['capability', 'reason'];

function noUnknown(object, allowed, where) {
  for (const key of Object.keys(object)) if (!allowed.includes(key)) fail(`${where} has an unknown field “${key}”.`, 'invalid');
}

function str(value, where, { max = MAX_TEXT, optional = false } = {}) {
  if (optional && (value === undefined || value === null || value === '')) return null;
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(`${where} must be 1–${max} characters of text.`, 'invalid');
  return value;
}

function list(value, where, max, each) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) fail(`${where} must be a list of at most ${max} items.`, 'invalid');
  return value.map((item, i) => each(item, `${where} ${i + 1}`));
}

function finiteOrNull(value, where) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${where} must be a finite number or null.`, 'invalid');
  return value;
}

function evidenceItem(item, at) {
  if (!isPlain(item)) fail(`${at} must be an object.`, 'invalid');
  noUnknown(item, EVIDENCE_KEYS, at);
  if (!MEASURED_ON.includes(item.measuredOn)) fail(`${at} must say what was measured (${MEASURED_ON.join(', ')}).`, 'invalid');
  if (!EVIDENCE_SOURCES.includes(item.source)) fail(`${at} has an unknown source.`, 'invalid');
  const atSeconds = finiteOrNull(item.atSeconds, `${at} time`);
  if (atSeconds !== null && atSeconds < 0) fail(`${at} time must not be negative.`, 'invalid');
  return {
    id: str(item.id, `${at} id`, { max: 80 }),
    label: str(item.label, `${at} label`, { max: 200 }),
    value: str(item.value, `${at} value`, { max: 600 }),
    measuredOn: item.measuredOn,
    source: item.source,
    algorithm: str(item.algorithm, `${at} algorithm`, { max: 80, optional: true }),
    sampleRate: finiteOrNull(item.sampleRate, `${at} sample rate`),
    atSeconds,
  };
}

function proposalOf(proposal, at, request) {
  if (!isPlain(proposal)) fail(`${at} proposal must be an object.`, 'invalid');
  noUnknown(proposal, PROPOSAL_KEYS, `${at} proposal`);
  const payload = validateEqPayload({ schema: proposal.schema, version: proposal.version, scope: proposal.scope, edits: proposal.edits, reason: proposal.reason, limitations: proposal.limitations });
  if (!isPlain(proposal.base)) fail(`${at} proposal has no base.`, 'invalid');
  noUnknown(proposal.base, BASE_KEYS, `${at} proposal base`);
  const { context } = request;
  // A proposal made against other settings, another project or another track can never be applied here.
  if (proposal.base.chainRevision !== context.chainRevision || (proposal.base.projectId ?? null) !== context.projectId || (proposal.base.mediaId ?? null) !== context.mediaId) {
    fail(`${at} proposal was made for other settings, another project or another track.`, 'mismatch');
  }
  if (proposal.analysis !== null && proposal.analysis !== undefined && !isPlain(proposal.analysis)) fail(`${at} proposal analysis must be an object.`, 'invalid');
  return {
    ...payload,
    id: str(proposal.id, `${at} proposal id`, { max: 80 }),
    base: { chainRevision: proposal.base.chainRevision, projectId: proposal.base.projectId ?? null, mediaId: proposal.base.mediaId ?? null },
    analysis: proposal.analysis ? JSON.parse(JSON.stringify(proposal.analysis)) : null,
  };
}

function actionItem(item, at, request) {
  if (!isPlain(item)) fail(`${at} must be an object.`, 'invalid');
  noUnknown(item, ACTION_KEYS, at);
  const known = capability(item.capability);
  if (!known) fail(`${at} names an unknown capability.`, 'invalid');
  if (!ACTION_STATUSES.includes(item.status)) fail(`${at} has an unknown status.`, 'invalid');
  // The status must be what the registry says: only an executable processor can be available.
  const expected = known.status === 'executable' ? 'available' : known.status;
  if (item.status !== expected) fail(`${at} cannot be “${item.status}”: ${known.label} is ${known.status}.`, 'invalid');
  const available = item.status === 'available';
  if (available && !item.proposal) fail(`${at} is available but carries no validated proposal.`, 'invalid');
  if (!available && item.proposal) fail(`${at} carries a proposal but its processor is not executable.`, 'invalid');
  const filters = list(item.filters, `${at} filter`, 24, (filter, where) => {
    if (!isPlain(filter)) fail(`${where} must be an object.`, 'invalid');
    noUnknown(filter, FILTER_KEYS, where);
    if (typeof filter.type !== 'string') fail(`${where} needs a type.`, 'invalid');
    for (const key of ['frequency', 'gain', 'q']) if (typeof filter[key] !== 'number' || !Number.isFinite(filter[key])) fail(`${where} ${key} must be a finite number.`, 'invalid');
    return { type: filter.type, frequency: filter.frequency, gain: filter.gain, q: filter.q };
  });
  return {
    id: str(item.id, `${at} id`, { max: 80 }),
    title: str(item.title, `${at} title`, { max: 200 }),
    capability: item.capability,
    status: item.status,
    detail: str(item.detail, `${at} detail`, { max: 1000 }),
    risk: str(item.risk, `${at} risk`, { max: 600, optional: true }),
    filters,
    proposal: available ? proposalOf(item.proposal, at, request) : null,
  };
}

// Validates a response against the request it answers. Returns a frozen clean copy or throws.
export function validateChatResponse(raw, { request }) {
  if (!isPlain(raw)) fail('The reply must be an object.', 'invalid');
  noUnknown(raw, RESPONSE_KEYS, 'The reply');
  if (raw.schema !== CHAT_SCHEMA || raw.kind !== 'response') fail('This is not an MPS Co-Producer reply.', 'invalid');
  if (raw.version !== CHAT_VERSION) fail(`Unsupported reply version ${String(raw.version)}.`, 'invalid');
  if (raw.requestId !== request.id) fail('The reply answers another request.', 'mismatch');
  if (raw.provider !== request.provider) fail('The reply comes from another provider than the one asked.', 'mismatch');
  if (!INTENTS.includes(raw.intent)) fail('The reply names an unknown topic.', 'invalid');
  if (!isPlain(raw.context)) fail('The reply has no context.', 'invalid');
  noUnknown(raw.context, CONTEXT_KEYS, 'The reply context');
  for (const key of CONTEXT_KEYS) {
    if ((raw.context[key] ?? null) !== request.context[key]) fail(`The reply was made for another ${key === 'chainRevision' ? 'settings revision' : key}.`, 'mismatch');
  }
  const actions = list(raw.actions, 'Action', MAX_ACTIONS, (item, at) => actionItem(item, at, request));
  const ids = new Set();
  for (const action of actions) {
    if (ids.has(action.id)) fail(`Two actions share the id “${action.id}”.`, 'invalid');
    ids.add(action.id);
  }
  return deepFreeze({
    schema: CHAT_SCHEMA,
    version: CHAT_VERSION,
    kind: 'response',
    requestId: raw.requestId,
    provider: raw.provider,
    intent: raw.intent,
    context: Object.fromEntries(CONTEXT_KEYS.map(key => [key, request.context[key]])),
    explanation: str(raw.explanation, 'The explanation'),
    evidence: list(raw.evidence, 'Evidence', MAX_ITEMS, evidenceItem),
    actions,
    risks: list(raw.risks, 'Risk', MAX_ITEMS, (item, at) => str(item, at, { max: 600 })),
    unsupported: list(raw.unsupported, 'Unsupported item', MAX_ITEMS, (item, at) => {
      if (!isPlain(item)) fail(`${at} must be an object.`, 'invalid');
      noUnknown(item, UNSUPPORTED_KEYS, at);
      if (!capability(item.capability) || isExecutable(item.capability)) fail(`${at} must name a capability that is not executable.`, 'invalid');
      return { capability: item.capability, reason: str(item.reason, `${at} reason`, { max: 600 }) };
    }),
    cases: list(raw.cases, 'Case', 8, (id, at) => {
      if (!caseById(id)) fail(`${at} names an unknown case.`, 'invalid');
      return id;
    }),
    limitations: list(raw.limitations, 'Limitation', MAX_ITEMS, (item, at) => str(item, at, { max: 1000 })),
  });
}

export const KNOWN_CAPABILITIES = Object.freeze(Object.keys(CAPABILITIES));
