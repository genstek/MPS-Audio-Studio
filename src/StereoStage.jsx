import React, { useEffect, useRef, useState } from 'react';
import { heardValue, laneAutomated, laneSetting } from './dsp/stem-automation.js';
import { DEFAULT_DEPTH, DEPTH_LIMITS } from './dsp/stem-depth.js';
import { DEFAULT_WIDTH } from './dsp/stem-width.js';
import { ELEVATION_LIMITS, FULL_PAN_DEGREES } from './elevation.js';
import { applyTake, createFollower, createTake, editLane, laneState, writeLane } from './automation-edit.js';
import { NumberField } from './NumberField.jsx';

// The stems on a stage seen from above (LAS-260): left–right is the pan, front–back the depth, the bar
// is the width. The stage holds no positions of its own: it reads and writes the strip settings and
// automation lanes that the sliders, the timeline and the render use.
const HIT_PIXELS = 16; // points closer than this are one pile; clicking it again takes the next one
const MOVE_PIXELS = 3;
const STILL_KEYS_MS = 800; // arrow keys closer together than this are one undo step
const UNDO_LIMIT = 100;

const percent = value => Math.round(value * 100);
const side = value => (percent(value) === 0 ? 'centre' : `${Math.abs(percent(value))} % ${value < 0 ? 'left' : 'right'}`);
const back = value => (percent(value) === 0 ? 'front' : `${percent(value)} % back`);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const hundredths = v => Math.round(v * 100) / 100;
// Where a value is on the stage, in percent of it; a margin keeps the points at the edge whole.
const left = pan => 50 + pan * 45;
const top = depth => 88 - depth * 76;
const settingsOf = ({ pan, width, depth }) => ({ pan, width, depth });

