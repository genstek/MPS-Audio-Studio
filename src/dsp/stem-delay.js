// Per-stem stereo or ping-pong delay (LAS-259), an echo send of one stem. Off by default.
//   trim ─┬→ width → pan ───────────────────────────────→ gate → meter → bus     (the direct sound)
//         └→ SEND (0–100 %, can be automated) → DELAY → low cut, high cut → WET ─→ gate
// The direct sound is never changed: the echoes are added after its pan, so a centred lead stays
// centred and mute, solo and the meter cover the strip with its echoes.
//   stereo     left and right each repeat themselves, with their own time
//   ping-pong  the stem folded to mono repeats on alternating sides, starting with `first`
// The first echo has the full wet level and every later one is `feedback` times the one before. The
// filters are outside the loop, so repeats do not get duller. A mono stem feeds both sides alike.
// createStemDelay() is the only implementation: the live AudioWorklet and the export both run it.
import { highpassCoefficients, lowpassCoefficients } from './stem-width.js';

export class StemDelayError extends Error {}

export const DELAY_LIMITS = Object.freeze({ leftMs: [1, 1500], rightMs: [1, 1500], feedback: [0, 0.8], lowCutHz: [20, 1000], highCutHz: [1000, 20000], wetDb: [-40, 0], send: [0, 1] });
export const DEFAULT_DELAY = Object.freeze({ enabled: false, mode: 'pingpong', first: 'left', leftMs: 375, rightMs: 375, feedback: 0.35, lowCutHz: 200, highCutHz: 6000, wetDb: -12, send: 1 });
const LABELS = { leftMs: 'left time', rightMs: 'right time', feedback: 'feedback', lowCutHz: 'low cut', highCutHz: 'high cut', wetDb: 'echo level', send: 'send' };
const SWITCH_SECONDS = 0.005; // fade around a change of times, routing or filters
const TAIL_FLOOR = 0.001; // −60 dB
const RING_SECONDS = 0.05; // what the return filters add after the last echo

export function validateStemDelay(input) {
  if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input))) throw new StemDelayError('The delay settings are not valid.');
  const out = { ...DEFAULT_DELAY };
  for (const key of Object.keys(out)) if (input?.[key] !== undefined) out[key] = input[key];
  if (typeof out.enabled !== 'boolean') throw new StemDelayError('Delay on/off must be true or false.');
  if (out.mode !== 'stereo' && out.mode !== 'pingpong') throw new StemDelayError('The delay must be stereo or ping-pong.');
  if (out.first !== 'left' && out.first !== 'right') throw new StemDelayError('The first echo must be left or right.');
  for (const [key, [min, max]] of Object.entries(DELAY_LIMITS)) {
    if (typeof out[key] !== 'number' || !Number.isFinite(out[key]) || out[key] < min || out[key] > max) throw new StemDelayError(`The delay's ${LABELS[key]} must be between ${min} and ${max}.`);
  }
  return out;
}

export const wetGain = settings => 10 ** (settings.wetDb / 20);

// Seconds of echo after the last sound went in, until the repeats are 60 dB under the first one. The
// limits above keep this under 50 s, so an export never has to cut a tail short.
export function delayTailSeconds(settings) {
  if (!settings.enabled) return 0;
  const { mode, first, leftMs, rightMs, feedback } = settings;
  const echoes = feedback > 0 ? 1 + Math.ceil(Math.log(TAIL_FLOOR) / Math.log(feedback)) : 1;
  const [one, other] = first === 'left' ? [leftMs, rightMs] : [rightMs, leftMs];
  const ms = mode === 'stereo' ? echoes * Math.max(leftMs, rightMs) : Math.ceil(echoes / 2) * one + Math.floor(echoes / 2) * other;
  return ms / 1000 + RING_SECONDS;
}

