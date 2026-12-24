// Per-stem automation of Pan, Width (LAS-256), delay send (LAS-259) and depth (LAS-260): one lane per
// parameter, each an ordered list of points in PROJECT seconds (0 = the start of the stem session, whatever the stem's own offset is).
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
  send: Object.freeze({ label: 'Delay send', min: 0, max: 1, neutral: 1 }), // LAS-259
  depth: Object.freeze({ label: 'Depth', min: 0, max: 1, neutral: 0 }), // LAS-260
});

const finite = v => typeof v === 'number' && Number.isFinite(v);
const emptyLane = () => ({ enabled: false, points: [] });
export const defaultAutomation = () => ({ pan: emptyLane(), width: emptyLane(), send: emptyLane(), depth: emptyLane(), autoPan: null });

// Auto Pan (LAS-258): a repeated smooth move over one time range, from its own few numbers.
//   from, period, cycles   seconds, seconds per right–left cycle, how many (halves allowed)
//   depth, center          how far it goes to each side of its middle, and where that middle is
//   direction, phase       which way it goes first, and where in the cycle it starts (degrees)
// Inside its range it replaces the pan points and the slider; it is never added to them. It is a pure
// function of session time, so a seek or a reopened project always finds the same phase.
export const AUTO_PAN_LIMITS = Object.freeze({ from: [0, MAX_TIME], period: [0.2, 60], cycles: [0.5, 60], depth: [0, 1], center: [-1, 1], phase: [0, 360] });
export const DEFAULT_AUTO_PAN = Object.freeze({ enabled: false, from: 0, period: 4, cycles: 4, depth: 0.8, center: 0, direction: 'right', phase: 0 });
const AUTO_PAN_LABELS = { from: 'start', period: 'period', cycles: 'number of repeats', depth: 'depth', center: 'centre', phase: 'phase' };
const SEGMENTS = 32; // straight pieces per cycle: within 0.5 % of a sine, and a crest is always hit exactly
export const AUTO_PAN_EDGE = 0.05; // seconds to move between the outside value and the wave at each end
export const autoPanEnd = settings => settings.from + settings.period * settings.cycles;

function validateAutoPan(input) {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'object') throw new StemAutomationError('Auto Pan is not valid.');
  const out = { ...DEFAULT_AUTO_PAN };
  for (const key of Object.keys(out)) if (input[key] !== undefined) out[key] = input[key];
  if (typeof out.enabled !== 'boolean') throw new StemAutomationError('Auto Pan on/off must be true or false.');
  if (out.direction !== 'left' && out.direction !== 'right') throw new StemAutomationError('Auto Pan must start to the left or to the right.');
  for (const [key, [min, max]] of Object.entries(AUTO_PAN_LIMITS)) {
    if (!finite(out[key]) || out[key] < min || out[key] > max) throw new StemAutomationError(`Auto Pan: the ${AUTO_PAN_LABELS[key]} must be between ${min} and ${max}.`);
  }
  if (!Number.isInteger(out.cycles * 2)) throw new StemAutomationError('Auto Pan: the number of repeats must be a whole or a half number.');
  return out;
}

// The wave inside its range as points, without the two outer ends (they belong to what surrounds it).
export function autoPanPoints(settings) {
  const { from, period, cycles, depth, center, direction, phase } = settings;
  const end = autoPanEnd(settings);
  const edge = Math.min(AUTO_PAN_EDGE, (period * cycles) / 4);
  const sign = direction === 'left' ? -1 : 1;
  const wave = time => Math.min(1, Math.max(-1, center + sign * depth * Math.sin(2 * Math.PI * ((time - from) / period + phase / 360))));
  const times = [from + edge];
  for (let k = 1; k < cycles * SEGMENTS; k++) {
    const time = from + (k * period) / SEGMENTS;
    if (time >= from + edge + STEP_SECONDS && time <= end - edge - STEP_SECONDS) times.push(time);
  }
  times.push(end - edge);
  return times.map(time => ({ time, value: wave(time), curve: 'linear' }));
}

export const panAutomated = automation => Boolean(automation?.autoPan?.enabled) || laneActive(automation?.pan);

