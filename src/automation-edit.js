// Edits of one automation lane (LAS-257), as pure functions on its points. The rule they share: an
// edit limited to a time range never changes the lane outside that range.
import { autoPanEnd, autoPanPoints, laneBreakpoints, LANES, MAX_POINTS, STEP_SECONDS, valueAt } from './dsp/stem-automation.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const micro = v => Math.round(v * 1e6) / 1e6; // whole microseconds keep files and time fields readable

// A lane's value at a time whether it is on or not; `fallback` (the static setting) when it is empty.
export function laneValue(points, time, fallback) {
  const breakpoints = laneBreakpoints({ enabled: true, points });
  return breakpoints ? valueAt(breakpoints, time) : fallback;
}

// Adds a point, or sets the value of the one already there (closer than one step).
// Returns { points, index }.
export function addPoint(points, time, value, curve = 'linear') {
  const near = points.findIndex(p => Math.abs(p.time - time) < STEP_SECONDS);
  if (near >= 0) return { points: points.map((p, i) => (i === near ? { ...p, value } : p)), index: near };
  const index = points.filter(p => p.time < time).length;
  return { points: [...points.slice(0, index), { time: micro(Math.max(0, time)), value, curve }, ...points.slice(index)], index };
}

// Moves or changes one point. It cannot pass its neighbours.
export function movePoint(points, index, change, lane) {
  const { min, max } = LANES[lane];
  const next = { ...points[index], ...change };
  const lowest = index > 0 ? points[index - 1].time + STEP_SECONDS : 0;
  const highest = index < points.length - 1 ? points[index + 1].time - STEP_SECONDS : Infinity;
  next.time = micro(clamp(next.time, lowest, Math.max(lowest, highest)));
  next.value = clamp(next.value, min, max);
  return points.map((p, i) => (i === index ? next : p));
}

export const deletePoint = (points, index) => points.filter((_, i) => i !== index);

