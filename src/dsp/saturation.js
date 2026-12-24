import { besselI0 } from './true-peak.js';

// Saturation (#56, item 6): a soft curve that adds harmonics to loud sound and leaves quiet sound alone.
//
// Only the difference between the curve and a straight line is computed at 4× the sample rate, filtered and
// brought back; the sound itself is just delayed to match. So quiet sound passes as it is, and the filters
// cannot colour it. The harmonics above the filter's limit are removed before they can fold back as tones
// that were never played (aliasing). The filters are linear in phase and delay by SATURATION_DELAY samples
// at every sample rate. The chain keeps that delay also while this is off, so switching it never shifts
// the sound or misaligns stems.
export const SATURATION_OVERSAMPLING = 4;
export const SATURATION_DELAY = 54;
const HALF_TAPS = (SATURATION_DELAY * SATURATION_OVERSAMPLING) / 2; // of each of the two filters
const TAPS = 2 * HALF_TAPS + 1;
const BETA = 8; // Kaiser window: about 80 dB of rejection
const PHASE_TAPS = SATURATION_DELAY + 1;
const HIGH_RING = SATURATION_OVERSAMPLING * PHASE_TAPS; // the first multiple of 4 that holds TAPS
const DC_HZ = 5; // the asymmetric curve would shift the centre line; this takes the shift out
export const ASYMMETRY = 0.35; // how far the asymmetric curve is moved off its centre
const TINY = 1e-30;

// Low-pass at half the sample rate. Every fourth tap is 0 except the middle one, so the samples that are
// already there stay exact.
const LOWPASS = Float64Array.from({ length: TAPS }, (_, i) => {
  const t = (i - HALF_TAPS) / SATURATION_OVERSAMPLING;
  if (t === 0) return 1;
  if (Number.isInteger(t)) return 0;
  const ratio = (i - HALF_TAPS) / (HALF_TAPS + 1);
  return (Math.sin(Math.PI * t) / (Math.PI * t)) * (besselI0(BETA * Math.sqrt(1 - ratio * ratio)) / besselI0(BETA));
});
const PHASES = [1, 2, 3].map(p => Float64Array.from({ length: PHASE_TAPS - 1 }, (_, j) => LOWPASS[SATURATION_OVERSAMPLING * j + p]));

// The curve minus the straight line, for a drive (linear) and an asymmetry. Slope 1 at rest: `drive` sets
// how early the curve bends, not how loud quiet sound is.
function bend(x, drive, bias, rest, scale) { return (Math.tanh(drive * x + bias) - rest) * scale - x; }
const restOf = bias => Math.tanh(bias);
const scaleOf = (drive, rest) => 1 / (drive * (1 - rest * rest));

// The curve as the editor draws it: a sample value in, a sample value out.
export function saturationCurve({ driveDb, mix, outputDb }, asymmetry) {
  const drive = 10 ** (driveDb / 20), rest = restOf(asymmetry), scale = scaleOf(drive, rest), out = 10 ** (outputDb / 20);
  return x => (x + (mix / 100) * bend(x, drive, asymmetry, rest, scale)) * out;
}
export const asymmetryOf = curve => (curve === 'asymmetric' ? ASYMMETRY : 0);

export function createSaturation(sampleRate, channelCount) {
  const smoothing = Math.exp(-1 / (0.005 * sampleRate));
  const blocking = 1 - (2 * Math.PI * DC_HZ) / sampleRate;
  // Rings are written twice, so that a window is always in one piece.
  const lanes = Array.from({ length: channelCount }, () => ({
    input: new Float64Array(2 * PHASE_TAPS), high: new Float64Array(2 * HIGH_RING), dcIn: 0, dcOut: 0,
  }));
  let at = 0, highAt = 0;
  // Settings glide in two stages, so a move has no corner.
  const names = ['driveDb', 'asymmetry', 'mix', 'outputDb'];
  const target = { driveDb: 0, asymmetry: 0, mix: 0, outputDb: 0 }, halfway = { ...target }, now = { ...target };
  let drive = 1, rest = 0, scale = 1, level = 1;
  const glide = (from, to) => (Math.abs(to - from) < 1e-7 ? to : to + (from - to) * smoothing);
  function derive() {
    drive = Math.exp((now.driveDb * Math.LN10) / 20);
    rest = restOf(now.asymmetry);
    scale = scaleOf(drive, rest);
    level = Math.exp((now.outputDb * Math.LN10) / 20);
  }

  return {
    dry: new Float64Array(2), // the sound, only delayed
    out: new Float64Array(2),
    set({ curve, driveDb, mix, outputDb }, immediate) {
      Object.assign(target, { driveDb, asymmetry: asymmetryOf(curve), mix: mix / 100, outputDb });
      if (!immediate) return;
      Object.assign(halfway, target);
      Object.assign(now, target);
      derive();
    },
    // One sample per channel. `active` false only delays.
    process(left, right, active) {
      if (active) {
        let moving = false;
        for (const name of names) {
          if (now[name] === target[name] && halfway[name] === target[name]) continue;
          halfway[name] = glide(halfway[name], target[name]);
          now[name] = glide(now[name], halfway[name]);
          moving = true;
        }
        if (moving) derive();
      }
      for (let c = 0; c < channelCount; c++) {
        const lane = lanes[c], { input, high } = lane;
        input[at] = input[at + PHASE_TAPS] = c === 0 ? left : right;
        const newest = at + PHASE_TAPS;
        const dry = this.dry[c] = input[newest - SATURATION_DELAY];
        if (!active) { this.out[c] = dry; continue; }
        // Up: the sample itself and three points between it and the next one.
        for (let p = 0; p < SATURATION_OVERSAMPLING; p++) {
          let x;
          if (p === 0) x = input[newest - SATURATION_DELAY / 2];
          else {
            const taps = PHASES[p - 1];
            x = 0;
            for (let j = 0; j < PHASE_TAPS - 1; j++) x += taps[j] * input[newest - j];
          }
          high[highAt + p] = high[highAt + p + HIGH_RING] = bend(x, drive, now.asymmetry, rest, scale);
        }
        // Down: the filtered difference at the time of the first of the four points.
        let sum = 0;
        const first = highAt + HIGH_RING;
        for (let i = 0; i < TAPS; i++) sum += LOWPASS[i] * high[first - i];
        const added = sum / SATURATION_OVERSAMPLING;
        lane.dcOut = added - lane.dcIn + blocking * lane.dcOut;
        lane.dcIn = added;
        this.out[c] = (dry + now.mix * lane.dcOut) * level;
      }
      at = at + 1 === PHASE_TAPS ? 0 : at + 1;
      if (active) highAt = (highAt + SATURATION_OVERSAMPLING) % HIGH_RING;
    },
    // Forgets the added harmonics but not the sound on its way through.
    restart() { for (const lane of lanes) { lane.high.fill(0); lane.dcIn = lane.dcOut = 0; } },
    reset() { for (const lane of lanes) { lane.input.fill(0); lane.high.fill(0); lane.dcIn = lane.dcOut = 0; } },
    settle() {
      let healthy = true;
      for (const lane of lanes) {
        if (Math.abs(lane.dcOut) < TINY) lane.dcOut = 0;
        healthy &&= Number.isFinite(lane.dcOut) && Number.isFinite(lane.dcIn);
      }
      return healthy;
    },
  };
}
