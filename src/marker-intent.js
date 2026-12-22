// Artistic intent on timeline markers (LAS-173, IA-13). A marker is only an observation; the person
// who made the music can say "this is deliberate". That note is kept with the project, matched to the
// same kind of observation in the same part of the track when the file is analysed again, and used to
// keep the marker out of the advice. It never hides the measurement, and it never touches the sound.
export class MarkerIntentError extends Error {}

export const INTENT_KINDS = Object.freeze(['spectral-shift', 'phase-risk', 'balance-offset', 'loudness-step']);
export const MAX_INTENTS = 200;
const MAX_SECONDS = 24 * 3600;

export const intentOf = marker => ({ kind: marker.kind, band: marker.band ?? null, side: marker.side ?? null, start: marker.start, end: marker.end });

// The same observation: same kind, band and side, sharing at least half of the shorter time range (a
// new analysis may move a marker's edges by a hop).
export function covers(intent, marker) {
  if (intent.kind !== marker.kind || intent.band !== (marker.band ?? null) || intent.side !== (marker.side ?? null)) return false;
  const shared = Math.min(intent.end, marker.end) - Math.max(intent.start, marker.start);
  const shorter = Math.min(intent.end - intent.start, marker.end - marker.start);
  return shorter > 0 ? shared >= shorter / 2 : shared >= 0;
}
export const isIntentional = (marker, intents) => intents.some(intent => covers(intent, marker));

export function toggleIntent(intents, marker) {
  if (isIntentional(marker, intents)) return intents.filter(intent => !covers(intent, marker));
  return [...intents, intentOf(marker)].slice(-MAX_INTENTS);
}

// From a project file. Missing means none (projects saved before this existed).
export function validateIntents(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > MAX_INTENTS) throw new MarkerIntentError('marker notes are not a valid list.');
  return input.map((entry, i) => {
    const text = v => v === null || (typeof v === 'string' && /^[A-Za-z-]{1,24}$/.test(v));
    if (!entry || typeof entry !== 'object' || !INTENT_KINDS.includes(entry.kind) || !text(entry.band ?? null) || !text(entry.side ?? null)
      || !Number.isFinite(entry.start) || !Number.isFinite(entry.end) || entry.start < 0 || entry.end < entry.start || entry.end > MAX_SECONDS) {
      throw new MarkerIntentError(`marker note ${i + 1} is invalid.`);
    }
    return { kind: entry.kind, band: entry.band ?? null, side: entry.side ?? null, start: entry.start, end: entry.end };
  });
}
