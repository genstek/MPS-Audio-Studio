// The moving part of one EQ band (#56, item 1). In front of the band's own filter, the part of the signal
// around the band's frequency is measured, and above the threshold that part gets extra gain: down for a
// negative range, up for a positive one, never by more than the range. Bell: a band-pass with the band's Q
// that has gain 1 and no phase shift at its centre. Shelves: a first-order low-pass or high-pass, so the
// moving shelf has no bump at any gain. Nothing is delayed, and at 0 dB the samples pass untouched.
//
// `stereo` says who listens to whom: link = both channels get the gain set by the louder one, lr = each
// channel its own, ms = Mid and Side each their own. The band's own filter never changes with it.
import { defaultBandDynamic } from './chain-params.js';

const STATIC = defaultBandDynamic();
const MIN_LEVEL_SECONDS = 0.0005;
const TINY = 1e-30;
const DB_TO_NEPER = Math.LN10 / 20; // Math.exp gives the same bits in every engine version, 10 ** x does not

const SETTLED_DB = 1e-4; // below this the shape or the stereo mode can change without a step

export const isDynamicType = type => type === 'bell' || type === 'low-shelf' || type === 'high-shelf';
export const isDynamic = band => band.enabled && band.dynamic?.enabled === true && isDynamicType(band.type);

