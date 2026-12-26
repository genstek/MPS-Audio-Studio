// Per-stem depth (LAS-260): front to back on the stage, made of early reflections. Off by default.
//   trim ─┬→ width → pan ─────────────────────────────────────────→ gate → meter → bus  (direct sound)
//         └→ AMOUNT (0 front – 1 back) → PRE-DELAY + REFLECTIONS → low cut, high cut → LEVEL → gate
// The direct sound is never changed: the further back, the more reflections beside it. Pan stays what
// it is, and nothing here moves a sound up or down (depth is not elevation).
// The reflections are twelve fixed taps, six per side, never fed back, so the tail is short and ends.
// Every tap of one side has its own time, which keeps a mono fold-down from cancelling. The taps of a
// side have an energy of 1 together: at level 0 dB and amount 1 they are as strong as what goes in.
// Taps alternate between the stem's own and its other side; a mono stem feeds both sides alike.
// createStemDepth() is the only implementation: the live AudioWorklet and the export both run it.
import { highpassCoefficients, lowpassCoefficients } from './stem-width.js';

export class StemDepthError extends Error {}

export const DEPTH_LIMITS = Object.freeze({ amount: [0, 1], preDelayMs: [0, 60], levelDb: [-30, 0], lowCutHz: [100, 1000], highCutHz: [1000, 16000] });
export const DEFAULT_DEPTH = Object.freeze({ enabled: false, amount: 0, preDelayMs: 8, levelDb: -4, lowCutHz: 250, highCutHz: 7000 });
const LABELS = { amount: 'amount', preDelayMs: 'pre-delay', levelDb: 'reflection level', lowCutHz: 'low cut', highCutHz: 'high cut' };
const TAPS_MS = [[5.3, 11.9, 19.7, 28.3, 38.9, 51.1], [7.3, 14.3, 22.9, 32.3, 43.7, 56.9]];
const SHAPE = [1, -0.82, 0.67, 0.55, -0.45, 0.37];
const ENERGY = Math.hypot(...SHAPE);
export const TAP_GAINS = Object.freeze(SHAPE.map(v => v / ENERGY));
const LAST_TAP_MS = Math.max(...TAPS_MS.flat());
const SWITCH_SECONDS = 0.005; // fade around a change of pre-delay or filters
const RING_SECONDS = 0.05; // what the filters add after the last reflection

export function validateStemDepth(input) {
  if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input))) throw new StemDepthError('The depth settings are not valid.');
  const out = { ...DEFAULT_DEPTH };
  for (const key of Object.keys(out)) if (input?.[key] !== undefined) out[key] = input[key];
  if (typeof out.enabled !== 'boolean') throw new StemDepthError('Depth on/off must be true or false.');
  for (const [key, [min, max]] of Object.entries(DEPTH_LIMITS)) {
    if (typeof out[key] !== 'number' || !Number.isFinite(out[key]) || out[key] < min || out[key] > max) throw new StemDepthError(`The depth's ${LABELS[key]} must be between ${min} and ${max}.`);
  }
  return out;
}

export const depthGain = settings => 10 ** (settings.levelDb / 20);
export const depthTailSeconds = settings => (settings.enabled ? (settings.preDelayMs + LAST_TAP_MS) / 1000 + RING_SECONDS : 0);

// The same interface as createStemDelay(): setSettings, reset and process, without amount and level.
export function createStemDepth(initial, sampleRate) {
  const framesOf = ms => Math.round((ms / 1000) * sampleRate);
  const size = framesOf(DEPTH_LIMITS.preDelayMs[1] + LAST_TAP_MS) + 2;
  const lines = [new Float32Array(size), new Float32Array(size)];
  const filters = [new Float64Array(4), new Float64Array(4)]; // low cut z1 z2, high cut z1 z2
  const step = 1 / Math.max(1, Math.round(SWITCH_SECONDS * sampleRate));
  const taps = TAP_GAINS.length, gains = Float64Array.from(TAP_GAINS);
  let write = 0, times, lowCut, highCut;
  let level = 1, waiting = null; // fading out for settings that wait, then in again
  // Frames in a row without input. At `size` the lines are empty; the filters ring a little longer, and at
  // `idle` there is nothing left to compute.
  const idle = size + Math.ceil(RING_SECONDS * sampleRate);
  let still = idle;

  function apply(settings) {
    times = TAPS_MS.map(side => Int32Array.from(side, ms => framesOf(settings.preDelayMs + ms)));
    lowCut = highpassCoefficients(settings.lowCutHz, sampleRate, Math.SQRT1_2);
    highCut = lowpassCoefficients(settings.highCutHz, sampleRate, Math.SQRT1_2);
  }
  apply(validateStemDepth(initial));

  function filter(x, z) {
    const a = lowCut.b0 * x + z[0];
    z[0] = lowCut.b1 * x - lowCut.a1 * a + z[1];
    z[1] = lowCut.b2 * x - lowCut.a2 * a;
    const y = highCut.b0 * a + z[2];
    z[2] = highCut.b1 * a - highCut.a1 * y + z[3];
    z[3] = highCut.b2 * a - highCut.a2 * y;
    return y;
  }

  return {
    setSettings(settings) { waiting = validateStemDepth(settings); },
    reset() {
      for (const line of lines) line.fill(0);
      for (const z of filters) z.fill(0);
      still = idle;
    },
    process(left, right, outLeft, outRight, count) {
      for (let n = 0; n < count; n++) {
        if (waiting) {
          level -= step;
          if (level <= 0) { level = 0; apply(waiting); waiting = null; }
        } else if (level < 1) level = Math.min(1, level + step);
        const inLeft = Number.isFinite(left[n]) ? left[n] : 0, inRight = Number.isFinite(right[n]) ? right[n] : 0;
        still = inLeft === 0 && inRight === 0 ? still + 1 : 0;
        if (still >= idle) {
          if (still === idle) { for (const z of filters) z.fill(0); for (const line of lines) line.fill(0); }
          else still = idle + 1;
          outLeft[n] = 0; outRight[n] = 0;
          continue;
        }
        lines[0][write] = inLeft;
        lines[1][write] = inRight;
        for (let side = 0; side < 2; side++) {
          const own = lines[side], other = lines[1 - side], delays = times[side];
          let sum = 0;
          for (let t = 0; t < taps; t += 2) {
            const one = write - delays[t], next = write - delays[t + 1];
            sum += gains[t] * own[one < 0 ? one + size : one];
            sum += gains[t + 1] * other[next < 0 ? next + size : next];
          }
          (side === 0 ? outLeft : outRight)[n] = level * filter(sum, filters[side]);
        }
        write = write + 1 === size ? 0 : write + 1;
      }
    },
  };
}

// The reflections of a whole strip, amount and level included. channels: the stem after its chain and
// gain; amounts: the amount of every frame, or null for the constant setting.
export function renderStemDepth(channels, settings, sampleRate, amounts = null) {
  const params = validateStemDepth(settings);
  const count = channels[0].length;
  const [left, right] = [channels[0], channels[1] ?? channels[0]].map(channel => Float32Array.from(channel, (v, n) => v * (amounts ? amounts[n] : params.amount)));
  const out = [new Float32Array(count), new Float32Array(count)];
  createStemDepth(params, sampleRate).process(left, right, out[0], out[1], count);
  const gain = depthGain(params);
  return out.map(channel => channel.map(v => v * gain));
}
