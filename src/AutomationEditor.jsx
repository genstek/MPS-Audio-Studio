import React, { useEffect, useRef, useState } from 'react';
import { AUTO_PAN_LIMITS, autoPanEnd, DEFAULT_AUTO_PAN, LANES, panBreakpoints, STEP_SECONDS, valueAt } from './dsp/stem-automation.js';
import { DELAY_LIMITS, delayTailSeconds } from './dsp/stem-delay.js';
import { addPoint, applyTake, autoPanToPoints, copyRange, createTake, deletePoint, extendStroke, laneValue, movePoint, pasteAt, replaceRange } from './automation-edit.js';

// Pan and Width automation of one stem on a timeline (LAS-257). The lane shown is the session's own
// (stem.automation), so what is drawn here is what plays and what the WAV gets. Every finished edit is
// one call to session.setAutomation and one step of the lane's own undo.
const MODES = [
  ['manual', 'Manual', 'The slider decides; the points are kept but not played.'],
  ['read', 'Read', 'The points play. Drag a point to move it, drag the background to select a time range.'],
  ['draw', 'Draw', 'Draw a move on the graph; it replaces the lane where you draw.'],
  ['write', 'Write', 'Armed: while the stems play, moving the control below records its move into the lane.'],
];
const MAX_HANDLES = 300; // drawn at once; zoom in to reach the others
const KEY_GESTURE_MS = 600; // arrow keys closer together than this are one recorded gesture

const percent = value => Math.round(value * 100);
const describe = {
  pan: value => (percent(value) === 0 ? 'centre' : `${Math.abs(percent(value))} % ${value < 0 ? 'left' : 'right'}`),
  width: value => `${percent(value)} %${value === 0 ? ' (mono)' : percent(value) === 100 ? ' (unchanged)' : ''}`,
  send: value => `${percent(value)} %`,
};
const SCALE = { pan: ['R', 'C', 'L'], width: ['200 %', '100 %', '0 %'], send: ['100 %', '50 %', '0 %'] };
const VALUE_LABEL = { pan: 'Pan (%, left is negative)', width: 'Width (%)', send: 'Send (%)' };
const settingOf = (stem, lane) => (lane === 'pan' ? stem.pan : lane === 'width' ? stem.width.width : stem.delay.send);
const PHRASE_EDGE = 0.02; // seconds a send takes to open and close around a phrase
const seconds = value => `${value.toFixed(3)} s`;
// What one undo step of a lane holds.
const snapshot = (automation, lane) => (lane === 'pan' ? { points: automation.pan.points, autoPan: automation.autoPan } : { points: automation[lane].points });

// A number applied on Enter or when the field is left; Escape or something that is no number restores it.
function NumberField({ label, value, step, min, max, disabled, onCommit }) {
  const [draft, setDraft] = useState(null);
  function commit() {
    if (draft === null) return;
    setDraft(null);
    const number = Number(draft);
    if (draft.trim() !== '' && Number.isFinite(number)) onCommit(Math.min(max, Math.max(min, number)));
  }
  return (
    <label>{label}
      <input type="number" step={step} min={min} max={max} disabled={disabled} value={draft ?? value}
        onChange={event => setDraft(event.target.value)} onBlur={commit}
        onKeyDown={event => { if (event.key === 'Enter') commit(); if (event.key === 'Escape') { event.preventDefault(); setDraft(null); } }} />
    </label>
  );
}