export function createDynamicBand(sampleRate, channelCount) {
  // Settings glide in two stages, settled after about 30 ms: one stage alone starts with a corner that
  // a fast change of Q makes audible on a low tone.
  const smoothing = Math.exp(-1 / (0.005 * sampleRate));
  const glide = (from, to) => (Math.abs(to - from) < 1e-6 ? to : to + (from - to) * smoothing);
  // One lane per channel, or Mid and Side.
  const lanes = Array.from({ length: channelCount }, () => ({
    s1: 0, s2: 0, power: 0, band: 0, gainDb: 0, over: 0,
    on: false, shape: 'bell', nextShape: 'bell',
    now: { frequency: 1000, q: 1, thresholdDb: 0, rangeDb: 0 },
    halfway: { frequency: 1000, q: 1, thresholdDb: 0, rangeDb: 0 },
    target: { frequency: 1000, q: 1, thresholdDb: 0, rangeDb: 0 },
    attack: 0, release: 0, average: 0,
    ranFrequency: 0, ranQ: 0, a1: 0, a2: 0, a3: 0, damping: 1, pole: 0,
  }));
  let stereo = 'link', nextStereo = 'link';

  function design(lane) {
    const { frequency, q } = lane.now;
    const g = Math.tan((Math.PI * frequency) / sampleRate);
    lane.damping = 1 / q;
    lane.a1 = 1 / (1 + g * (g + lane.damping));
    lane.a2 = g * lane.a1;
    lane.a3 = g * lane.a2;
    lane.pole = g / (1 + g);
    // Long enough that the level of a tone at the frequency does not flutter with its own waveform.
    lane.average = Math.exp(-1 / (Math.max(MIN_LEVEL_SECONDS, (lane.shape === 'low-shelf' ? 2 : 1) / frequency) * sampleRate));
    lane.ranFrequency = frequency;
    lane.ranQ = q;
  }
  function clear(lane) { lane.s1 = lane.s2 = lane.power = lane.band = lane.gainDb = lane.over = 0; }

  // The part of the signal this lane works on, and how far its level is above the threshold.
  function listen(lane, x) {
    const { now, halfway, target } = lane;
    halfway.frequency = glide(halfway.frequency, target.frequency);
    halfway.q = glide(halfway.q, target.q);
    halfway.thresholdDb = glide(halfway.thresholdDb, target.thresholdDb);
    halfway.rangeDb = glide(halfway.rangeDb, target.rangeDb);
    now.frequency = glide(now.frequency, halfway.frequency);
    now.q = glide(now.q, halfway.q);
    now.thresholdDb = glide(now.thresholdDb, halfway.thresholdDb);
    now.rangeDb = glide(now.rangeDb, halfway.rangeDb);
    if (now.frequency !== lane.ranFrequency || now.q !== lane.ranQ) design(lane);
    if (lane.shape === 'bell') {
      const v3 = x - lane.s2;
      const v1 = lane.a1 * lane.s1 + lane.a2 * v3;
      const v2 = lane.s2 + lane.a2 * lane.s1 + lane.a3 * v3;
      lane.s1 = 2 * v1 - lane.s1;
      lane.s2 = 2 * v2 - lane.s2;
      lane.band = lane.damping * v1;
    } else {
      const v = (x - lane.s1) * lane.pole;
      const low = v + lane.s1;
      lane.s1 = low + v;
      lane.band = lane.shape === 'low-shelf' ? low : x - low;
    }
    lane.power = lane.average * lane.power + (1 - lane.average) * lane.band * lane.band;
    // Twice the power is the squared peak of a sine: the threshold reads like the compressor's.
    lane.over = 10 * Math.log10(2 * lane.power > 1e-24 ? 2 * lane.power : 1e-24) - now.thresholdDb;
  }
  function apply(lane, x, over) {
    // A change of shape or stereo mode first lets the gain return to 0.
    const wanted = lane.on && over > 0 && lane.shape === lane.nextShape && stereo === nextStereo ? Math.sign(lane.now.rangeDb) * Math.min(over, Math.abs(lane.now.rangeDb)) : 0;
    const changing = !lane.on || lane.shape !== lane.nextShape || stereo !== nextStereo;
    const coefficient = changing ? smoothing : Math.abs(wanted) > Math.abs(lane.gainDb) || wanted * lane.gainDb < 0 ? lane.attack : lane.release;
    lane.gainDb = coefficient * lane.gainDb + (1 - coefficient) * wanted;
    if (Math.abs(lane.gainDb) < (changing ? SETTLED_DB : 1e-9)) lane.gainDb = 0;
    return lane.gainDb === 0 ? x : x + (Math.exp(lane.gainDb * DB_TO_NEPER) - 1) * lane.band;
  }

  const dynamic = {
    out: new Float64Array(2),
    active: false, // false: nothing to do, `process` need not run
    get stereo() { return stereo; },
    gainDb: lane => lanes[Math.min(lane, channelCount - 1)].gainDb,
    // bands: this band of each processed channel; linked: whether the channels share their settings.
    set(bands, linked, immediate) {
      nextStereo = channelCount === 1 || !linked ? 'lr' : (bands[0].dynamic ?? STATIC).stereo;
      let any = false;
      lanes.forEach((lane, c) => {
        const band = bands[c], settings = band.dynamic ?? STATIC;
        lane.on = isDynamic(band);
        any ||= lane.on;
        if (lane.on) lane.nextShape = band.type;
        Object.assign(lane.target, { frequency: band.frequency, q: band.q, thresholdDb: settings.thresholdDb, rangeDb: settings.rangeDb });
        lane.attack = Math.exp(-1 / ((settings.attackMs / 1000) * sampleRate));
        lane.release = Math.exp(-1 / ((settings.releaseMs / 1000) * sampleRate));
      });
      if (immediate || !dynamic.active) {
        for (const lane of lanes) {
          clear(lane);
          lane.shape = lane.nextShape;
          Object.assign(lane.halfway, lane.target);
          Object.assign(lane.now, lane.target);
          design(lane);
        }
        stereo = nextStereo;
      }
      dynamic.active = any || (dynamic.active && !immediate);
    },
    // One sample per channel into `out`.
    process(left, right) {
      if (channelCount === 1) {
        listen(lanes[0], left);
        dynamic.out[0] = apply(lanes[0], left, lanes[0].over);
      } else if (stereo === 'ms') {
        const mid = (left + right) / 2, side = (left - right) / 2;
        listen(lanes[0], mid);
        listen(lanes[1], side);
        const m = apply(lanes[0], mid, lanes[0].over) - mid, s = apply(lanes[1], side, lanes[1].over) - side;
        dynamic.out[0] = left + (m + s);
        dynamic.out[1] = right + (m - s);
      } else {
        listen(lanes[0], left);
        listen(lanes[1], right);
        const louder = Math.max(lanes[0].over, lanes[1].over), link = stereo === 'link';
        dynamic.out[0] = apply(lanes[0], left, link ? louder : lanes[0].over);
        dynamic.out[1] = apply(lanes[1], right, link ? louder : lanes[1].over);
      }
      if (stereo !== nextStereo && lanes.every(lane => lane.gainDb === 0)) {
        stereo = nextStereo;
        for (const lane of lanes) clear(lane);
      }
      let busy = false;
      for (const lane of lanes) {
        if (lane.shape !== lane.nextShape && lane.gainDb === 0) {
          lane.shape = lane.nextShape;
          clear(lane);
          design(lane);
        }
        busy ||= lane.on || lane.gainDb !== 0;
      }
      dynamic.active = busy;
    },
    reset() { for (const lane of lanes) clear(lane); },
    // After a block: small states to zero, and whether everything is still finite.
    settle() {
      let healthy = true;
      for (const lane of lanes) {
        if (Math.abs(lane.s1) < TINY) lane.s1 = 0;
        if (Math.abs(lane.s2) < TINY) lane.s2 = 0;
        if (lane.power < TINY) lane.power = 0;
        healthy &&= Number.isFinite(lane.s1) && Number.isFinite(lane.s2) && Number.isFinite(lane.power) && Number.isFinite(lane.gainDb);
      }
      return healthy;
    },
  };
  return dynamic;
}
