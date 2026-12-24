import { SUPPORTED_RATES } from '../dsp/resample.js';
import { validateEqPayload } from './eq-proposal.js';
import { ANALYSIS_VERSION } from '../dsp/analysis.js';
import { buildMeasurementContext } from '../analysis-report.js';
import { isIntentional } from '../marker-intent.js';

// LAS-120 (M1): versioned, provider-independent contract of the AI Co-Producer chat. In M1 only the
// on-device "Local analysis" responder answers; it is deterministic and uses only measurements the
// app made itself. No provider is called, no key exists, nothing leaves the device. The shapes here
// are what a later provider adapter (LAS-121) must accept and return, and what it must be refused.
export const CHAT_SCHEMA = 'mps-ai-chat';
export const CHAT_VERSION = 1;
export const MAX_USER_TEXT = 2000;

// Provider registry. Only `local` can answer in M1; the rest are shown truthfully as not connected.
export const PROVIDERS = Object.freeze([
  { id: 'local', label: 'Local analysis (no AI model)', connected: true, status: 'On this device · deterministic, no AI model' },
  { id: 'openai', label: 'OpenAI', connected: false, status: 'Not connected — integration in LAS-121' },
  { id: 'anthropic', label: 'Claude', connected: false, status: 'Not connected — integration in LAS-121' },
  { id: 'google-gemini', label: 'Gemini', connected: false, status: 'Not connected — integration in LAS-121' },
  { id: 'xai-grok', label: 'Grok', connected: false, status: 'Not connected — integration in LAS-121' },
]);
export const providerById = id => PROVIDERS.find(p => p.id === id) ?? null;

// What the studio can and cannot actually do, so replies never offer a processor that does not exist.
// `executable` = a validated proposal path with Preview / Apply / Undo exists in the app today.
export const CAPABILITIES = Object.freeze({
  'master-eq': { label: 'Master EQ (parametric, 24 bands per channel)', available: true, executable: true, where: 'AI Co-Producer or Suggestions in the Master panel' },
  'dynamic-eq': { label: 'Dynamic EQ bands', available: true, executable: false, where: 'Mixer → Edit EQ → Dynamic (manual)' },
  'tone-eq': { label: 'Tone EQ (broad lows, mids and air)', available: true, executable: false, where: 'Mixer → Edit tone (manual)' },
  'master-compressor': { label: 'Master compressor', available: true, executable: false, where: 'Mixer → Edit compressor (manual)' },
  'de-esser': { label: 'De-esser', available: true, executable: false, where: 'Mixer → Edit de-esser (manual)' },
  multiband: { label: 'Multiband compression', available: true, executable: false, where: 'Mixer → Edit multiband (manual)' },
  saturation: { label: 'Saturation', available: true, executable: false, where: 'Mixer → Edit saturation (manual)' },
  bass: { label: 'Bass enhancement (harmonics of the low end)', available: true, executable: false, where: 'Mixer → Edit bass (manual)' },
  'master-space': { label: 'Space (algorithmic reverb)', available: true, executable: false, where: 'Mixer → Edit space (manual)' },
  'master-limiter': { label: 'Master limiter (true-peak ceiling)', available: true, executable: false, where: 'Mixer → Edit limiter (manual)' },
  'stem-width': { label: 'Per-stem stereo width (LAS-128)', available: true, executable: false, where: 'Stems mixer → width per stem (manual)' },
  'export-resample': { label: 'Export sample-rate conversion', available: true, executable: false, where: `Export: ${SUPPORTED_RATES.map(r => `${r / 1000} kHz`).join(', ')}` },
  'master-width': { label: 'Master stereo width / M-S processing', available: false, planned: 'M5 (separate DSP PR)' },
  automation: { label: 'Parameter automation / section-specific processing', available: false, planned: 'M5 (separate DSP PR)' },
  'section-analysis': { label: 'Time-resolved (per-section) spectral and stereo analysis', available: true, executable: false, where: 'Analyze → Timeline (original file, 2 s windows)' },
});

