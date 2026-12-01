import { chainRevision } from './eq-proposal.js';

// LAS-120: the facts the Co-Producer may use about the current session, built from app state. Only
// opaque ids, the chain revision, decoded metadata, counts and on/off states: never a file name.
const round = (value, digits) => (typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(digits)) : null);

export function summarizeChain(params) {
  if (!params) return null;
  const active = channel => (params.eq?.[channel] ?? []).filter(band => band.enabled).length;
  return {
    eq: { enabled: params.eq?.enabled === true, mode: params.eq?.mode === 'independent' ? 'independent' : 'link', activeBands: Math.max(active('left'), active('right')) },
    compressor: params.compressor?.enabled === true,
    limiter: { enabled: params.limiter?.enabled === true, ceiling: params.limiter?.ceiling ?? null },
    space: params.space?.enabled === true,
  };
}

// track: the decoded metadata ({ sampleRate, channels, duration }); measurements: which measurements
// of the current track and settings exist ({ original, processed, timeline } booleans).
export function buildChatContext({ projectId = null, mediaId = null, track = null, chain = null, stemCount = 0, measurements = {} }) {
  return {
    projectId: projectId ?? null,
    mediaId: track ? mediaId ?? null : null,
    chainRevision: chain ? chainRevision(chain) : null,
    sampleRate: track ? round(track.sampleRate, 0) : null,
    channels: track ? track.channels ?? null : null,
    durationSeconds: track ? round(track.duration, 3) : null,
    stemCount: Number.isInteger(stemCount) ? stemCount : 0,
    chain: summarizeChain(chain),
    measurements: { original: measurements.original === true, processed: measurements.processed === true, timeline: measurements.timeline === true },
  };
}

// A reply is valid only for the project, track, stem set and settings it was made for.
export function contextFingerprint(context) {
  if (!context) return null;
  return [context.projectId ?? '-', context.mediaId ?? '-', context.chainRevision ?? '-', context.stemCount ?? 0].join('|');
}

// What changed between two contexts, the most significant first; null when nothing that matters did.
export function describeChange(previous, next) {
  if (!previous || !next) return null;
  if ((previous.projectId ?? null) !== (next.projectId ?? null)) return 'project';
  if ((previous.mediaId ?? null) !== (next.mediaId ?? null)) return 'media';
  if ((previous.stemCount ?? 0) !== (next.stemCount ?? 0)) return 'stems';
  if ((previous.chainRevision ?? null) !== (next.chainRevision ?? null)) return 'settings';
  return null;
}