export function StereoStage({ stems, store, history, live, playing, elevation }) {
  const [stemId, setStemId] = useState(null);
  const [armed, setArmed] = useState(false); // record moves while playing
  const [problem, setProblem] = useState('');
  const [undo, setUndo] = useState({ past: [], future: [] });
  const [hand, setHand] = useState(null); // { id, pan, depth }: a move being recorded
  const area = useRef(null);
  const drag = useRef(null);
  const latest = useRef({});

  const stem = stems.find(s => s.id === stemId) ?? stems[0];
  const byId = id => store.getStems().find(s => s.id === id);
  const placeOf = s => (hand?.id === s.id ? hand : { pan: heardValue(s, 'pan', live.position), depth: s.depth.enabled ? heardValue(s, 'depth', live.position) : 0 });
  const place = placeOf(stem);
  const moves = lane => laneAutomated(stem.automation, lane) && (lane !== 'depth' || stem.depth.enabled);

  // --- settings ---------------------------------------------------------------------------------
  function setDepth(id, patch) {
    const done = store.session()?.setDepth(id, patch);
    store.refresh(); // the setting is there at once; the first time, the sound follows in a moment
    return done?.catch(failure => setProblem(failure.message)).finally(store.refresh);
  }
  function apply(id, { pan, width, depth }) {
    if (pan !== undefined) store.act('setPan', id, pan);
    if (width !== undefined) store.act('setWidth', id, width);
    if (depth !== undefined) setDepth(id, depth);
  }
  // One undo step: only the settings that differ, of this one stem. `merge` is the step that this one
  // continues (arrow keys in a row). Returns the step.
  function record(target, before, merge = null) {
    const now = byId(target.id);
    if (!now) return merge;
    const changed = Object.keys(before).filter(key => JSON.stringify(before[key]) !== JSON.stringify(now[key]));
    if (!changed.length && !merge) return null;
    const pick = source => Object.fromEntries(changed.map(key => [key, source[key]]));
    const entry = { trackId: target.trackId, name: target.name, before: pick(before), after: pick(now) };
    push(entry, merge);
    return entry;
  }
  const push = (entry, merge = null) => setUndo(({ past }) => ({ past: [...past.filter(e => e !== merge), entry].slice(-UNDO_LIMIT), future: [] }));
  function change(patch) {
    endKeys();
    const before = settingsOf(stem);
    setProblem('');
    apply(stem.id, patch);
    record(stem, before);
  }
  function step(direction) {
    endKeys();
    const entry = direction === 'undo' ? undo.past.at(-1) : undo.future[0];
    if (!entry) return;
    setUndo(({ past, future }) => (direction === 'undo' ? { past: past.slice(0, -1), future: [entry, ...future] } : { past: [...past, entry], future: future.slice(1) }));
    const target = store.getStems().find(s => s.trackId === entry.trackId);
    if (!target) { setProblem(`${entry.name} is no longer in the session.`); return; }
    setProblem('');
    setStemId(target.id);
    if (!entry.lanes) { apply(target.id, direction === 'undo' ? entry.before : entry.after); return; }
    // A recorded move: a step of the timeline's own undo, unless the lane was edited there since.
    for (const { lane, before, after } of entry.lanes) {
      const present = laneState(target.automation, lane);
      if (JSON.stringify(present) !== JSON.stringify(direction === 'undo' ? after : before)) { setProblem(`The ${lane} lane was edited in the timeline since then. Undo it there, under Automation.`); return; }
    }
    for (const { lane } of entry.lanes) {
      const current = byId(target.id);
      const state = history.step(`${target.trackId}:${lane}`, laneState(current.automation, lane), direction);
      if (state) writeLane(store, current, lane, state);
    }
    if (entry.depthOn) setDepth(target.id, { enabled: direction === 'redo' });
  }

  // --- moving: by hand (settings) or recorded (lanes) --------------------------------------------
  // Moves one stem to a place. A lane that plays decides its own direction, so that one does not move.
  function moveTo(target, next) {
    const held = ['pan', 'depth'].filter(lane => next[lane] !== undefined && next[lane] !== laneSetting(target, lane) && laneAutomated(target.automation, lane));
    const silent = held.includes('depth') && !target.depth.enabled;
    setProblem(silent ? `Depth of ${target.name} is off, but its timeline has depth points that would play. Turn depth on to hear them, or set the Depth lane to Manual under Automation.` : held.length ? `${held.map(lane => (lane === 'pan' ? 'Pan' : 'Depth')).join(' and ')} of ${target.name} ${held.length > 1 ? 'are' : 'is'} played by automation. Switch on Record moves, or set it to Manual under Automation.` : '');
    if (next.pan !== undefined && !held.includes('pan') && next.pan !== target.pan) store.act('setPan', target.id, next.pan);
    // Moving a stem back switches its depth on; bringing it to the front leaves it on at 0.
    if (next.depth !== undefined && !held.includes('depth') && next.depth !== target.depth.amount) setDepth(target.id, { amount: next.depth, enabled: target.depth.enabled || next.depth > 0 });
  }
  function recordTo(current, next) {
    const session = store.session();
    const position = session.position();
    if (!session.playing() || position < current.last || !current.follower.ranOn(position)) { finishTake(current, current.follower.last()); return; }
    current.last = position;
    for (const lane of ['pan', 'depth']) {
      if (!current.takes[lane] && Math.abs(next[lane] - current.origin[lane]) < 0.02) continue; // this direction is not being moved
      const target = byId(current.stem);
      if (lane === 'pan' && target.automation.autoPan?.enabled) { setProblem('Auto Pan is on for this stem, so its pan is not recorded. Switch it off or convert it to points first.'); continue; }
      if (lane === 'depth' && !target.depth.enabled) { setDepth(target.id, { enabled: true }); current.depthOn = true; }
      current.takes[lane] ??= createTake();
      current.takes[lane].change(position, next[lane]);
      session.touch(current.stem, lane, next[lane]);
    }
    setHand({ id: current.stem, pan: current.takes.pan ? next.pan : current.origin.pan, depth: current.takes.depth ? next.depth : current.origin.depth });
  }
  // `until`: where the take ended, when playback was stopped or moved since.
  function finishTake(current, until = null) {
    if (current.finished) return;
    current.finished = true;
    setHand(null);
    const session = store.session();
    const lanes = [];
    for (const [lane, take] of Object.entries(current.takes)) {
      const target = byId(current.stem);
      if (!session || !target) return;
      const samples = take.finish(Math.max(current.last, until ?? (session.playing() ? session.position() : 0)));
      session.release(current.stem, lane);
      try {
        const done = editLane(store, history, target, lane, applyTake(target.automation[lane].points, samples, lane, laneSetting(target, lane)), { enabled: true });
        if (done) lanes.push({ lane, ...done });
      } catch (failure) {
        setProblem(`${failure.message} Nothing was recorded.`);
      }
    }
    const target = byId(current.stem);
    if (lanes.length && target) push({ trackId: target.trackId, name: target.name, lanes, depthOn: current.depthOn });
  }
  useEffect(() => { latest.current = { finishTake }; });
  useEffect(() => {
    const current = drag.current;
    if (current?.recording && !current.finished && (!playing || !current.follower.ranOn(live.position))) latest.current.finishTake(current, current.follower.last());
  }, [playing, live.position]);
  useEffect(() => () => { if (drag.current?.recording) latest.current.finishTake(drag.current); }, []);

  function down(event) {
    if (event.button !== 0 || drag.current) return;
    const box = area.current.getBoundingClientRect();
    const pile = stems.filter(s => {
      const p = placeOf(s);
      return Math.hypot(box.left + (left(p.pan) / 100) * box.width - event.clientX, box.top + (top(p.depth) / 100) * box.height - event.clientY) <= HIT_PIXELS;
    });
    if (!pile.length) return;
    const was = pile.findIndex(s => s.id === stem.id);
    const target = was >= 0 ? pile[was] : pile.at(-1);
    event.preventDefault();
    endKeys();
    area.current.setPointerCapture(event.pointerId);
    area.current.querySelector(`[data-stem="${target.id}"]`)?.focus({ preventScroll: true });
    setStemId(target.id);
    setProblem('');
    const origin = placeOf(target);
    drag.current = { pointer: event.pointerId, stem: target.id, box, x: event.clientX, y: event.clientY, origin, before: settingsOf(target), moved: false, next: was >= 0 && pile.length > 1 ? pile[(was + 1) % pile.length].id : null, recording: armed && playing, takes: {}, going: {}, last: store.session().position(), follower: createFollower(store.session().position()) };
    if (armed && !playing) setProblem('Record moves is on, but nothing plays: this move changes the settings, not the timeline.');
  }
  function move(event) {
    const current = drag.current;
    if (current?.pointer !== event.pointerId || current.finished) return;
    const dx = event.clientX - current.x, dy = event.clientY - current.y;
    if (!current.moved && Math.hypot(dx, dy) < MOVE_PIXELS) return;
    current.moved = true;
    const next = {
      pan: hundredths(clamp(current.origin.pan + (dx / current.box.width) * (100 / 45), -1, 1)),
      depth: hundredths(clamp(current.origin.depth - (dy / current.box.height) * (100 / 76), 0, 1)),
    };
    if (current.recording) { recordTo(current, next); return; }
    const target = byId(current.stem);
    // Only the directions the drag has gone in: a move sideways leaves the depth alone.
    for (const lane of ['pan', 'depth']) if (next[lane] !== hundredths(current.origin[lane])) current.going[lane] = true;
    if (target) moveTo(target, Object.fromEntries(Object.keys(current.going).map(lane => [lane, next[lane]])));
  }
  function up(event) {
    const current = drag.current;
    if (current?.pointer !== event.pointerId) return;
    drag.current = null;
    if (!current.moved) { if (current.next && event.type === 'pointerup') setStemId(current.next); return; }
    if (current.recording) { finishTake(current); return; }
    const target = byId(current.stem);
    if (target) record(target, current.before);
  }
  const keys = useRef(null); // { id, before, entry, timer }: arrow keys in a row, one undo step
  function key(event) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      event.stopPropagation();
      step(event.shiftKey ? 'redo' : 'undo');
      return;
    }
    const by = event.shiftKey ? 0.01 : 0.05;
    const change = { ArrowLeft: ['pan', -by], ArrowRight: ['pan', by], ArrowUp: ['depth', by], ArrowDown: ['depth', -by] }[event.key];
    if (!change) return;
    event.preventDefault();
    if (keys.current?.id !== stem.id) endKeys();
    keys.current ??= { id: stem.id, before: settingsOf(byId(stem.id)), entry: null, timer: null };
    const row = keys.current;
    clearTimeout(row.timer);
    row.timer = setTimeout(endKeys, STILL_KEYS_MS);
    const [lane, amount] = change;
    const target = byId(stem.id);
    const from = lane === 'pan' ? target.pan : target.depth.enabled ? target.depth.amount : 0;
    moveTo(target, { [lane]: hundredths(clamp(from + amount, lane === 'pan' ? -1 : 0, 1)) });
    row.entry = record(target, row.before, row.entry);
  }
  function endKeys() {
    clearTimeout(keys.current?.timer);
    keys.current = null;
  }
  useEffect(() => () => clearTimeout(keys.current?.timer), []);

  async function setElevation(settings) {
    setProblem('');
    try {
      await store.session()?.setElevation(stem.id, settings);
    } catch (failure) {
      setProblem(failure.message);
    }
    store.refresh();
  }
  const raised = elevation?.id === stem.id ? elevation : null;
  const raisedElsewhere = elevation && !raised ? stems.find(s => s.id === elevation.id) : null;

  const { depth } = stem;
  const number = stems.indexOf(stem) + 1;
  return (
    <section className="automation stage" aria-labelledby="stage-title">
      <h3 id="stage-title">Stage</h3>
      <div className="automation-row">
        <label>Stem
          <select value={stem.id} onChange={event => setStemId(Number(event.target.value))}>{stems.map((s, i) => <option key={s.id} value={s.id}>{i + 1}. {s.name}</option>)}</select>
        </label>
        <span className="automation-buttons">
          <button type="button" data-mode="write" aria-pressed={armed} onClick={() => setArmed(!armed)}>Record moves</button>
          <button type="button" disabled={!undo.past.length} onClick={() => step('undo')}>Undo move</button>
          <button type="button" disabled={!undo.future.length} onClick={() => step('redo')}>Redo move</button>
        </span>
      </div>
      <p className="fine-print">Left and right is the pan, up is further back, the bar is the width. Drag a point, or select it and use the arrow keys (with Shift in small steps). Points on top of each other: click again for the next one. {armed ? 'Record moves is on: while the stems play, a drag is written into the timeline.' : 'A drag changes the settings, not the timeline.'}</p>
      {problem && <p className="account-error" role="alert">{problem}</p>}
      <div ref={area} className={`stage-area${armed ? ' is-armed' : ''}`} role="group" aria-label={`Stage with ${stems.length} stem${stems.length === 1 ? '' : 's'}`}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}>
        <span className="stage-label is-back" aria-hidden="true">Back</span>
        <span className="stage-label is-front" aria-hidden="true">Front (listener)</span>
        <span className="stage-centre" aria-hidden="true" />
        {stems.map((s, i) => {
          const p = placeOf(s);
          const width = s.widthApplies ? (s.width.enabled ? heardValue(s, 'width', live.position) : 1) : 0;
          const automatic = laneAutomated(s.automation, 'pan') || (s.depth.enabled && laneAutomated(s.automation, 'depth'));
          return (
            <button key={s.id} type="button" data-stem={s.id} tabIndex={s.id === stem.id ? 0 : -1} aria-pressed={s.id === stem.id}
              className={`stage-point${s.id === stem.id ? ' is-selected' : ''}${s.audible ? '' : ' is-silent'}${automatic ? ' is-automated' : ''}`}
              style={{ left: `${left(p.pan)}%`, top: `${top(p.depth)}%` }} onKeyDown={key} onFocus={() => setStemId(s.id)}
              aria-label={`${i + 1}. ${s.name}: ${side(p.pan)}, ${back(p.depth)}, width ${percent(width)} %${automatic ? ', moved by automation' : ''}${s.audible ? '' : ', silent'}`}>
              <span className="stage-width" style={{ width: `${width * 40}px` }} aria-hidden="true" />
              <span className="stage-number" aria-hidden="true">{i + 1}</span>
              <span className="stage-name" aria-hidden="true">{s.name}</span>
            </button>
          );
        })}
      </div>
      <fieldset className="automation-row">
        <legend>{number}. {stem.name}: {side(place.pan)}, {back(place.depth)}</legend>
        <NumberField label="Stage pan (%, left is negative)" step="1" min={-100} max={100} disabled={moves('pan')} value={percent(moves('pan') ? place.pan : stem.pan)} onCommit={value => change({ pan: value / 100 })} />
        <NumberField label="Stage depth (%)" step="1" min={0} max={100} disabled={laneAutomated(stem.automation, 'depth')} value={percent(moves('depth') ? place.depth : depth.amount)} onCommit={value => change({ depth: { amount: value / 100, enabled: depth.enabled || value > 0 } })} />
        <NumberField label="Stage width (%)" step="5" min={0} max={200} disabled={!stem.widthApplies || (stem.width.enabled && laneAutomated(stem.automation, 'width'))} value={percent(stem.width.enabled ? stem.width.width : 1)} onCommit={value => change({ width: { ...stem.width, enabled: true, width: value / 100 } })} />
        <span className="automation-buttons">
          <button type="button" onClick={() => change({ pan: 0, width: { ...DEFAULT_WIDTH }, depth: { ...DEFAULT_DEPTH } })}>Reset position</button>
        </span>
        {!stem.widthApplies && <p className="fine-print">Mono stem: no side signal, so width has no effect.</p>}
      </fieldset>
      <fieldset className="automation-row">
        <legend>Depth reflections ({depth.enabled ? 'on' : 'off'})</legend>
        <span className="automation-buttons">
          <button type="button" aria-pressed={depth.enabled} onClick={() => change({ depth: { enabled: !depth.enabled } })}>Depth {depth.enabled ? 'on' : 'off'}</button>
          <button type="button" aria-pressed={stem.comparedDb !== null} disabled={!depth.enabled} onClick={() => store.act('compareDepth', stem.id, stem.comparedDb === null)}>Compare without depth</button>
        </span>
        <NumberField label="Pre-delay (ms)" step="1" min={DEPTH_LIMITS.preDelayMs[0]} max={DEPTH_LIMITS.preDelayMs[1]} value={depth.preDelayMs} onCommit={preDelayMs => change({ depth: { preDelayMs } })} />
        <NumberField label="Reflection level (dB)" step="1" min={DEPTH_LIMITS.levelDb[0]} max={DEPTH_LIMITS.levelDb[1]} value={depth.levelDb} onCommit={levelDb => change({ depth: { levelDb } })} />
        <NumberField label="Reflections low cut (Hz)" step="10" min={DEPTH_LIMITS.lowCutHz[0]} max={DEPTH_LIMITS.lowCutHz[1]} value={depth.lowCutHz} onCommit={lowCutHz => change({ depth: { lowCutHz } })} />
        <NumberField label="Reflections high cut (Hz)" step="100" min={DEPTH_LIMITS.highCutHz[0]} max={DEPTH_LIMITS.highCutHz[1]} value={depth.highCutHz} onCommit={highCutHz => change({ depth: { highCutHz } })} />
        {stem.comparedDb !== null && <p className="automation-note" role="status">You hear this stem without its reflections, {stem.comparedDb >= 0 ? 'raised' : 'lowered'} by {Math.abs(stem.comparedDb).toFixed(1)} dB to the same average level. Exports always have the reflections.</p>}
        <p className="fine-print">Depth adds early reflections, like the first echoes of a room: further back means more of them beside the unchanged direct sound. The low cut keeps the bass out of them. It makes a sound seem further away, not higher or lower: height is a different thing. On single drums or clicks, high amounts can be heard as separate echoes.</p>
      </fieldset>
      <details className="stage-experiment" open={elevation ? true : undefined}>
        <summary>Headphone height (experiment{elevation ? ', on' : ''})</summary>
        <div className="automation-row">
          <span className="automation-buttons">
            <button type="button" aria-pressed={Boolean(raised)} onClick={() => setElevation(raised ? null : {})}>Height {raised ? 'on' : 'off'}</button>
            <button type="button" aria-pressed={raised?.heard === 'height'} disabled={!raised} onClick={() => setElevation({ heard: 'height' })}>Hear height</button>
            <button type="button" aria-pressed={raised?.heard === 'stereo'} disabled={!raised} onClick={() => setElevation({ heard: 'stereo' })}>Hear stereo</button>
          </span>
          <NumberField label="Height (degrees, up is positive)" step="5" min={ELEVATION_LIMITS[0]} max={ELEVATION_LIMITS[1]} disabled={!raised} value={raised?.degrees ?? 30} onCommit={degrees => setElevation({ degrees })} />
        </div>
        {raised && <p className="automation-note" role="status">Experiment on: {stem.name} plays {raised.heard === 'height' ? `at ${raised.degrees}° with a level change of ${raised.matchDb.toFixed(1)} dB to match stereo` : 'in normal stereo'}. Exports and saved files do not have it.{raised.pan !== stem.pan ? ' The pan has changed since; press Hear height to follow it.' : ''}</p>}
        {raisedElsewhere && <p className="automation-note">The experiment is on for {raisedElsewhere.name}. Switching it on here moves it to this stem.</p>}
        <p className="fine-print">For headphones only. The browser's own model of a head replaces the pan of this one stem (100 % pan is {FULL_PAN_DEGREES}° to the side). Many people hear a change of tone or a sound inside the head instead of height, and ordinary speakers cannot give height this way. Pan automation and width do not act on the stem while you hear height. The master meters show what you hear, so read them with the experiment off.</p>
      </details>
    </section>
  );
}