// Small, versioned case library (reasoning patterns from docs/audio-engineering, not presets).
export const CASES = Object.freeze({
  'MAYAK-3:08': { title: 'Mayak, bridge near 3:08', lesson: 'A measured spectral dip can be the arrangement (instruments leaving), not an EQ fault; a broad master boost did not fix it.', source: 'docs/audio-engineering/MASTERING_HISTORY_AUDIT_2026-11-12.md' },
  'MAYAK-PAN': { title: 'Mayak, guitar panning', lesson: 'Deliberate guitar panning is an artistic choice, not a phase defect to re-centre.', source: 'docs/audio-engineering/MASTERING_HISTORY_AUDIT_2026-11-12.md' },
  'POBUD-V5-STAGE': { title: 'Pobud eshche V5, stem staging', lesson: 'Keep lead vocal and bass anchored in the centre; widen chosen instruments per stem and per band, not the whole mix. Whole-track correlation does not prove depth or mono safety per section.', source: 'docs/audio-engineering/POBUD_ESHCHE_V5_CASE_STUDY.md' },
  'POBUD-V5-96K': { title: 'Pobud eshche V5 at 96 kHz', lesson: 'Upsampling a 48 kHz master to 96 kHz is a format choice; it adds no new musical content above the original band limit.', source: 'docs/audio-engineering/POBUD_ESHCHE_V5_CASE_STUDY.md' },
  'LISTENED-PREFERENCE': { title: 'Listener approval', lesson: 'A version the listener approved is that listener’s preference, not a universal target curve.', source: 'docs/audio-engineering/MASTERING_HISTORY_AUDIT_2026-11-12.md' },
});

// Evidence kinds a reply may carry (spec #107 §0). The local responder only produces MEASURED,
// CAPABILITY and UNKNOWN; LISTENED/REPORTED are reserved for later milestones.
export const EVIDENCE_KINDS = ['measured', 'capability', 'case', 'unknown'];

// Builds the chat context from app state. Identities are opaque ids; the file name, bytes and
// samples are never copied in. `analysis` = { file, report } of the Analyze dialog (original file);
// `measurement` = { mediaId, revision, report: { original, processed, sampleRate } } of the chat's own
// original-vs-processed render. Either is ignored when it belongs to another file or chain.
export function buildChatContext({ track = null, file = null, analysis = null, measurement = null, chainParams = null, chainRevision = null, projectId = null, mediaId = null, stemCount = 0, intents = [] }) {
  const original = analysis && analysis.file === file && file ? analysis.report : null;
  const processedFresh = measurement && measurement.mediaId === mediaId && measurement.revision === chainRevision ? measurement.report : null;
  const timeline = original?.timeline ?? null;
  return {
    projectId,
    mediaId,
    chainRevision,
    track: track ? { loaded: true, sampleRate: track.sampleRate, channels: track.channels, durationSeconds: track.duration } : { loaded: false },
    stemCount,
    eqEnabled: chainParams ? chainParams.eq?.enabled !== false : null,
    limiterCeilingDbtp: chainParams?.limiter?.enabled ? chainParams.limiter.ceiling : null,
    chainParams,
    analysis: original ? { source: 'original', algorithm: original.version ?? ANALYSIS_VERSION, report: original, provenance: buildMeasurementContext(original) } : null,
    // Markers the user called intentional: kept in the measurement, left out of the advice.
    intentionalMarkers: timeline ? timeline.markers.filter(m => isIntentional(m, intents)).map(m => m.id) : [],
    measurement: processedFresh ? { algorithm: processedFresh.processed?.version ?? ANALYSIS_VERSION, report: processedFresh } : null,
    measurementStale: Boolean(measurement && measurement.mediaId === mediaId && measurement.revision !== chainRevision),
  };
}

// The identity a reply was made for. A reply for another key is stale.
export const contextKey = context => [context?.projectId ?? '-', context?.mediaId ?? '-', context?.chainRevision ?? '-'].join('|');

