import { isDynamic } from './dynamic-band.js';
import { SLOW_ATTACK_SECONDS, SLOW_RELEASE, renderChain, spaceTailSeconds } from './chain.js';
import { MULTIBAND_BANDS } from './multiband.js';

// Renders one section of a track with the mastering chain as it sounds inside the whole-track
// render (LAS-31), without rendering the whole track. The chain's level detectors carry memory,
// so rendering starts a pre-roll earlier: at least MIN_PRE_ROLL_SECONDS and five of the slowest
// attack/release time constants, after which an earlier state difference has decayed below
// e^-5 (under 1 %). Space (LAS-64) also carries sound from before the section: its pre-delay plus
// its decay (RT60, the time to fall by 60 dB) is added, so reverb started earlier is in the section
// as it is in the whole-track render. A short post-roll lets the limiter's look-ahead see the
// audio that follows.
export const MIN_PRE_ROLL_SECONDS = 3;
export const POST_ROLL_SECONDS = 0.01;

export function preRollSeconds(params) {
  const { attack, release, mode } = params.compressor;
  const staged = mode === 'opto' || mode === 'bus'; // with a slow stage behind Attack and Release
  const slowest = Math.max(attack / 1000, (staged ? SLOW_RELEASE : 1) * (release / 1000), staged ? SLOW_ATTACK_SECONDS : 0, params.limiter.release / 1000,
    ...(params.eq.enabled ? [...params.eq.left, ...params.eq.right].filter(isDynamic).map(band => Math.max(band.dynamic.attackMs, band.dynamic.releaseMs) / 1000) : []),
    ...(params.multiband.enabled ? MULTIBAND_BANDS.map(name => Math.max(params.multiband[name].attackMs, params.multiband[name].releaseMs) / 1000) : []));
  return Math.max(MIN_PRE_ROLL_SECONDS, 5 * slowest + spaceTailSeconds(params));
}

// channels: the whole track; { start, end } in seconds. Returns renderChain's result with the
// section's samples only (sample n of the section lines up with source sample start·fs + n).
export function renderSegment(params, channels, sampleRate, { start, end }, options) {
  const frames = channels[0].length;
  const first = Math.max(0, Math.floor(start * sampleRate));
  const last = Math.min(frames, Math.floor(end * sampleRate));
  const from = Math.max(0, first - Math.ceil(preRollSeconds(params) * sampleRate));
  const to = Math.min(frames, last + Math.ceil(POST_ROLL_SECONDS * sampleRate));
  const rendered = renderChain(params, channels.map(channel => channel.subarray(from, to)), sampleRate, options);
  return { ...rendered, channels: rendered.channels.map(channel => channel.subarray(first - from, last - from)), preRoll: (first - from) / sampleRate };
}