// Everything that moves one stem's pan, as one line: Auto Pan inside its range, else the points when
// they are on, else the slider. null when only the slider applies. Playback, export and "Convert to
// points" all take Auto Pan from autoPanToPoints(), so converting cannot change what is heard.
export function panBreakpoints(automation, staticPan) {
  if (!automation.autoPan?.enabled) return laneBreakpoints(automation.pan);
  const points = laneActive(automation.pan) ? automation.pan.points : [];
  return laneBreakpoints({ enabled: true, points: autoPanToPoints(points, automation.autoPan, staticPan) });
}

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
  return { pan: validateLane('pan', input?.pan), width: validateLane('width', input?.width), send: validateLane('send', input?.send), depth: validateLane('depth', input?.depth), autoPan: validateAutoPan(input?.autoPan) };
}

// The static setting a lane replaces while it plays, from a stem of the session.
export const laneSetting = (stem, lane) => ({ pan: stem.pan, width: stem.width.width, send: stem.delay.send, depth: stem.depth.amount })[lane];
export const laneAutomated = (automation, lane) => (lane === 'pan' ? panAutomated(automation) : laneActive(automation?.[lane]));
// What a stem's lane is at a session time: the automation while it plays, else the setting.
export function heardValue(stem, lane, time) {
  const breakpoints = lane === 'pan' ? panBreakpoints(stem.automation, stem.pan) : laneBreakpoints(stem.automation[lane]);
  return breakpoints ? valueAt(breakpoints, time) : laneSetting(stem, lane);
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

export const micro = v => Math.round(v * 1e6) / 1e6; // whole microseconds keep files and time fields readable

// A lane's value at a time whether it is on or not; `fallback` (the static setting) when it is empty.
export function laneValue(points, time, fallback) {
  const breakpoints = laneBreakpoints({ enabled: true, points });
  return breakpoints ? valueAt(breakpoints, time) : fallback;
}

// Replaces what the lane does between `from` and `to` with `take` (points inside the range; empty:
// clear it). The lane gets a point at each end with the value it had there, so nothing outside moves.
export function replaceRange(points, from, to, take, fallback) {
  const before = points.filter(p => p.time < from);
  const after = points.filter(p => p.time > to);
  // Keep one step from the neighbours that stay; the range only ever gets shorter.
  let start = micro(Math.max(0, from, before.length ? before.at(-1).time + STEP_SECONDS : 0));
  // A hold jumps in the last step before its next point. A start inside that step would move the jump, so
  // the range then starts at the next point.
  const next = points[before.length];
  if (before.at(-1)?.curve === 'hold' && next && start > next.time - STEP_SECONDS && start < next.time) start = next.time;
  const end = micro(after.length ? Math.min(to, after[0].time - STEP_SECONDS) : to);
  if (end - start < 2 * STEP_SECONDS) return points;
  const inside = take.filter(p => p.time >= start + STEP_SECONDS - 1e-9 && p.time <= end - STEP_SECONDS + 1e-9)
    .filter((p, i, list) => i === 0 || p.time - list[i - 1].time >= STEP_SECONDS - 1e-9);
  // Past `to` the old segment goes on, so its end point keeps the way it moved: still holding, or a line.
  const last = points.filter(p => p.time <= end).at(-1);
  const holding = last?.curve === 'hold' && after.length > 0 && end <= after[0].time - STEP_SECONDS + 1e-9;
  return [
    ...before,
    { time: start, value: laneValue(points, start, fallback), curve: 'linear' },
    ...inside,
    { time: end, value: laneValue(points, end, fallback), curve: holding ? 'hold' : 'linear' },
    ...after,
  ];
}

// Auto Pan written out as points (LAS-258): the same line, now editable one point at a time.
export const autoPanToPoints = (points, settings, fallback) => replaceRange(points, settings.from, autoPanEnd(settings), autoPanPoints(settings), fallback);

const count = lane => `${lane.points.length} point${lane.points.length === 1 ? '' : 's'}${lane.enabled ? '' : ' (off)'}`;
// One line for a strip: "Pan 4 points · Width 2 points (off) · Auto Pan 1.0–9.0 s"; '' without any.
export const describeAutomation = automation => Object.entries(LANES)
  .filter(([name]) => automation?.[name]?.points.length)
  .map(([name, { label }]) => `${label} ${count(automation[name])}`)
  .concat(automation?.autoPan ? [`Auto Pan ${automation.autoPan.from.toFixed(1)}–${autoPanEnd(automation.autoPan).toFixed(1)} s${automation.autoPan.enabled ? '' : ' (off)'}`] : [])
  .join(' · ');