const finite = v => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const metrics = report => (report ? {
  integratedLufs: finite(report.loudness?.integratedLufs),
  rangeLu: finite(report.loudness?.rangeLu),
  truePeakDbtp: finite(report.peaks?.truePeakDbtp),
  samplePeakDbfs: finite(report.peaks?.samplePeakDbfs),
  correlation: finite(report.stereo?.correlation),
  octaveBandsDb: (report.spectrum?.bands ?? []).map(b => [b.centreHz, finite(b.levelDb)]),
} : null);

// The ONLY shape a future provider adapter may receive (LAS-121), and only after the user has seen
// and approved it for that request. It holds the typed text and rounded measurement numbers: no
// file name, no bytes, no samples, no project content or history. M1 builds it for the consent
// preview and for tests; nothing sends it.
export function outboundPreview(context, userText) {
  const text = String(userText ?? '').slice(0, MAX_USER_TEXT);
  return {
    schema: `${CHAT_SCHEMA}-request`,
    version: CHAT_VERSION,
    userText: text,
    context: {
      track: context.track.loaded ? { sampleRate: context.track.sampleRate, channels: context.track.channels, durationSeconds: finite(context.track.durationSeconds) } : null,
      stemCount: context.stemCount,
      chainRevision: context.chainRevision,
      original: metrics(context.analysis?.report ?? context.measurement?.report.original ?? null),
      processed: metrics(context.measurement?.report.processed ?? null),
      capabilities: Object.entries(CAPABILITIES).map(([id, c]) => ({ id, available: c.available, executable: Boolean(c.executable) })),
    },
  };
}

export class ChatContractError extends Error {}
const isText = (v, max = 4000) => typeof v === 'string' && v.length <= max;

// Validates a reply (local now, provider-origin later). Unknown top-level fields are refused; an
// action may only claim `executable` for a capability that really is executable.
const REPLY_KEYS = ['schema', 'version', 'provider', 'intent', 'explanation', 'evidence', 'actions', 'risks', 'unsupported', 'cases', 'context'];
export function validateReply(reply, { requireConnected = true } = {}) {
  const fail = m => { throw new ChatContractError(m); };
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) fail('A reply must be an object.');
  for (const key of Object.keys(reply)) if (!REPLY_KEYS.includes(key)) fail(`Unknown reply field “${key}”.`);
  if (reply.schema !== `${CHAT_SCHEMA}-reply` || reply.version !== CHAT_VERSION) fail('Unsupported reply schema.');
  if (!providerById(reply.provider) || (requireConnected && !providerById(reply.provider).connected)) fail('The reply names a provider that is not connected.');
  if (!isText(reply.explanation) || !reply.explanation.trim()) fail('A reply needs an explanation.');
  for (const field of ['evidence', 'actions', 'risks', 'unsupported', 'cases']) if (!Array.isArray(reply[field])) fail(`Reply ${field} must be a list.`);
  for (const e of reply.evidence) {
    if (!EVIDENCE_KINDS.includes(e.kind) || !isText(e.label, 200) || !isText(e.value, 400)) fail('Malformed evidence.');
    if (e.atSeconds !== undefined && (!Number.isFinite(e.atSeconds) || e.atSeconds < 0)) fail('Invalid track position.');
    if (e.kind === 'measured' && !(e.provenance && ['original', 'processed'].includes(e.provenance.source) && isText(e.provenance.algorithm, 80))) fail('Measured evidence needs provenance.');
  }
  for (const a of reply.actions) {
    const capability = CAPABILITIES[a.capability];
    if (!capability) fail(`Unknown capability “${a.capability}”.`);
    if (a.executable && !capability.executable) fail(`${capability.label} has no validated apply path.`);
    if (a.executable) {
      if (!a.proposal?.base || typeof a.proposal.id !== 'string') fail('Executable EQ needs a proposal tied to the track and settings.');
      const { schema, version, scope, edits, reason, limitations } = a.proposal;
      validateEqPayload({ schema, version, scope, edits, reason, limitations });
    }
  }
  for (const id of reply.cases) if (!CASES[id]) fail(`Unknown case “${id}”.`);
  return reply;
}
