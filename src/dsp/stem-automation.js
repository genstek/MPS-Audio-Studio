// Per-stem Pan and Width automation (LAS-256): one lane per parameter, each an ordered list of
// points in PROJECT seconds (0 = the start of the stem session, whatever the stem's own offset is).
//   automation: { pan: { enabled, points: [{ time, value, curve }] }, width: { … } }
//   curve       how the value moves from this point to the next one: 'linear' or 'hold'
//   enabled     read on/off. Off, or without points, the stem's static setting is used instead; a
//               lane that is on replaces the static value, it is never added to it.
// Before its first point a lane has that point's value, after its last point the last one's.
// 'hold' keeps the value and then moves during the last STEP_SECONDS before the next point, so a
// jump does not click and the next point's value is still reached exactly at its time.
//
// Preview and export read the same breakpoints: laneBreakpoints() turns a lane into straight
// segments; the live graph schedules them as AudioParam ramps on the audio clock (stem-session.js)
// and the render evaluates them for every frame (stem-render.js).
import { WIDTH_LIMITS } from './stem-width.js';

export class StemAutomationError extends Error {}

export const STEP_SECONDS = 0.005;
export const MAX_POINTS = 2000; // per lane
export const MAX_TIME = 6 * 3600; // seconds
export const CURVES = Object.freeze(['linear', 'hold']);
export const LANES = Object.freeze({
  pan: Object.freeze({ label: 'Pan', min: -1, max: 1, neutral: 0 }),
  width: Object.freeze({ label: 'Width', min: WIDTH_LIMITS.width[0], max: WIDTH_LIMITS.width[1], neutral: 1 }),
});

const finite = v => typeof v === 'number' && Number.isFinite(v);
const emptyLane = () => ({ enabled: false, points: [] });
export const defaultAutomation = () => ({ pan: emptyLane(), width: emptyLane() });

function validateLane(name, input) {
  const { label, min, max } = LANES[name];
  const source = input ?? {};
  const enabled = source.enabled ?? false;
  const points = source.points ?? [];
  if (typeof enabled !== 'boolean') throw new StemAutomationError(`${label} automation on/off must be true or false.`);
  if (!Array.isArray(points)) throw new StemAutomationError(`${label} automation has no valid list of points.`);
  if (points.length > MAX_POINTS) throw new StemAutomationError(`${label} automation holds up to ${MAX_POINTS} points; this has ${points.length}.`);
  const clean = points.map((point, i) => {
    const where = `${label} point ${i + 1}`;
    if (!finite(point?.time) || point.time < 0 || point.time > MAX_TIME) throw new StemAutomationError(`${where}: the time must be between 0 and ${MAX_TIME} seconds.`);
    if (!finite(point.value) || point.value < min || point.value > max) throw new StemAutomationError(`${where}: the value must be between ${min} and ${max}.`);
    const curve = point.curve ?? 'linear';
    if (!CURVES.includes(curve)) throw new StemAutomationError(`${where}: the transition must be linear or hold.`);
    // 1e-9: two times exactly one step apart may differ by a rounding error.
    if (i > 0 && !(point.time - points[i - 1].time >= STEP_SECONDS - 1e-9)) throw new StemAutomationError(`${where}: points must be in time order, at least ${STEP_SECONDS * 1000} ms apart.`);
    return { time: point.time, value: point.value, curve };
  });
  return { enabled, points: clean };
}

// Returns a clean copy or throws with the reason; the input is never changed. Missing lanes (files
// saved before automation existed) are off and empty.
export function validateAutomation(input) {
  if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input))) throw new StemAutomationError('The automation is not valid.');
  return { pan: validateLane('pan', input?.pan), width: validateLane('width', input?.width) };
}

export const laneActive = lane => Boolean(lane?.enabled && lane.points.length);

// The lane as straight segments: [{ time, value }], or null when the static setting applies.
export function laneBreakpoints(lane) {
  if (!laneActive(lane)) return null;
  const out = [];
  lane.points.forEach((point, i) => {
    out.push({ time: point.time, value: point.value });
    const next = lane.points[i + 1];
    if (point.curve === 'hold' && next && next.time - STEP_SECONDS > point.time) out.push({ time: next.time - STEP_SECONDS, value: point.value });
  });
  return out;
}

// Index of the last breakpoint at or before `time`, or −1.
function segmentAt(breakpoints, time) {
  let low = 0, high = breakpoints.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (breakpoints[middle].time <= time) low = middle + 1; else high = middle;
  }
  return low - 1;
}

const between = (a, b, time) => a.value + ((b.value - a.value) * (time - a.time)) / (b.time - a.time);

export function valueAt(breakpoints, time) {
  const i = segmentAt(breakpoints, time);
  if (i < 0) return breakpoints[0].value;
  return i === breakpoints.length - 1 ? breakpoints[i].value : between(breakpoints[i], breakpoints[i + 1], time);
}

// The value of every frame of a strip whose first frame is at session frame `offsetFrames`.
export function frameValues(breakpoints, frames, offsetFrames, sampleRate) {
  const out = new Float64Array(frames);
  let i = segmentAt(breakpoints, offsetFrames / sampleRate);
  for (let n = 0; n < frames; n++) {
    const time = (n + offsetFrames) / sampleRate;
    while (i + 1 < breakpoints.length && breakpoints[i + 1].time <= time) i++;
    if (i < 0) out[n] = breakpoints[0].value;
    else out[n] = i === breakpoints.length - 1 ? breakpoints[i].value : between(breakpoints[i], breakpoints[i + 1], time);
  }
  return out;
}

// Adds a breakpoint wherever the line crosses `level`. The width stage has one gain per side of
// width 1, and each of them is only a straight line up to that crossing.
export function splitAt(breakpoints, level) {
  const out = [];
  breakpoints.forEach((point, i) => {
    const previous = breakpoints[i - 1];
    if (previous && (previous.value - level) * (point.value - level) < 0) {
      out.push({ time: previous.time + ((level - previous.value) / (point.value - previous.value)) * (point.time - previous.time), value: level });
    }
    out.push(point);
  });
  return out;
}

const count = lane => `${lane.points.length} point${lane.points.length === 1 ? '' : 's'}${lane.enabled ? '' : ' (off)'}`;
// One line for a strip: "Pan 4 points · Width 2 points (off)"; '' without points.
export const describeAutomation = automation => Object.entries(LANES)
  .filter(([name]) => automation?.[name]?.points.length)
  .map(([name, { label }]) => `${label} ${count(automation[name])}`).join(' · ');
