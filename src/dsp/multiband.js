import { createFilter } from './state-filter.js';

// Multiband compressor (#56, item 7): low, mid and high are measured on their own, and each is turned down
// when it rises above its own threshold.
//
// The sound is never split (docs/ADR-006-low-end-and-multiband.md). Only the detectors work with bands
// (24 dB per octave). Their gains are applied as one overall gain, that of the mid band, with a low shelf and
// a high shelf at the two crossovers for the difference of the low and the high band. With no gain anywhere
// all three are at 0 dB and the samples pass as they came. Nothing is delayed. Both channels get the same gain,
// set by the louder one.
export const MULTIBAND_BANDS = ['low', 'mid', 'high'];
export const MULTIBAND_KNEE_DB = 6;
export const MULTIBAND_LIMIT_DB = 24; // the most one band is turned down
const MIN_LEVEL_SECONDS = 0.0005;
const DB_TO_NEPER = Math.LN10 / 20; // Math.exp gives the same bits in every engine version, 10 ** x does not
const TINY = 1e-30;

// The gain (dB, 0 or less) for a steady level above or below the threshold.
export function multibandGainDb(levelDb, { thresholdDb, ratio }) {
  const over = levelDb - thresholdDb;
  if (2 * over <= -MULTIBAND_KNEE_DB) return 0;
  const slope = 1 / ratio - 1;
  const gain = 2 * over < MULTIBAND_KNEE_DB ? (slope * (over + MULTIBAND_KNEE_DB / 2) ** 2) / (2 * MULTIBAND_KNEE_DB) : slope * over;
  return Math.max(-MULTIBAND_LIMIT_DB, gain);
}

// Level change (dB) at a frequency while the three bands have these gains (dB).
export function multibandResponse({ lowHz, highHz }, [low, mid, high], frequency, sampleRate) {
  const warp = hz => Math.tan((Math.PI * Math.min(hz, 0.499 * sampleRate)) / sampleRate);
  // |H|² of a shelf with 12 dB per octave, at r = frequency / corner; for a high shelf the same with 1 / r.
  const shelf = (r, gainDb) => {
    const a = Math.exp((gainDb * DB_TO_NEPER) / 2), damping = 2 * a * r * r;
    return 20 * Math.log10(a) + 10 * Math.log10(((a - r * r) ** 2 + damping) / ((1 - a * r * r) ** 2 + damping));
  };
  const w = warp(frequency);
  return mid + shelf(w / warp(lowHz), low - mid) + shelf(warp(highHz) / w, high - mid);
}

