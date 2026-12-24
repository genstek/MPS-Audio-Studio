import { BRANCHES, HALF, TAPS } from './true-peak.js';
import { kWeighting } from './loudness.js';

// Live readings of the processed signal while it plays (issue #56, monitoring): the same definitions
// as the offline analysis (loudness.js, true-peak.js), computed block by block without keeping audio.
// Every 100 ms process() returns a reading, otherwise null:
//   momentaryLufs   BS.1770 loudness of the last 400 ms        null until 400 ms were heard, or silent
//   shortTermLufs   … of the last 3 s                          null until 3 s were heard, or silent
//   truePeakDbtp    highest 4× oversampled peak in these 100 ms null when silent
//   correlation     L/R of the last 400 ms, means removed, −1…1 null for mono or a silent side
// It only reads the samples and allocates nothing while running, except the reading itself.
export const HOP_SECONDS = 0.1;
const MOMENTARY_HOPS = 4, SHORT_TERM_HOPS = 30;

const db = power => (power > 0 ? 10 * Math.log10(power) : null);

export function createLiveMeters(sampleRate, channelCount) {
  const { shelf, highPass } = kWeighting(sampleRate);
  const hop = Math.round(HOP_SECONDS * sampleRate);
  const channels = Math.min(2, channelCount);
  const filters = Array.from({ length: channels }, () => new Float64Array(4)); // shelf z1 z2, high-pass z1 z2
  // The last TAPS samples of each channel, written twice so that a window is always in one piece.
  const recent = Array.from({ length: channels }, () => new Float64Array(2 * TAPS));
  const weighted = new Float64Array(SHORT_TERM_HOPS); // K-weighted energy of each hop, all channels
  const cross = new Float64Array(MOMENTARY_HOPS), left = new Float64Array(MOMENTARY_HOPS), right = new Float64Array(MOMENTARY_HOPS);
  const sumLeft = new Float64Array(MOMENTARY_HOPS), sumRight = new Float64Array(MOMENTARY_HOPS);
  const [B1, B2, B3] = BRANCHES;
  let filled, hops, at, energy, lr, ll, rr, l1, r1, peak;

  function reset() {
    for (const list of [...filters, ...recent, weighted, cross, left, right, sumLeft, sumRight]) list.fill(0);
    filled = 0; hops = 0; at = 0; energy = 0; lr = 0; ll = 0; rr = 0; l1 = 0; r1 = 0; peak = 0;
  }
  reset();

  const lastSum = (list, count) => { let sum = 0; for (let i = 1; i <= count; i++) sum += list[(hops - i + list.length * 2) % list.length]; return sum; };

  function read() {
    weighted[hops % SHORT_TERM_HOPS] = energy;
    cross[hops % MOMENTARY_HOPS] = lr; left[hops % MOMENTARY_HOPS] = ll; right[hops % MOMENTARY_HOPS] = rr;
    sumLeft[hops % MOMENTARY_HOPS] = l1; sumRight[hops % MOMENTARY_HOPS] = r1;
    hops += 1;
    const loudness = count => { const level = hops < count ? null : db(lastSum(weighted, count) / (count * hop)); return level === null || level < -120 ? null : level - 0.691; };
    const heard = Math.min(hops, MOMENTARY_HOPS) * hop, meanLeft = lastSum(sumLeft, MOMENTARY_HOPS) / heard, meanRight = lastSum(sumRight, MOMENTARY_HOPS) / heard;
    // What is left of a constant is rounding, not sound.
    const spread = (list, mean) => { const total = lastSum(list, MOMENTARY_HOPS), rest = total - heard * mean * mean; return rest > 1e-9 * total ? rest : 0; };
    const energies = spread(left, meanLeft) * spread(right, meanRight);
    const reading = {
      momentaryLufs: loudness(MOMENTARY_HOPS), shortTermLufs: loudness(SHORT_TERM_HOPS),
      truePeakDbtp: peak > 1e-6 ? 20 * Math.log10(peak) : null,
      correlation: channels === 2 && energies > 1e-12 ? Math.max(-1, Math.min(1, (lastSum(cross, MOMENTARY_HOPS) - heard * meanLeft * meanRight) / Math.sqrt(energies))) : null,
    };
    filled = 0; energy = 0; lr = 0; ll = 0; rr = 0; l1 = 0; r1 = 0; peak = 0;
    return reading;
  }

  return {
    reset,
    process(input, frames) {
      let reading = null;
      for (let n = 0; n < frames; n++) {
        for (let c = 0; c < channels; c++) {
          const x = Number.isFinite(input[c][n]) ? input[c][n] : 0;
          const z = filters[c];
          const a = shelf.b0 * x + z[0];
          z[0] = shelf.b1 * x - shelf.a1 * a + z[1];
          z[1] = shelf.b2 * x - shelf.a2 * a;
          const y = highPass.b0 * a + z[2];
          z[2] = highPass.b1 * a - highPass.a1 * y + z[3];
          z[3] = highPass.b2 * a - highPass.a2 * y;
          energy += y * y;
          // Points between the samples HALF and HALF − 1 frames ago, so the peak is late by HALF frames.
          const line = recent[c];
          line[at] = x; line[at + TAPS] = x;
          let s1 = 0, s2 = 0, s3 = 0;
          for (let k = 0, index = at + TAPS; k < TAPS; k++, index--) { const v = line[index]; s1 += v * B1[k]; s2 += v * B2[k]; s3 += v * B3[k]; }
          peak = Math.max(peak, Math.abs(line[at + TAPS - HALF]), Math.abs(s1), Math.abs(s2), Math.abs(s3));
        }
        at = at + 1 === TAPS ? 0 : at + 1;
        if (channels === 2) {
          const l = Number.isFinite(input[0][n]) ? input[0][n] : 0, r = Number.isFinite(input[1][n]) ? input[1][n] : 0;
          lr += l * r; ll += l * l; rr += r * r; l1 += l; r1 += r;
        }
        filled += 1;
        if (filled === hop) reading = read();
      }
      return reading;
    },
  };
}