// Replaces what the lane does between `from` and `to` with `take` (points inside the range; empty:
// clear it). The lane gets a point at each end with the value it had there, so nothing outside moves.
export function replaceRange(points, from, to, take, fallback) {
  const before = points.filter(p => p.time < from);
  const after = points.filter(p => p.time > to);
  // Keep one step from the neighbours that stay; the range only ever gets shorter.
  const start = micro(Math.max(0, from, before.length ? before.at(-1).time + STEP_SECONDS : 0));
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

// The points between two times, for the clipboard: times count from `from`, and both ends are included
// with the value the lane has there.
export function copyRange(points, from, to, fallback) {
  const inside = points.filter(p => p.time >= from && p.time <= to).map(p => ({ ...p, time: micro(p.time - from) }));
  if (!inside.length || inside[0].time > STEP_SECONDS) inside.unshift({ time: 0, value: laneValue(points, from, fallback), curve: 'linear' });
  if (to - from - inside.at(-1).time > STEP_SECONDS) inside.push({ time: micro(to - from), value: laneValue(points, to, fallback), curve: 'linear' });
  return inside;
}

export function pasteAt(points, clip, time, fallback) {
  const shifted = clip.map(p => ({ ...p, time: micro(p.time + time + STEP_SECONDS) }));
  return replaceRange(points, time, shifted.at(-1).time + STEP_SECONDS, shifted, fallback);
}

// Leaves out the points a straight line already describes to within `tolerance` (Douglas–Peucker on
// the value), so a recorded or drawn move has no noisy or redundant points.
export function thin(samples, tolerance) {
  if (samples.length <= 2) return [...samples];
  const keep = new Set([0, samples.length - 1]);
  const stack = [[0, samples.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const p = samples[a], q = samples[b];
    let worst = tolerance, at = -1;
    for (let i = a + 1; i < b; i++) {
      const line = q.time > p.time ? p.value + ((q.value - p.value) * (samples[i].time - p.time)) / (q.time - p.time) : p.value;
      const error = Math.abs(samples[i].value - line);
      if (error > worst) { worst = error; at = i; }
    }
    if (at >= 0) { keep.add(at); stack.push([a, at], [at, b]); }
  }
  return samples.filter((_, i) => keep.has(i));
}

export const TOLERANCE = Object.freeze({ pan: 0.01, width: 0.01, send: 0.01, depth: 0.01 }); // 1 %

// Adds a sample to a stroke drawn in either direction: going back over a time replaces what was there.
export function extendStroke(stroke, sample) {
  if (!stroke.length) return { samples: [sample], length: 1, last: sample.time };
  const lo = Math.min(stroke.last, sample.time), hi = Math.max(stroke.last, sample.time);
  const kept = stroke.samples.filter(s => s.time === stroke.last || s.time < lo || s.time > hi).filter(s => s.time !== sample.time);
  const samples = [...kept, sample].sort((a, b) => a.time - b.time);
  return { samples, length: samples.length, last: sample.time };
}

// A stroke or a recorded take as an edit of the lane.
export function applyTake(points, samples, lane, fallback) {
  const { min, max } = LANES[lane];
  const clean = thin(samples, TOLERANCE[lane]).map(s => ({ time: micro(s.time), value: Math.round(clamp(s.value, min, max) * 1e4) / 1e4, curve: 'linear' }));
  if (!clean.length) return points;
  // One step more on each side holds the two end points of the range.
  const shifted = clean[0].time < STEP_SECONDS ? [{ ...clean[0], time: STEP_SECONDS }, ...clean.slice(1)] : clean;
  return replaceRange(points, shifted[0].time - STEP_SECONDS, shifted.at(-1).time + STEP_SECONDS, shifted, fallback);
}

// Auto Pan written out as points (LAS-258): the same line, now editable one point at a time.
export const autoPanToPoints = (points, settings, fallback) => replaceRange(points, settings.from, autoPanEnd(settings), autoPanPoints(settings), fallback);

// Records a control gesture against session time (the audio clock). change() at every new value,
// finish() at the release; both return nothing until finish() gives the samples. Values are kept until
// they change, so a still hand records a flat line. Writes only inside `range` ({ from, to } or null).
export const STILL_SECONDS = 0.15; // longer than the gaps between the events of a moving hand
export function createTake(range = null) {
  const samples = [];
  const from = range?.from ?? 0, to = range?.to ?? Infinity;
  const push = (time, value) => {
    const last = samples.at(-1);
    if (last && time - last.time < STEP_SECONDS) { if (time >= last.time) last.value = value; return; }
    samples.push({ time, value });
  };
  return {
    inside: time => time >= from && time <= to,
    change(time, value) {
      if (time < from || time > to) return;
      const last = samples.at(-1);
      if (last && time - last.time > STILL_SECONDS) push(time - STEP_SECONDS * 2, last.value);
      push(time, value);
    },
    finish(time) {
      const last = samples.at(-1);
      if (last) push(Math.min(to - STEP_SECONDS, Math.max(time, last.time)), last.value);
      return samples;
    },
  };
}

// Undo and redo of edits, one timeline per stem and lane, apart from the mixer's own history. A step
// holds what the lane consists of (its points, and Auto Pan). Switching a lane on or off is not an edit. A lane changed from elsewhere (a recalled session) drops
// the steps that no longer fit it.
export function createEditHistory(limit = 100) {
  const lanes = new Map();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const get = (key, state) => {
    const entry = lanes.get(key);
    if (entry && same(entry.now, state)) return entry;
    const fresh = { now: state, past: [], future: [] };
    lanes.set(key, fresh);
    return fresh;
  };
  return {
    can: (key, state) => { const { past, future } = get(key, state); return { undo: past.length > 0, redo: future.length > 0 }; },
    record(key, before, after) {
      const entry = get(key, before);
      lanes.set(key, { now: after, past: [...entry.past, before].slice(-limit), future: [] });
    },
    // The state to go back or forward to, or null.
    step(key, state, direction) {
      const { past, future } = get(key, state);
      const target = direction === 'undo' ? past.at(-1) : future[0];
      if (!target) return null;
      lanes.set(key, direction === 'undo' ? { now: target, past: past.slice(0, -1), future: [state, ...future] } : { now: target, past: [...past, state], future: future.slice(1) });
      return target;
    },
  };
}

// What one undo step of a lane holds.
export const laneState = (automation, lane) => (lane === 'pan' ? { points: automation.pan.points, autoPan: automation.autoPan } : { points: automation[lane].points });

// Writes one lane of a stem: { points, enabled, autoPan }, each optional. Throws and changes nothing
// when the session refuses it.
export function writeLane(store, stem, lane, { autoPan, ...patch }) {
  store.act('setAutomation', stem.id, { [lane]: { ...stem.automation[lane], ...patch }, ...(autoPan === undefined ? {} : { autoPan }) });
}

// One finished edit, one undo step. A lane that had no points yet also starts playing. Returns the
// step ({ before, after }), or null when nothing changed.
export function editLane(store, history, stem, lane, points, more = {}) {
  const before = laneState(stem.automation, lane);
  if (JSON.stringify({ ...before, points, ...more }) === JSON.stringify(before)) return null;
  const starts = !before.points.length && points.length > 0;
  writeLane(store, stem, lane, { points, enabled: stem.automation[lane].enabled || starts, ...more });
  const after = laneState(store.getStems().find(s => s.id === stem.id).automation, lane);
  history.record(`${stem.trackId}:${lane}`, before, after);
  return { before, after };
}

export const tooMany = points => points.length > MAX_POINTS;
