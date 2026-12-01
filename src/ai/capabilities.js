// LAS-120: what the AI Co-Producer may offer, per processor or feature. Only an `executable` entry can
// become an interactive action (Preview / Apply); the chat contract (chat-contract.js) refuses any
// other entry marked available, so neither the local mode nor a future provider can invent one.
//   executable — a validated implementation exists and the chat can preview and apply it explicitly
//   manual     — the processor exists in MPS, but only the user sets it; the chat can only explain
//   planned    — no processor exists yet; the chat says so instead of pretending
export const CAPABILITY_REGISTRY_VERSION = 'mps-ai-capabilities-1';
export const CAPABILITY_STATUSES = Object.freeze(['executable', 'manual', 'planned']);

const entry = (label, status, detail, followUp = null) => Object.freeze({ label, status, detail, followUp });

export const CAPABILITIES = Object.freeze({
  'master-eq': entry('Master parametric EQ', 'executable', 'Validated EQ proposals (mps-ai-eq-proposal v1): Preview (B), Current (A) at matched level, Apply as one undo step, Reject, Undo.'),
  compressor: entry('Compressor (Dynamics)', 'manual', 'The compressor processes audio, but the Co-Producer cannot propose its settings yet. Open Edit dynamics to set it.', 'LAS-119'),
  limiter: entry('Limiter', 'manual', 'The limiter processes audio, but the Co-Producer cannot propose its settings yet. Open Edit limiter to set the ceiling and input gain.', 'LAS-119'),
  space: entry('Space (reverb)', 'manual', 'Space processes audio, but the Co-Producer cannot propose its settings yet. Open Edit space to set it.', 'LAS-119'),
  'stem-width': entry('Per-stem width with protected bass', 'manual', 'Opt-in per-stem M/S width in the Stems mixer (LAS-128 slice 1), set by hand. The Co-Producer cannot propose it yet.', 'LAS-128'),
  'export-format': entry('Export sample rate and bit depth', 'manual', 'The Export dialog can convert to 44.1, 48, 88.2 or 96 kHz and write 24-bit PCM or 16-bit PCM with TPDF dither.'),
  'master-width': entry('Master stereo width / mid-side', 'planned', 'No master width or mid-side processor exists in MPS yet.', 'M5 DSP'),
  'de-esser': entry('De-esser', 'planned', 'No de-esser exists in MPS yet, so sibilance cannot be reduced only where it occurs.', 'M5 DSP'),
  'dynamic-eq': entry('Dynamic EQ', 'planned', 'No dynamic EQ exists in MPS yet; the EQ is static and acts on the whole track.', 'M5 DSP'),
  'section-eq': entry('Section (time-range) EQ or automation', 'planned', 'Processing cannot yet be limited to one section of the track; every setting applies to the whole file.', 'M5 DSP'),
  'auto-pan': entry('Automatic pan or balance correction', 'planned', 'Not offered: an intentional pan, movement or one-sided instrument is not a defect and is never auto-centred.'),
  'stem-analysis': entry('Per-stem measurements in chat', 'planned', 'The Co-Producer measures the imported track only; stems are not measured or isolated here yet.', 'LAS-122'),
  'provider-chat': entry('Replies from an external AI model', 'planned', 'OpenAI, Claude, Gemini and Grok are not connected. Server-side adapters with per-request consent come in LAS-121.', 'LAS-121'),
});

export const capability = id => (Object.hasOwn(CAPABILITIES, id) ? CAPABILITIES[id] : null);
export const isExecutable = id => capability(id)?.status === 'executable';