export function createMultiband(sampleRate, channelCount) {
  const smoothing = Math.exp(-1 / (0.005 * sampleRate));
  const glide = (from, to) => (Math.abs(to - from) < 1e-7 ? to : to + (from - to) * smoothing);
  const filter = () => createFilter(sampleRate, Math.SQRT2);
  // Per channel: the detector's filters, and the states of the two shelves.
  const lanes = Array.from({ length: channelCount }, () => ({
    split: filter(), low: filter(), rest: filter(), midSplit: filter(), mid: filter(), topSplit: filter(), top: filter(),
    l1: 0, l2: 0, h1: 0, h2: 0,
  }));
  const detectors = lanes.flatMap(lane => [lane.split, lane.low, lane.rest, lane.midSplit, lane.mid, lane.topSplit, lane.top]);
  const bands = MULTIBAND_BANDS.map(() => ({ power: new Float64Array(channelCount), average: 0, attack: 0, release: 0, reductionDb: 0 }));

  // Settings glide in two stages, so a move has no corner: the crossovers (as octaves), then threshold, slope
  // and gain of each band.
  const target = new Float64Array(11), halfway = new Float64Array(11), now = new Float64Array(11);
  let lowTan = 0, highTan = 0;
  function tune() {
    const lowHz = Math.exp(now[0]), highHz = Math.exp(now[1]);
    lowTan = Math.tan((Math.PI * lowHz) / sampleRate);
    highTan = Math.tan((Math.PI * highHz) / sampleRate);
    for (const lane of lanes) {
      for (const f of [lane.split, lane.low, lane.rest]) f.tune(lowHz);
      for (const f of [lane.midSplit, lane.mid, lane.topSplit, lane.top]) f.tune(highHz);
    }
    // Long enough that the level of a tone does not flutter with its own waveform.
    [1.5 / lowHz, 0.5 / lowHz, 0.5 / highHz].forEach((seconds, b) => { bands[b].average = Math.exp(-1 / (Math.max(MIN_LEVEL_SECONDS, seconds) * sampleRate)); });
  }

  const multiband = {
    out: new Float64Array(2),
    // The reduction (dB, 0 or less) of each band, without its set gain.
    reductionDb: b => bands[b].reductionDb,
    set(settings, immediate) {
      target[0] = Math.log(settings.lowHz);
      target[1] = Math.log(settings.highHz);
      MULTIBAND_BANDS.forEach((name, b) => {
        const band = settings[name];
        target.set([band.thresholdDb, 1 / band.ratio, band.gainDb], 2 + 3 * b);
        bands[b].attack = Math.exp(-1 / ((band.attackMs / 1000) * sampleRate));
        bands[b].release = Math.exp(-1 / ((band.releaseMs / 1000) * sampleRate));
      });
      if (!immediate) return;
      halfway.set(target);
      now.set(target);
      tune();
    },
    process(left, right) {
      let retune = false;
      for (let i = 0; i < now.length; i++) {
        if (now[i] === target[i] && halfway[i] === target[i]) continue;
        halfway[i] = glide(halfway[i], target[i]);
        now[i] = glide(now[i], halfway[i]);
        if (i < 2) retune = true;
      }
      if (retune) tune();

      // ---- detectors ----
      for (let c = 0; c < channelCount; c++) {
        const lane = lanes[c], x = c === 0 ? left : right;
        lane.split.run(x);
        lane.low.run(lane.split.low);
        lane.rest.run(lane.split.high);
        lane.midSplit.run(lane.rest.high);
        lane.mid.run(lane.midSplit.low);
        lane.topSplit.run(x);
        lane.top.run(lane.topSplit.high);
        for (let b = 0; b < 3; b++) {
          const part = b === 0 ? lane.low.low : b === 1 ? lane.mid.low : lane.top.high, band = bands[b];
          band.power[c] = band.average * band.power[c] + (1 - band.average) * part * part;
        }
      }
      for (let b = 0; b < 3; b++) {
        const band = bands[b];
        const power = channelCount === 2 ? Math.max(band.power[0], band.power[1]) : band.power[0];
        // Twice the power is the squared peak of a sine: the threshold reads like the compressor's.
        const over = 10 * Math.log10(2 * power > 1e-24 ? 2 * power : 1e-24) - now[2 + 3 * b];
        const slope = now[3 + 3 * b] - 1;
        let wanted = 0;
        if (2 * over >= MULTIBAND_KNEE_DB) wanted = slope * over;
        else if (2 * over > -MULTIBAND_KNEE_DB) wanted = (slope * (over + MULTIBAND_KNEE_DB / 2) * (over + MULTIBAND_KNEE_DB / 2)) / (2 * MULTIBAND_KNEE_DB);
        if (wanted < -MULTIBAND_LIMIT_DB) wanted = -MULTIBAND_LIMIT_DB;
        const coefficient = wanted < band.reductionDb ? band.attack : band.release;
        band.reductionDb = coefficient * band.reductionDb + (1 - coefficient) * wanted;
        if (band.reductionDb > -1e-9) band.reductionDb = 0;
      }

      // ---- the gains, on the whole sound ----
      const mid = bands[1].reductionDb + now[7];
      const overall = Math.exp(mid * DB_TO_NEPER);
      // Square roots of the shelves' gains.
      const la = Math.exp((bands[0].reductionDb + now[4] - mid) * DB_TO_NEPER / 2), ha = Math.exp((bands[2].reductionDb + now[10] - mid) * DB_TO_NEPER / 2);
      const lg = lowTan / Math.sqrt(la), lf = 1 / (1 + lg * (lg + Math.SQRT2)), lb = Math.SQRT2 * (la - 1), lc = la * la - 1;
      const hg = highTan * Math.sqrt(ha), hf = 1 / (1 + hg * (hg + Math.SQRT2)), h0 = ha * ha, hb = Math.SQRT2 * (1 - ha) * ha, hc = 1 - ha * ha;
      for (let c = 0; c < channelCount; c++) {
        const lane = lanes[c];
        let x = c === 0 ? left : right;
        let v3 = x - lane.l2, v1 = lf * (lane.l1 + lg * v3), v2 = lane.l2 + lg * v1;
        lane.l1 = 2 * v1 - lane.l1;
        lane.l2 = 2 * v2 - lane.l2;
        x += lb * v1 + lc * v2;
        v3 = x - lane.h2; v1 = hf * (lane.h1 + hg * v3); v2 = lane.h2 + hg * v1;
        lane.h1 = 2 * v1 - lane.h1;
        lane.h2 = 2 * v2 - lane.h2;
        multiband.out[c] = (h0 * x + hb * v1 + hc * v2) * overall;
      }
    },
    reset() {
      for (const f of detectors) f.reset();
      for (const lane of lanes) lane.l1 = lane.l2 = lane.h1 = lane.h2 = 0;
      for (const band of bands) { band.power.fill(0); band.reductionDb = 0; }
    },
    settle() {
      let healthy = true;
      for (const f of detectors) healthy = f.settle() && healthy;
      for (const lane of lanes) for (const name of ['l1', 'l2', 'h1', 'h2']) {
        if (Math.abs(lane[name]) < TINY) lane[name] = 0;
        healthy &&= Number.isFinite(lane[name]);
      }
      for (const band of bands) {
        for (let c = 0; c < channelCount; c++) {
          if (band.power[c] < TINY) band.power[c] = 0;
          healthy &&= Number.isFinite(band.power[c]);
        }
        healthy &&= Number.isFinite(band.reductionDb);
      }
      return healthy;
    },
  };
  return multiband;
}