export function createStemDelay(initial, sampleRate) {
  const size = Math.ceil((DELAY_LIMITS.leftMs[1] / 1000) * sampleRate) + 1;
  const lines = [new Float32Array(size), new Float32Array(size)];
  const filters = [new Float64Array(4), new Float64Array(4)]; // low cut z1 z2, high cut z1 z2
  const step = 1 / Math.max(1, Math.round(SWITCH_SECONDS * sampleRate));
  let write = 0, frames, feedback, pingpong, first, lowCut, highCut;
  let level = 1, waiting = null; // fading out for settings that wait, then in again
  // Frames in a row without input or stored sound. At `size` the lines are empty; the filters ring a little
  // longer, and at `idle` there is nothing left to compute.
  const idle = size + Math.ceil(RING_SECONDS * sampleRate);
  let still = idle;

  function apply(settings) {
    frames = [settings.leftMs, settings.rightMs].map(ms => Math.max(1, Math.round((ms / 1000) * sampleRate)));
    feedback = settings.feedback;
    pingpong = settings.mode === 'pingpong';
    first = settings.first === 'left' ? 0 : 1;
    lowCut = highpassCoefficients(settings.lowCutHz, sampleRate, Math.SQRT1_2);
    highCut = lowpassCoefficients(settings.highCutHz, sampleRate, Math.SQRT1_2);
  }
  apply(validateStemDelay(initial));

  function filter(x, z) {
    const a = lowCut.b0 * x + z[0];
    z[0] = lowCut.b1 * x - lowCut.a1 * a + z[1];
    z[1] = lowCut.b2 * x - lowCut.a2 * a;
    const y = highCut.b0 * a + z[2];
    z[2] = highCut.b1 * a - highCut.a1 * y + z[3];
    z[3] = highCut.b2 * a - highCut.a2 * y;
    return y;
  }
  const clean = v => (v > 1e-15 || v < -1e-15 ? v : 0); // no denormals; a non-number becomes silence too

  return {
    // New settings are heard after a 5 ms fade out and in, so a changed time does not click. What is
    // stored fades too: a seam in the line would click one delay later, and again on every repeat.
    setSettings(settings) { waiting = validateStemDelay(settings); },
    // Forgets every stored echo (a new start, seek or pause).
    reset() {
      for (const line of lines) line.fill(0);
      for (const z of filters) z.fill(0);
      still = idle;
    },
    // left, right: input (after the send); outLeft, outRight: the echoes only, without the wet level.
    process(left, right, outLeft, outRight, count) {
      const [lineLeft, lineRight] = lines;
      for (let n = 0; n < count; n++) {
        if (waiting) {
          level -= step;
          if (level <= 0) { level = 0; apply(waiting); waiting = null; }
        } else if (level < 1) level = Math.min(1, level + step);
        const inLeft = Number.isFinite(left[n]) ? left[n] : 0, inRight = Number.isFinite(right[n]) ? right[n] : 0;
        if (inLeft !== 0 || inRight !== 0) still = 0;
        if (still >= idle) { outLeft[n] = 0; outRight[n] = 0; continue; }
        const echoLeft = lineLeft[(write - frames[0] + size) % size], echoRight = lineRight[(write - frames[1] + size) % size];
        if (pingpong) {
          const mono = (inLeft + inRight) / 2;
          lineLeft[write] = clean(level * ((first === 0 ? mono : 0) + feedback * echoRight));
          lineRight[write] = clean(level * ((first === 1 ? mono : 0) + feedback * echoLeft));
        } else {
          lineLeft[write] = clean(level * (inLeft + feedback * echoLeft));
          lineRight[write] = clean(level * (inRight + feedback * echoRight));
        }
        still = lineLeft[write] === 0 && lineRight[write] === 0 ? still + 1 : 0;
        write = write + 1 === size ? 0 : write + 1;
        outLeft[n] = level * filter(echoLeft, filters[0]);
        outRight[n] = level * filter(echoRight, filters[1]);
        if (still >= idle) for (const z of filters) z.fill(0);
      }
    },
  };
}

// The echoes of a whole strip, wet level included. channels: the stem after its chain and gain (1 or
// 2), session-long (silence after the stem leaves room for the tail); sends: the send of every frame,
// or null for the constant setting.
export function renderStemDelay(channels, settings, sampleRate, sends = null) {
  const params = validateStemDelay(settings);
  const count = channels[0].length;
  const [left, right] = [channels[0], channels[1] ?? channels[0]].map(channel => Float32Array.from(channel, (v, n) => v * (sends ? sends[n] : params.send)));
  const out = [new Float32Array(count), new Float32Array(count)];
  createStemDelay(params, sampleRate).process(left, right, out[0], out[1], count);
  const wet = wetGain(params);
  return out.map(channel => channel.map(v => v * wet));
}
