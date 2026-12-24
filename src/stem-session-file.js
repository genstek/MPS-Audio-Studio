import { ChainParamsError, validateChain } from './dsp/chain-params.js';
import { StemAutomationError, validateAutomation } from './dsp/stem-automation.js';
import { StemDelayError, validateStemDelay } from './dsp/stem-delay.js';
import { StemDepthError, validateStemDepth } from './dsp/stem-depth.js';
import { StemWidthError, validateStemWidth } from './dsp/stem-width.js';

// Stem session files (LAS-35): the settings of a stem session for recall, versioned JSON
// (schema mps-stem-session v1). Stems are identified by the SHA-256 of their files, so settings are
// applied only to the exact stems they were made for; the audio itself is never stored in the file.
export const STEM_SESSION_SCHEMA = 'mps-stem-session';
export const STEM_SESSION_VERSION = 1;

export class StemSessionFileError extends Error {}

// A strip's own identity (LAS-256), kept in project and session files: two strips playing the same
// WAV stay apart, whatever order they are loaded in. Files saved before it existed have none (null).
export const cleanTrackId = value => (typeof value === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(value) ? value : null);

// Puts saved strip settings on a loaded stem: the one recall path for projects and session files. A delay
// or depth that cannot start stays off and everything else is restored; the reasons are returned.
export async function applyStrip(session, id, entry) {
  if (entry.trackId) session.setTrackId(id, entry.trackId);
  session.setOffset(id, entry.offset);
  session.setGain(id, entry.gainDb);
  session.setPan(id, entry.pan);
  session.setWidth(id, entry.width);
  session.setAutomation(id, entry.automation);
  const problems = [];
  for (const [set, settings] of [['setDelay', entry.delay], ['setDepth', entry.depth]]) {
    try { await session[set](id, settings); } catch (failure) { problems.push(failure.message); }
  }
  session.setMute(id, entry.mute);
  session.setSolo(id, entry.solo);
  await session.setChain(id, entry.chain, entry.chainLabel);
  return problems;
}

const STRIP_FIELDS = ['offset', 'gainDb', 'pan'];

export function serializeStemSession(stems, master) {
  return `${JSON.stringify({
    schema: STEM_SESSION_SCHEMA,
    version: STEM_SESSION_VERSION,
    master: validateChain(master),
    stems: stems.map(s => ({ name: s.name, trackId: cleanTrackId(s.trackId), sha256: s.sha256, offset: s.offset, gainDb: s.gainDb, pan: s.pan, mute: s.mute, solo: s.solo, chainLabel: s.chainLabel, chain: validateChain(s.params), width: validateStemWidth(s.width), automation: validateAutomation(s.automation), delay: validateStemDelay(s.delay), depth: validateStemDepth(s.depth) })),
  }, null, 2)}\n`;
}

export function parseStemSession(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw new StemSessionFileError('The file is not valid JSON.'); }
  if (!parsed || parsed.schema !== STEM_SESSION_SCHEMA) throw new StemSessionFileError('The file is not an MPS stem session.');
  if (parsed.version > STEM_SESSION_VERSION) throw new StemSessionFileError(`This session was saved by a newer studio (${STEM_SESSION_SCHEMA} v${parsed.version}); update the studio to open it.`);
  if (parsed.version !== STEM_SESSION_VERSION || !Array.isArray(parsed.stems)) throw new StemSessionFileError('The stem session has no valid version or stem list.');
  try {
    const master = validateChain(parsed.master);
    const stems = parsed.stems.map((s, i) => {
      if (typeof s.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(s.sha256)) throw new StemSessionFileError(`Stem ${i + 1} has no valid checksum.`);
      for (const key of STRIP_FIELDS) if (typeof s[key] !== 'number' || !Number.isFinite(s[key])) throw new StemSessionFileError(`Stem ${i + 1}: ${key} must be a number.`);
      if (s.offset < 0 || s.offset > 600 || s.gainDb < -24 || s.gainDb > 12 || s.pan < -1 || s.pan > 1) throw new StemSessionFileError(`Stem ${i + 1} has an offset, gain or pan outside the supported range.`);
      return { name: String(s.name ?? `Stem ${i + 1}`), trackId: cleanTrackId(s.trackId), sha256: s.sha256, offset: s.offset, gainDb: s.gainDb, pan: s.pan, mute: Boolean(s.mute), solo: Boolean(s.solo), chainLabel: String(s.chainLabel ?? 'from session file'), chain: validateChain(s.chain), width: validateStemWidth(s.width), automation: validateAutomation(s.automation), delay: validateStemDelay(s.delay), depth: validateStemDepth(s.depth) };
    });
    return { master, stems };
  } catch (failure) {
    if (failure instanceof StemAutomationError) throw new StemSessionFileError(`The session's stem automation is invalid: ${failure.message}`);
    if (failure instanceof StemDelayError) throw new StemSessionFileError(`The session's stem delay settings are invalid: ${failure.message}`);
    if (failure instanceof StemDepthError) throw new StemSessionFileError(`The session's stem depth settings are invalid: ${failure.message}`);
    if (failure instanceof StemWidthError) throw new StemSessionFileError(`The session's stem width settings are invalid: ${failure.message}`);
    if (failure instanceof ChainParamsError) throw new StemSessionFileError(`The session's settings are invalid: ${failure.message}`);
    throw failure;
  }
}

// Pairs saved stems with loaded ones by checksum: { matched: [{ loadedId, saved }], missing: [names] }.
export function matchStems(saved, loaded) {
  // One-to-one (LAS-254): identical WAVs loaded twice are separate strips. An entry claims the strip
  // it was saved from (same track ID and checksum, LAS-256); the others then claim the first
  // unclaimed loaded stem with their checksum, in order.
  const matched = [];
  const missing = [];
  const claimed = new Set();
  const own = saved.map(entry => {
    const stem = entry.trackId && loaded.find(l => l.trackId === entry.trackId && l.sha256 === entry.sha256 && !claimed.has(l.id));
    if (stem) claimed.add(stem.id);
    return stem || null;
  });
  for (const [i, entry] of saved.entries()) {
    const stem = own[i] ?? loaded.find(l => l.sha256 === entry.sha256 && !claimed.has(l.id));
    if (stem) claimed.add(stem.id);
    if (stem) matched.push({ loadedId: stem.id, saved: entry });
    else missing.push(entry.name);
  }
  return { matched, missing };
}