export function AutomationEditor({ stems, store, history, live, duration, playing }) {
  const [stemId, setStemId] = useState(null);
  const [lane, setLane] = useState('pan');
  const [tool, setTool] = useState('read'); // how an automated lane is edited: read, draw or write
  const [selected, setSelected] = useState(null); // index of the selected point
  const [range, setRange] = useState(null); // { from, to } in seconds, or the whole lane
  const [view, setView] = useState(null); // { from, to } shown, or everything
  const [draft, setDraft] = useState(null); // points while a drag is not finished
  const [clip, setClip] = useState(null); // { lane, points }
  const [hand, setHand] = useState(null); // the value of the write control while it is held
  const [problem, setProblem] = useState('');
  const graph = useRef(null);
  const drag = useRef(null);
  const take = useRef(null); // { recorder, id, lane, last, pointer, timer }
  const latest = useRef({});

  const stem = stems.find(s => s.id === stemId) ?? stems[0];
  const { min, max, neutral, label } = LANES[lane];
  const { points: saved, enabled } = stem.automation[lane];
  const points = draft ?? saved;
  const applies = lane !== 'width' || stem.widthApplies;
  const fallback = settingOf(stem, lane);
  const { delay } = stem;
  const mode = enabled ? tool : 'manual';
  const end = Math.max(duration, saved.at(-1)?.time ?? 0, 1);
  const shown = view ?? { from: 0, to: end };
  const span = shown.to - shown.from;
  const point = selected === null ? null : points[selected] ?? null;
  const historyKey = `${stem.trackId}:${lane}`;
  const { undo: canUndo, redo: canRedo } = history.can(historyKey, snapshot(stem.automation, lane));
  const autoPan = lane === 'pan' ? stem.automation.autoPan ?? DEFAULT_AUTO_PAN : null;

  function write(target, name, { autoPan: nextAutoPan, ...patch }) {
    try {
      store.act('setAutomation', target.id, { [name]: { ...target.automation[name], ...patch }, ...(nextAutoPan === undefined ? {} : { autoPan: nextAutoPan }) });
      setProblem('');
      return true;
    } catch (failure) {
      setProblem(`${failure.message} Nothing was changed.`);
      return false;
    }
  }
  // One finished edit: one undo step. Editing a lane that had no points yet also starts playing it.
  function edit(next, target = stem, name = lane, more = {}) {
    const before = snapshot(target.automation, name);
    if (JSON.stringify({ ...before, points: next, ...more }) === JSON.stringify(before)) return;
    const starts = !before.points.length && next.length > 0;
    if (write(target, name, { points: next, enabled: target.automation[name].enabled || starts, ...more })) history.record(`${target.trackId}:${name}`, before, snapshot(store.getStems().find(s => s.id === target.id).automation, name));
  }
  // The delay's own settings (LAS-259). They are strip settings, like gain, not steps of the undo.
  async function setDelay(patch) {
    setProblem('');
    try {
      await store.session().setDelay(stem.id, patch);
    } catch (failure) {
      setProblem(failure.message);
    }
    store.refresh();
  }
  // Only the selected phrase feeds the delay; the send is closed before and after it.
  function sendOnlyRange() {
    const { from, to } = range;
    const phrase = [[from, 0], [from + PHRASE_EDGE, 1], [to, 1], [to + PHRASE_EDGE, 0]].map(([time, value]) => ({ time, value, curve: 'linear' }));
    setSelected(null);
    edit(phrase, stem, 'send', { enabled: true });
  }
  const setAutoPan = patch => edit(saved, stem, 'pan', { autoPan: { ...autoPan, ...patch } });
  function step(direction) {
    const target = history.step(historyKey, snapshot(stem.automation, lane), direction);
    if (!target) return;
    setSelected(null);
    write(stem, lane, target);
  }
  function choose(next) {
    finishTake();
    if (next === 'manual') write(stem, lane, { enabled: false });
    else {
      setTool(next);
      if (!enabled) write(stem, lane, { enabled: true });
    }
  }
  function reset() { finishTake(); setSelected(null); setRange(null); setDraft(null); setProblem(''); drag.current = null; }

  // --- recording: the control's gesture against the session clock -------------------------------
  function finishTake() {
    const current = take.current;
    if (!current) return;
    take.current = null;
    clearTimeout(current.timer);
    const session = latest.current.session();
    const target = store.getStems().find(s => s.id === current.id);
    setHand(null);
    if (!session || !target) return;
    const position = session.playing() ? session.position() : current.last;
    const samples = current.recorder.finish(Math.max(position, current.last));
    session.release(current.id, current.lane);
    edit(applyTake(target.automation[current.lane].points, samples, current.lane, settingOf(target, current.lane)), target, current.lane);
  }
  function gesture(value) {
    const session = latest.current.session();
    const position = session.position();
    if (!session.playing()) { setProblem('Press Play first: a move is recorded while the stems play.'); return; }
    if (take.current && position < take.current.last) finishTake(); // seeked back or started again
    const recorder = take.current?.recorder ?? createTake(range);
    if (!recorder.inside(position)) {
      finishTake();
      setProblem(`Outside the selected ${seconds(range.from)} – ${seconds(range.to)}: nothing is recorded there.`);
      return;
    }
    setProblem('');
    take.current ??= { recorder, id: stem.id, lane, pointer: false, timer: null };
    take.current.last = position;
    recorder.change(position, value);
    session.touch(stem.id, lane, value);
    setHand(value);
  }
  function settleKeys() {
    const current = take.current;
    if (!current || current.pointer) return;
    clearTimeout(current.timer);
    current.timer = setTimeout(() => latest.current.finishTake(), KEY_GESTURE_MS);
  }
  useEffect(() => { latest.current = { finishTake, session: store.session }; });
  // The take ends with the playback, with the armed range, and when the editor goes away.
  useEffect(() => {
    if (take.current && (!playing || !take.current.recorder.inside(live.position) || live.position < take.current.last - 0.2)) latest.current.finishTake();
  }, [playing, live.position]);
  useEffect(() => () => latest.current.finishTake(), []);

  // --- the graph --------------------------------------------------------------------------------
  const x = time => ((time - shown.from) / span) * 100;
  const y = value => ((max - value) / (max - min)) * 100;
  function at(event) {
    const box = graph.current.getBoundingClientRect();
    const px = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    const py = Math.min(1, Math.max(0, (event.clientY - box.top) / box.height));
    return { time: shown.from + px * span, value: Math.round((max - py * (max - min)) * 100) / 100 };
  }
  function down(event) {
    if (event.button !== 0 || drag.current || !applies) return;
    const index = event.target.dataset?.point;
    graph.current.setPointerCapture(event.pointerId);
    graph.current.focus({ preventScroll: true });
    const start = at(event);
    if (index !== undefined && mode !== 'draw') {
      setSelected(Number(index));
      drag.current = { kind: 'point', id: event.pointerId, index: Number(index), start, moved: false };
    } else if (mode === 'draw') {
      const stroke = extendStroke({ samples: [] }, start);
      drag.current = { kind: 'draw', id: event.pointerId, stroke };
      setSelected(null);
      setDraft(applyTake(saved, stroke.samples, lane, fallback));
    } else {
      drag.current = { kind: 'range', id: event.pointerId, start, moved: false };
      setSelected(null);
    }
  }
  function move(event) {
    const current = drag.current;
    if (current?.id !== event.pointerId) return;
    const here = at(event);
    if (current.kind === 'draw') {
      current.stroke = extendStroke(current.stroke, here);
      current.points = applyTake(saved, current.stroke.samples, lane, fallback);
      setDraft(current.points);
    } else if (current.kind === 'point') {
      if (!current.moved && Math.abs(x(here.time) - x(current.start.time)) < 0.3 && here.value === current.start.value) return;
      current.moved = true;
      current.points = movePoint(saved, current.index, here, lane);
      setDraft(current.points);
    } else if (current.moved || Math.abs(x(here.time) - x(current.start.time)) > 0.5) {
      current.moved = true;
      setRange({ from: Math.min(current.start.time, here.time), to: Math.max(current.start.time, here.time) });
    }
  }
  function up(event, commit) {
    const current = drag.current;
    if (current?.id !== event.pointerId) return;
    drag.current = null;
    setDraft(null);
    if (!commit) return;
    if (current.kind === 'range' && !current.moved) setRange(null);
    if (current.kind === 'draw') edit(current.points ?? applyTake(saved, current.stroke.samples, lane, fallback));
    if (current.kind === 'point' && current.points) edit(current.points);
  }
  function addAt(time, value = laneValue(saved, time, fallback)) {
    const next = addPoint(saved, time, value);
    edit(next.points);
    setSelected(next.index);
  }
  function remove() {
    if (!point) return;
    edit(deletePoint(saved, selected));
    setSelected(saved.length > 1 ? Math.min(selected, saved.length - 2) : null);
  }
  function key(event) {
    const command = event.ctrlKey || event.metaKey;
    const letter = event.key.toLowerCase();
    const handled = () => { event.preventDefault(); event.stopPropagation(); };
    if (command && (letter === 'z' || letter === 'y')) { handled(); step(letter === 'y' || event.shiftKey ? 'redo' : 'undo'); return; } // not the mixer's undo
    if (command && letter === 'c') { handled(); copy(); return; }
    if (command && letter === 'v') { handled(); paste(); return; }
    if (command || event.altKey || event.target !== graph.current) return;
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey && points.length) {
      handled();
      const direction = event.key === 'ArrowLeft' ? -1 : 1;
      setSelected(point ? Math.min(points.length - 1, Math.max(0, selected + direction)) : direction > 0 ? 0 : points.length - 1);
    } else if (point && event.shiftKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      handled();
      const change = { ArrowLeft: { time: point.time - 0.05 }, ArrowRight: { time: point.time + 0.05 }, ArrowUp: { value: point.value + 0.05 }, ArrowDown: { value: point.value - 0.05 } }[event.key];
      edit(movePoint(saved, selected, change, lane));
    } else if (point && (event.key === 'Delete' || event.key === 'Backspace')) { handled(); remove(); }
  }
  function copy() {
    if (range) setClip({ lane, points: copyRange(saved, range.from, range.to, fallback) });
    else if (point) setClip({ lane, points: [{ ...point, time: 0 }] });
  }
  function paste() {
    if (clip?.lane !== lane) return;
    if (clip.points.length === 1) addAt(live.position, clip.points[0].value);
    else edit(pasteAt(saved, clip.points, live.position, fallback));
  }
  function zoom(factor) {
    const next = Math.min(end, Math.max(0.5, span * factor));
    if (next >= end) { setView(null); return; }
    const centre = point && point.time >= shown.from && point.time <= shown.to ? point.time : live.position >= shown.from && live.position <= shown.to ? live.position : (shown.from + shown.to) / 2;
    const from = Math.min(end - next, Math.max(0, centre - next / 2));
    setView({ from, to: from + next });
  }
  const pan = direction => setView({ from: Math.min(end - span, Math.max(0, shown.from + direction * span / 2)), to: Math.min(end, Math.max(span, shown.to + direction * span / 2)) });

  // The straight lines that play (a hold as a step), in a stretched unit square.
  const start = laneValue(points, shown.from, fallback), stop = laneValue(points, shown.to, fallback);
  const inView = points.map((p, index) => ({ ...p, index })).filter(p => p.time >= shown.from && p.time <= shown.to);
  const before = points.filter(p => p.time < shown.from).at(-1);
  let path = `M0,${y(start)}`;
  let previous = before;
  for (const p of inView) {
    if (previous?.curve === 'hold') path += `L${x(p.time - STEP_SECONDS)},${y(previous.value)}`;
    path += `L${x(p.time)},${y(p.value)}`;
    previous = p;
  }
  path += previous?.curve === 'hold' && points.at(-1).time > shown.to ? `L100,${y(previous.value)}` : `L100,${y(stop)}`;
  // With Auto Pan on, the line that is heard: the wave in its range, the points or the slider elsewhere.
  const heard = autoPan?.enabled ? panBreakpoints({ pan: { enabled, points }, autoPan }, fallback) : null;
  const heardPath = heard && `M0,${y(valueAt(heard, shown.from))}${heard.filter(p => p.time > shown.from && p.time < shown.to).map(p => `L${x(p.time)},${y(p.value)}`).join('')}L100,${y(valueAt(heard, shown.to))}`;
  const now = heard ? valueAt(heard, live.position) : enabled ? laneValue(points, live.position, fallback) : fallback;
  const current = hand ?? now;
  const selectionText = range ? `${seconds(range.from)} – ${seconds(range.to)}` : 'the whole lane';

  return (
    <section className="automation" aria-labelledby="automation-title" onKeyDown={key}>
      <h3 id="automation-title">Automation</h3>
      <div className="automation-row">
        <label>Stem
          <select value={stem.id} onChange={event => { reset(); setStemId(Number(event.target.value)); }}>
            {stems.map((s, i) => <option key={s.id} value={s.id}>{i + 1}. {s.name}</option>)}
          </select>
        </label>
        <div className="automation-buttons" role="group" aria-label="Automated parameter">
          {Object.entries(LANES).map(([name, info]) => <button key={name} type="button" aria-pressed={lane === name} onClick={() => { reset(); setLane(name); }}>{info.label}</button>)}
        </div>
        <div className="automation-buttons" role="group" aria-label="Automation mode">
          {MODES.map(([name, text]) => <button key={name} type="button" aria-pressed={mode === name} data-mode={name} disabled={!applies} onClick={() => choose(name)}>{text}</button>)}
        </div>
      </div>
      <p className="fine-print">{MODES.find(([name]) => name === mode)[2]}</p>
      {!applies && <p className="fine-print">This is a mono file. It has no side signal, so width has nothing to change; use Pan, or a stereo version of the stem.</p>}
      {lane === 'width' && applies && !stem.width.enabled && <p className="automation-note">Width is off for this stem, so its automation is not heard or exported. <button type="button" onClick={() => store.act('setWidth', stem.id, { enabled: true })}>Turn width on</button></p>}
      {lane === 'send' && !delay.enabled && <p className="automation-note">The delay is off for this stem, so its send does nothing. <button type="button" onClick={() => setDelay({ enabled: true })}>Turn delay on</button></p>}
      {problem && <p className="account-error" role="alert">{problem}</p>}

      <div className="automation-graph-frame">
        <span className="automation-scale" aria-hidden="true">{SCALE[lane].map(text => <span key={text}>{text}</span>)}</span>
        {/* The graph itself takes the keyboard (select, nudge, delete); the fields below do the same with numbers. */}
        <svg ref={graph} className={`automation-graph is-${mode}`} tabIndex={applies ? 0 : -1} role="group" aria-roledescription="automation graph"
          aria-label={`${label} automation of ${stem.name}: ${points.length} point${points.length === 1 ? '' : 's'}. Left and right arrows select a point, Shift and arrows move it, Delete removes it.`}
          onPointerDown={down} onPointerMove={move} onPointerUp={event => up(event, true)} onPointerCancel={event => up(event, false)}
          onDoubleClick={event => { if (mode !== 'draw' && applies && event.target.dataset?.point === undefined) { const here = at(event); addAt(here.time, here.value); } }}>
          <line x1="0" x2="100%" y1={`${y(neutral)}%`} y2={`${y(neutral)}%`} className="automation-neutral" />
          {range && <rect x={`${x(Math.max(range.from, shown.from))}%`} width={`${Math.max(0, x(Math.min(range.to, shown.to)) - x(Math.max(range.from, shown.from)))}%`} y="0" height="100%" className="automation-range" />}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" width="100%" height="100%" pointerEvents="none"><path d={path} className="automation-line" vectorEffect="non-scaling-stroke" />{heardPath && <path d={heardPath} className="automation-auto" vectorEffect="non-scaling-stroke" />}</svg>
          {inView.length <= MAX_HANDLES && inView.map(p => <circle key={p.index} data-point={p.index} cx={`${x(p.time)}%`} cy={`${y(p.value)}%`} r={p.index === selected ? 7 : 5} className={`automation-point${p.index === selected ? ' is-selected' : ''}`} />)}
          {live.position >= shown.from && live.position <= shown.to && <line x1={`${x(live.position)}%`} x2={`${x(live.position)}%`} y1="0" y2="100%" className="automation-playhead" />}
        </svg>
        <span className="automation-times" aria-hidden="true">{[0, 0.25, 0.5, 0.75, 1].map(f => <span key={f}>{(shown.from + f * span).toFixed(span < 10 ? 2 : 1)} s</span>)}</span>
      </div>
      {inView.length > MAX_HANDLES && <p className="fine-print">{inView.length} points in view; zoom in to drag single points.</p>}
      <p className="fine-print" data-testid="automation-readout">Playhead {seconds(live.position)} · {label} {describe[lane](current)}{autoPan?.enabled && live.position >= autoPan.from && live.position <= autoPanEnd(autoPan) ? ' (Auto Pan)' : mode === 'manual' ? ' (slider)' : ''}</p>

      <div className="automation-row automation-buttons">
        <button type="button" onClick={() => step('undo')} disabled={!canUndo}>Undo edit</button>
        <button type="button" onClick={() => step('redo')} disabled={!canRedo}>Redo edit</button>
        <button type="button" onClick={() => zoom(0.5)} disabled={span <= 0.5}>Zoom in</button>
        <button type="button" onClick={() => zoom(2)} disabled={!view}>Zoom out</button>
        <button type="button" onClick={() => pan(-1)} disabled={shown.from <= 0} aria-label="Show earlier">←</button>
        <button type="button" onClick={() => pan(1)} disabled={shown.to >= end} aria-label="Show later">→</button>
      </div>

      {mode === 'write' && applies && (
        <label className="automation-write">Record {label.toLowerCase()} of {stem.name}
          <input type="range" min={min * 100} max={max * 100} step="1" value={percent(current)} aria-valuetext={describe[lane](current)}
            onPointerDown={() => { if (take.current) take.current.pointer = true; drag.current = { kind: 'write' }; }}
            onPointerUp={() => { drag.current = null; finishTake(); }} onPointerCancel={() => { drag.current = null; finishTake(); }}
            onChange={event => { gesture(Number(event.target.value) / 100); if (take.current) take.current.pointer = drag.current?.kind === 'write'; settleKeys(); }} />
          <span className="fine-print">Writes to {selectionText}. Points outside a move stay as they are.</span>
        </label>
      )}

      <fieldset className="automation-row" disabled={!applies}>
        <legend>Point {point ? `${selected + 1} of ${points.length}` : `(none selected, ${points.length} in the lane)`}</legend>
        <NumberField key={`t${selected}`} label="Time (s)" step="0.001" min={0} max={end} disabled={!point} value={point ? Number(point.time.toFixed(3)) : ''} onCommit={time => edit(movePoint(saved, selected, { time }, lane))} />
        <NumberField key={`v${selected}`} label={VALUE_LABEL[lane]} step="1" min={min * 100} max={max * 100} disabled={!point} value={point ? Number((point.value * 100).toFixed(1)) : ''} onCommit={value => edit(movePoint(saved, selected, { value: value / 100 }, lane))} />
        <label>To the next point
          <select disabled={!point} value={point?.curve ?? 'linear'} onChange={event => edit(movePoint(saved, selected, { curve: event.target.value }, lane))}><option value="linear">Linear</option><option value="hold">Hold, then jump</option></select>
        </label>
        <span className="automation-buttons">
          <button type="button" onClick={() => addAt(live.position)}>Add at playhead</button>
          <button type="button" onClick={remove} disabled={!point}>Delete point</button>
        </span>
      </fieldset>
      <fieldset className="automation-row" disabled={!applies}>
        <legend>Time range ({selectionText})</legend>
        <NumberField label="From (s)" step="0.1" min={0} max={end} value={range ? Number(range.from.toFixed(3)) : 0} onCommit={from => setRange({ from, to: Math.max(range?.to ?? end, from + 0.05) })} />
        <NumberField label="To (s)" step="0.1" min={0} max={end} value={Number((range?.to ?? end).toFixed(3))} onCommit={to => setRange({ from: Math.min(range?.from ?? 0, Math.max(0, to - 0.05)), to })} />
        <span className="automation-buttons">
          <button type="button" onClick={() => setRange(null)} disabled={!range}>Select all</button>
          <button type="button" onClick={copy} disabled={!range && !point}>Copy</button>
          <button type="button" onClick={paste} disabled={clip?.lane !== lane}>Paste at playhead</button>
          <button type="button" disabled={!points.length} onClick={() => { setSelected(null); edit(range ? replaceRange(saved, range.from, range.to, [], fallback) : []); }}>{range ? 'Clear range' : 'Clear lane'}</button>
        </span>
      </fieldset>
      {lane === 'send' && (
        <fieldset className="automation-row">
          <legend>Delay ({delay.enabled ? 'on' : 'off'})</legend>
          <span className="automation-buttons">
            <button type="button" aria-pressed={delay.enabled} onClick={() => setDelay({ enabled: !delay.enabled })}>Delay {delay.enabled ? 'on' : 'off'}</button>
            <button type="button" disabled={!range || range.to - range.from < 2 * PHRASE_EDGE} onClick={sendOnlyRange}>Send only the time range</button>
          </span>
          <label>Echoes
            <select value={delay.mode} onChange={event => setDelay({ mode: event.target.value })}><option value="pingpong">Ping-pong (side to side)</option><option value="stereo">Stereo (each side its own)</option></select>
          </label>
          <label>First echo
            <select value={delay.first} disabled={delay.mode !== 'pingpong'} onChange={event => setDelay({ first: event.target.value })}><option value="left">Left</option><option value="right">Right</option></select>
          </label>
          <NumberField label="Left (ms)" step="5" min={DELAY_LIMITS.leftMs[0]} max={DELAY_LIMITS.leftMs[1]} value={delay.leftMs} onCommit={leftMs => setDelay({ leftMs })} />
          <NumberField label="Right (ms)" step="5" min={DELAY_LIMITS.rightMs[0]} max={DELAY_LIMITS.rightMs[1]} value={delay.rightMs} onCommit={rightMs => setDelay({ rightMs })} />
          <NumberField label="Feedback (%)" step="5" min={0} max={DELAY_LIMITS.feedback[1] * 100} value={percent(delay.feedback)} onCommit={feedback => setDelay({ feedback: feedback / 100 })} />
          <NumberField label="Echo level (dB)" step="1" min={DELAY_LIMITS.wetDb[0]} max={DELAY_LIMITS.wetDb[1]} value={delay.wetDb} onCommit={wetDb => setDelay({ wetDb })} />
          <NumberField label="Send without points (%)" step="5" min={0} max={100} value={percent(delay.send)} onCommit={send => setDelay({ send: send / 100 })} />
          <NumberField label="Low cut (Hz)" step="10" min={DELAY_LIMITS.lowCutHz[0]} max={DELAY_LIMITS.lowCutHz[1]} value={delay.lowCutHz} onCommit={lowCutHz => setDelay({ lowCutHz })} />
          <NumberField label="High cut (Hz)" step="100" min={DELAY_LIMITS.highCutHz[0]} max={DELAY_LIMITS.highCutHz[1]} value={delay.highCutHz} onCommit={highCutHz => setDelay({ highCutHz })} />
          <p className="fine-print">The stem itself stays where it is; only echoes are added. They fade for up to {delayTailSeconds({ ...delay, enabled: true }).toFixed(1)} s, and an export runs on until they are gone. Seek, pause and stop end them. If a file holds several voices, they all echo together: the delay cannot pick one out.</p>
        </fieldset>
      )}
      {autoPan && (
        <fieldset className="automation-row">
          <legend>Auto Pan ({autoPan.enabled ? `on, ${seconds(autoPan.from)} – ${seconds(autoPanEnd(autoPan))}` : 'off'})</legend>
          <span className="automation-buttons"><button type="button" aria-pressed={autoPan.enabled} onClick={() => setAutoPan({ enabled: !autoPan.enabled })}>Auto Pan {autoPan.enabled ? 'on' : 'off'}</button></span>
          <NumberField label="Start (s)" step="0.1" min={0} max={AUTO_PAN_LIMITS.from[1]} value={Number(autoPan.from.toFixed(3))} onCommit={from => setAutoPan({ from })} />
          <NumberField label="One cycle (s)" step="0.1" min={AUTO_PAN_LIMITS.period[0]} max={AUTO_PAN_LIMITS.period[1]} value={Number(autoPan.period.toFixed(4))} onCommit={period => setAutoPan({ period })} />
          <NumberField label="Repeats" step="0.5" min={AUTO_PAN_LIMITS.cycles[0]} max={AUTO_PAN_LIMITS.cycles[1]} value={autoPan.cycles} onCommit={cycles => setAutoPan({ cycles: Math.round(cycles * 2) / 2 })} />
          <NumberField label="Depth (%)" step="5" min={0} max={100} value={percent(autoPan.depth)} onCommit={depth => setAutoPan({ depth: depth / 100 })} />
          <NumberField label="Middle (%, left is negative)" step="5" min={-100} max={100} value={percent(autoPan.center)} onCommit={center => setAutoPan({ center: center / 100 })} />
          <label>First to the
            <select value={autoPan.direction} onChange={event => setAutoPan({ direction: event.target.value })}><option value="right">Right</option><option value="left">Left</option></select>
          </label>
          <NumberField label="Phase (°)" step="15" min={0} max={360} value={autoPan.phase} onCommit={phase => setAutoPan({ phase })} />
          <span className="automation-buttons">
            <button type="button" disabled={!range} onClick={() => setAutoPan({ from: range.from, period: Math.min(AUTO_PAN_LIMITS.period[1], Math.max(AUTO_PAN_LIMITS.period[0], (range.to - range.from) / autoPan.cycles)) })}>Fit to time range</button>
            <button type="button" disabled={!autoPan.enabled || (!enabled && saved.length > 0)} onClick={() => { setSelected(null); edit(autoPanToPoints(saved, autoPan, fallback), stem, 'pan', { autoPan: { ...autoPan, enabled: false } }); }}>Convert to points</button>
          </span>
          <p className="fine-print">{(1 / autoPan.period).toFixed(2)} cycles per second. Inside its time Auto Pan replaces the points and the slider; it is not added to them. Outside it nothing changes. This moves the sound; it is not an echo.{autoPan.enabled && !enabled && saved.length > 0 ? ' To convert it, first switch the lane from Manual to Read, so the kept points are part of the result.' : ''}</p>
        </fieldset>
      )}
    </section>
  );
}
