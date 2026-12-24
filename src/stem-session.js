// Stem session (LAS-34): several stems played together through one output stage (the master chain
// and Processed/Original switch of LAS-28), each through its own channel strip:
//   source → [own chain, LAS-35] → trim (gain) → pan (equal-power StereoPannerNode) → mute/solo gate → meter ─→ bus → output stage
// A stem's own chain (optional; a chain node from createChainNode, sized to the stem's channels) has
// the same constant latency as every other chain, bypassed or not, so the strips stay aligned.
// Timing: every source of a play is started at one scheduled time on the context's clock with the
// same offset into the session, so stems cannot drift apart; pause, seek and resume stop every
// source and start new ones the same way. Alignment policy: each stem starts at session time
// `offset` (0 by default, set in samples of the playback rate); the session lasts as long as the
// longest stem; stems at another sample rate are resampled by the browser for playback.
import { defaultAutomation, heardValue, laneActive, laneBreakpoints, laneAutomated, laneSetting, LANES, panBreakpoints, splitAt, validateAutomation, valueAt } from './dsp/stem-automation.js';
import { DEFAULT_DELAY, validateStemDelay, wetGain } from './dsp/stem-delay.js';
import { DEFAULT_DEPTH, depthGain, validateStemDepth } from './dsp/stem-depth.js';
import { depthMatchDb } from './depth-match.js';
import { createElevationPanner, ELEVATION_LIMITS, elevationMatchDb } from './elevation.js';
import { DEFAULT_WIDTH, deltaGains, LR2_Q, validateStemWidth } from './dsp/stem-width.js';

export const START_LEAD_SECONDS = 0.05; // time for every source to be scheduled before the shared start
export const GATE_RAMP_SECONDS = 0.01;
// One limit for every path (import, relink, recall): 24 mono or stereo stems (LAS-254; was 16).
export const MAX_STEMS = 24;

export class StemError extends Error {}

const dbToGain = db => 10 ** (db / 20);
const LR2_Q_DB = 20 * Math.log10(LR2_Q); // BiquadFilterNode lowpass/highpass Q is in dB

// trim → splitter → S = (L−R)/2 → D = direct·S + filtered·HP2(S) → L += D, R −= D → pan.
// Returns every node (for disconnecting) with the controllable ones named: high (= `direct`),
// low (= `filtered`) and filters (the one highpass).
function buildWidthBranch(context, trim, pan) {
  const splitter = new ChannelSplitterNode(context, { numberOfOutputs: 2 });
  const halfLeft = new GainNode(context, { gain: 0.5 });
  const halfRight = new GainNode(context, { gain: -0.5 });
  const side = new GainNode(context, { gain: 1 });
  const high = new GainNode(context, { gain: 0 });
  const filters = [new BiquadFilterNode(context, { type: 'highpass', frequency: DEFAULT_WIDTH.crossoverHz, Q: LR2_Q_DB })];
  const low = new GainNode(context, { gain: 0 });
  const delta = new GainNode(context, { gain: 1 });
  const negate = new GainNode(context, { gain: -1 });
  const merger = new ChannelMergerNode(context, { numberOfInputs: 2 });
  trim.connect(splitter);
  splitter.connect(halfLeft, 0);
  splitter.connect(halfRight, 1);
  halfLeft.connect(side);
  halfRight.connect(side);
  side.connect(high).connect(delta);
  side.connect(filters[0]).connect(low).connect(delta);
  delta.connect(merger, 0, 0);
  delta.connect(negate).connect(merger, 0, 1);
  merger.connect(pan);
  const nodes = [splitter, halfLeft, halfRight, side, high, ...filters, low, delta, negate, merger];
  return Object.assign(nodes, { high, low, filters });
}

// The two parallel paths of a strip, both trim → send gain → processor → level gain → gate: the delay
// (LAS-259) and the early reflections of its depth (LAS-260). `lane` automates the send gain, whose
// constant value is the setting `amount`; `level` is the setting of the gain behind the processor.
const SENDS = {
  delay: { lane: 'send', amount: 'send', level: 'wetDb', gain: wetGain, validate: validateStemDelay, failed: 'The delay could not start for this stem, so it stays off.' },
  depth: { lane: 'depth', amount: 'amount', level: 'levelDb', gain: depthGain, validate: validateStemDepth, failed: 'Depth could not start for this stem, so it stays off.' },
};
const KIND_OF = { send: 'delay', depth: 'depth' }; // by lane

export function createStemSession(context, output, { onEnded = () => {}, createDelay = null, createDepth = null, matchElevation = elevationMatchDb } = {}) {
  const create = { delay: createDelay, depth: createDepth };
  const bus = new GainNode(context, { gain: 1, channelCount: 2, channelCountMode: 'explicit' });
  for (const input of output.inputs) bus.connect(input);
  const stems = [];
  let playing = null; // { sources, startedAt, from, remaining }
  let position = 0;
  let nextId = 1;

  const duration = () => stems.reduce((longest, stem) => Math.max(longest, stem.offset + stem.buffer.duration), 0);
  const anySolo = () => stems.some(stem => stem.solo);
  const audible = stem => !stem.mute && (!anySolo() || stem.solo);

  function updateGates() {
    const now = context.currentTime;
    for (const stem of stems) {
      const value = audible(stem) ? stem.matched?.gain ?? 1 : 0;
      stem.gate.gain.cancelScheduledValues(now);
      stem.gate.gain.setValueAtTime(stem.gate.gain.value, now);
      stem.gate.gain.linearRampToValueAtTime(value, now + GATE_RAMP_SECONDS);
    }
  }

  // Pan and Width automation (LAS-256): [AudioParam, breakpoints] of each automated parameter. The
  // width branch has two gains, one below and one above width 1. Width off bypasses its automation.
  // A lane held by hand (touch, LAS-257) is left out: the hand decides until it lets go.
  function automatedParams(stem) {
    const out = [];
    const pan = 'pan' in stem.touched ? null : panBreakpoints(stem.automation, stem.pan);
    if (pan) out.push([stem.panner.pan, pan]);
    const width = stem.width.enabled && stem.widthNodes.length && !('width' in stem.touched) ? laneBreakpoints(stem.automation.width) : null;
    if (width) {
      const split = splitAt(width, 1);
      out.push([stem.widthNodes.high.gain, split.map(p => ({ time: p.time, value: Math.min(0, p.value - 1) }))]);
      out.push([stem.widthNodes.low.gain, split.map(p => ({ time: p.time, value: Math.max(0, p.value - 1) }))]);
    }
    for (const [kind, { lane }] of Object.entries(SENDS)) {
      const breakpoints = stem.sends[kind] && !(lane in stem.touched) ? laneBreakpoints(stem.automation[lane]) : null;
      if (breakpoints) out.push([stem.sends[kind].send.gain, breakpoints]);
    }
    return out;
  }

  // The parameters one lane sets, at one steady value: [[AudioParam, value]].
  function steady(stem, lane, value) {
    if (lane === 'pan') return [[stem.panner.pan, value]];
    if (KIND_OF[lane]) return stem.sends[KIND_OF[lane]] ? [[stem.sends[KIND_OF[lane]].send.gain, value]] : [];
    if (!stem.widthNodes.length || !stem.width.enabled) return [];
    return [[stem.widthNodes.high.gain, Math.min(0, value - 1)], [stem.widthNodes.low.gain, Math.max(0, value - 1)]];
  }

  // The level behind a send. While depth is compared with the dry stem its reflections are silent, and
  // the echoes of its delay stay as loud as they were: the gate that lifts the stem comes after them.
  function levelOf(stem, kind) {
    if (kind === 'depth' && stem.matched) return 0;
    return SENDS[kind].gain(stem[kind]) / (stem.matched?.gain ?? 1);
  }
  // Moves the level behind a send to its setting. While echoes are being cleared, their return to the old
  // level is already scheduled, so the clearing starts again with the new one.
  function updateLevel(stem, kind) {
    const nodes = stem.sends[kind];
    if (!nodes) return;
    if (context.currentTime < (nodes.clearedAt ?? 0)) clearEchoes(stem, [kind]);
    else nodes.wet.gain.setTargetAtTime(levelOf(stem, kind), context.currentTime, GATE_RAMP_SECONDS / 3);
  }

  // Echoes of what was playing are not carried into another place (LAS-259): a short fade, then the
  // processors forget them. Done before a new run is heard (the start lead is longer).
  function clearEchoes(stem, kinds = Object.keys(SENDS)) {
    const now = context.currentTime;
    for (const kind of kinds) {
      if (!stem.sends[kind]) continue;
      const { wet, processor } = stem.sends[kind];
      const present = wet.gain.value;
      wet.gain.cancelScheduledValues(now);
      wet.gain.setValueAtTime(present, now);
      wet.gain.linearRampToValueAtTime(0, now + GATE_RAMP_SECONDS);
      processor.clear(now + GATE_RAMP_SECONDS);
      wet.gain.setValueAtTime(0, now + 2 * GATE_RAMP_SECONDS);
      stem.sends[kind].clearedAt = now + 3 * GATE_RAMP_SECONDS;
      wet.gain.linearRampToValueAtTime(levelOf(stem, kind), stem.sends[kind].clearedAt);
    }
  }

  function connectSend(stem, kind) {
    const nodes = stem.sends[kind];
    if (nodes.connected === stem[kind].enabled) return;
    nodes.connected = stem[kind].enabled;
    if (nodes.connected) {
      stem.trim.connect(nodes.send).connect(nodes.processor.node).connect(nodes.wet).connect(stem.gate);
      clearEchoes(stem, [kind]);
    } else {
      stem.trim.disconnect(nodes.send);
      nodes.wet.disconnect();
    }
  }
  // Headphone height prototype (LAS-261): one stem's direct sound through the browser's HRTF panner in
  // place of its pan, or, for comparison, through its normal stereo path. Nothing here is saved or
  // rendered. The two paths cross over in a few milliseconds.
  let elevation = null; // { stem, degrees, heard: 'height' | 'stereo', matchDb, direct, panner, level }
  let elevationRequest = 0;
  function hearElevation() {
    const { direct, level, heard, matchDb } = elevation;
    const now = context.currentTime, tau = GATE_RAMP_SECONDS / 3;
    direct.gain.setTargetAtTime(heard === 'stereo' ? 1 : 0, now, tau);
    level.gain.setTargetAtTime(heard === 'stereo' ? 0 : 10 ** (matchDb / 20), now, tau);
  }
  function endElevation() {
    elevationRequest += 1;
    if (!elevation) return;
    const { stem, direct, panner, level } = elevation;
    elevation = null;
    stem.trim.disconnect(panner);
    for (const node of [panner, level, direct]) node.disconnect();
    stem.panner.disconnect(direct);
    stem.panner.connect(stem.gate);
  }

  const nodesOf = stem => [
    stem.trim, stem.panner, stem.gate, stem.meter, stem.chain?.node, ...stem.widthNodes,
    ...Object.values(stem.sends).filter(Boolean).flatMap(({ send, processor, wet }) => [send, processor.node, wet]),
  ].filter(Boolean);

  // Takes a stem out of the graph for good and ends its processors.
  function release(stem) {
    for (const node of nodesOf(stem)) node.disconnect();
    stem.chain?.dispose();
    for (const nodes of Object.values(stem.sends)) nodes?.processor.dispose();
  }

  // A patch of a send's settings. Refuses values outside the bounds and leaves the stem as it was. The
  // nodes are made when it is first switched on, so the promise resolves once it is heard.
  async function setSend(id, kind, patch) {
    const { lane, amount, level, validate, failed } = SENDS[kind];
    const stem = stems.find(s => s.id === id);
    const before = stem[kind];
    stem[kind] = validate({ ...before, ...patch });
    if (stem[kind].enabled && !stem.sends[kind]) {
      try {
        const settings = stem[kind];
        stem.starting[kind] ??= create[kind](context, settings).then(processor => ({ processor, sent: settings }));
        const { processor, sent } = await stem.starting[kind];
        if (!stems.includes(stem)) { processor.dispose(); return; }
        stem.sends[kind] ??= { processor, sent, connected: false, send: new GainNode(context, { gain: stem[kind][amount] }), wet: new GainNode(context, { gain: levelOf(stem, kind) }) };
      } catch {
        stem.starting[kind] = null;
        stem[kind] = { ...stem[kind], enabled: false };
        throw new StemError(failed);
      }
    }
    const nodes = stem.sends[kind];
    if (!nodes) return;
    // On/off, amount and level are gains here; the processor only hears about the rest.
    const shape = settings => JSON.stringify({ ...settings, enabled: null, [amount]: null, [level]: null });
    if (shape(stem[kind]) !== shape(nodes.sent)) nodes.processor.setSettings(stem[kind]);
    nodes.sent = stem[kind];
    if (stem[kind][level] !== before[level]) updateLevel(stem, kind);
    if (!laneAutomated(stem.automation, lane) && !(lane in stem.touched)) nodes.send.gain.setTargetAtTime(stem[kind][amount], context.currentTime, GATE_RAMP_SECONDS / 3);
    const starts = stem[kind].enabled && !nodes.connected;
    connectSend(stem, kind);
    if (starts && playing) scheduleAutomation(stem);
  }

  // Ends or starts the matched comparison of a stem's depth with the dry stem (LAS-260).
  function setMatched(stem, matched) {
    if (stem.matched === matched) return;
    stem.matched = matched;
    updateGates();
    for (const kind of Object.keys(SENDS)) updateLevel(stem, kind);
  }

  // Schedules a stem's lanes on the audio clock for the current run. The strip hears a sample one
  // chain latency after its source played it, so the lanes are late by the same amount. The present
  // value moves to the lane over a short ramp: at a start this ends before the first sample (the
  // start lead is longer), after an edit during playback it avoids a click.
  function scheduleAutomation(stem) {
    const now = context.currentTime;
    const latency = (stem.chain?.latency ?? 0) / context.sampleRate;
    const origin = playing.startedAt + latency - playing.from; // context time of session time 0
    const first = Math.max(playing.from, now + GATE_RAMP_SECONDS - origin);
    for (const [param, breakpoints] of automatedParams(stem)) {
      const present = param.value;
      param.cancelScheduledValues(now); // whatever an earlier run or lane left behind
      param.setValueAtTime(present, now);
      param.linearRampToValueAtTime(valueAt(breakpoints, first), now + GATE_RAMP_SECONDS);
      param.setValueAtTime(valueAt(breakpoints, first), first + origin);
      for (const point of breakpoints) if (point.time > first) param.linearRampToValueAtTime(point.value, point.time + origin);
    }
  }

  // Pause and stop: the lanes stay where they are. The chains' tails (latency, reverb) are still
  // heard, so moving to the new position here would swing them; the next start does it silently.
  function freezeAutomation(stem) {
    for (const [param] of automatedParams(stem)) glideTo(param, param.value);
  }

  // Drops what is scheduled and moves to one steady value.
  function glideTo(param, value) {
    const now = context.currentTime;
    const present = param.value;
    param.cancelScheduledValues(now);
    param.setValueAtTime(present, now);
    param.setTargetAtTime(value, now, GATE_RAMP_SECONDS / 3);
  }

  const widthGains = stem => (stem.width.enabled ? deltaGains(stem.width) : [0, 0]);

  function currentPosition() {
    if (!playing) return position;
    return Math.min(duration(), Math.max(playing.from, playing.from + context.currentTime - playing.startedAt));
  }

  // Also after a natural end, when only echoes are left: Stop and a move of the position end them.
  function stopSources() {
    for (const source of playing?.sources ?? []) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    playing = null;
    for (const stem of stems) clearEchoes(stem);
  }

  function startSources(from) {
    const startedAt = context.currentTime + START_LEAD_SECONDS;
    const sources = [];
    for (const stem of stems) {
      const local = from - stem.offset;
      if (local >= stem.buffer.duration) continue;
      const source = new AudioBufferSourceNode(context, { buffer: stem.buffer });
      source.connect(stem.chain ? stem.chain.node : stem.trim);
      // A stem that starts later in the session waits for its offset; one already running joins in.
      if (local < 0) source.start(startedAt - local, 0);
      else source.start(startedAt, local);
      sources.push(source);
    }
    const run = { sources, startedAt, from, remaining: sources.length };
    for (const source of sources) {
      source.onended = () => {
        run.remaining -= 1;
        if (run.remaining === 0 && playing === run) {
          playing = null;
          position = 0;
          onEnded(); // the lanes run on over the tails; the next start schedules them again
        }
      };
    }
    playing = sources.length ? run : null;
    if (playing) {
      for (const stem of stems) {
        clearEchoes(stem); // echoes still ringing after a natural end
        scheduleAutomation(stem);
      }
    } else stems.forEach(freezeAutomation); // nothing left to play from here: the old run's lanes stop too
    return sources.length > 0;
  }

  return {
    // Adds a decoded stem (an AudioBuffer at the playback rate). info: { name, sampleRate, channels,
    // file, sha256, params } as read from the file, so the policy can be explained and the stem
    // rendered and recalled; chain: its own chain node (LAS-35), or none.
    add(buffer, info, chain = null) {
      if (stems.length >= MAX_STEMS) throw new StemError(`A session holds up to ${MAX_STEMS} stems.`);
      const trim = new GainNode(context, { gain: 1, channelCount: 2, channelCountMode: 'clamped-max' });
      const pan = new StereoPannerNode(context, { pan: 0 });
      const gate = new GainNode(context, { gain: 1 });
      const meter = new AnalyserNode(context, { fftSize: 2048, smoothingTimeConstant: 0 });
      trim.connect(pan).connect(gate).connect(meter).connect(bus);
      if (chain) chain.node.connect(trim);
      // Per-stem width (LAS-128), off by default: a side branch that adds D to L and −D to R
      // (see src/dsp/stem-width.js). Off, both branch gains are 0, so D = 0 and the strip is
      // unchanged. Mono stems have no side signal and get no branch.
      const widthNodes = buffer.numberOfChannels === 1 ? [] : buildWidthBranch(context, trim, pan);
      const stem = {
        widthNodes, width: { ...DEFAULT_WIDTH }, automation: defaultAutomation(), delay: { ...DEFAULT_DELAY }, depth: { ...DEFAULT_DEPTH }, sends: { delay: null, depth: null }, starting: {}, matched: null, touched: {}, trackId: crypto.randomUUID(),
        id: nextId++, name: info.name, fileSampleRate: info.sampleRate, fileChannels: info.channels, buffer,
        file: info.file ?? null, sha256: info.sha256 ?? null, params: info.params ?? null, chainLabel: 'bypass', chain,
        offset: 0, gainDb: 0, pan: 0, mute: false, solo: false, trim, panner: pan, gate, meter,
      };
      stems.push(stem);
      updateGates();
      return stem.id;
    },
    capacity: () => ({ count: stems.length, max: MAX_STEMS, free: MAX_STEMS - stems.length }),
    remove(id) {
      const index = stems.findIndex(stem => stem.id === id);
      if (index < 0) return;
      const wasPlaying = Boolean(playing);
      const at = currentPosition();
      stopSources();
      if (elevation?.stem === stems[index]) endElevation();
      const [stem] = stems.splice(index, 1);
      release(stem);
      position = Math.min(at, duration());
      updateGates();
      if (wasPlaying && stems.length) startSources(position);
    },
    stems: () => stems.map(({ id, name, fileSampleRate, fileChannels, buffer, offset, gainDb, pan, mute, solo, file, sha256, params, chainLabel, width, automation, trackId, delay, depth, matched }) => ({
      id, trackId, automation, delay, depth, comparedDb: matched?.db ?? null, name, fileSampleRate, fileChannels, duration: buffer.duration, channels: buffer.numberOfChannels, offset, gainDb, pan, mute, solo, audible: audible({ mute, solo }),
      width: { ...width }, widthApplies: buffer.numberOfChannels !== 1,
      file, sha256, params, chainLabel,
    })),
    // Gives a stem its own chain settings (LAS-35), applied live by its chain node. Resolves with the
    // node's sample-rate warnings, or rejects with the reason the settings were refused.
    async setChain(id, params, label) {
      const stem = stems.find(s => s.id === id);
      if (!stem?.chain) throw new StemError('This stem has no chain.');
      const warnings = await stem.chain.setParams(params);
      stem.params = params;
      stem.chainLabel = label;
      return warnings;
    },
    duration,
    position: currentPosition,
    playing: () => Boolean(playing),
    // Starts every stem from the shared position. The caller resumes a live context first (the
    // engine does); an offline context renders on its own.
    play() {
      if (playing || !stems.length) return false;
      if (position >= duration()) position = 0;
      return startSources(position);
    },
    pause() {
      position = currentPosition();
      stopSources();
      stems.forEach(freezeAutomation);
    },
    stop() {
      stopSources();
      position = 0;
      stems.forEach(freezeAutomation);
    },
    // Moves the shared position; while playing, every stem restarts together from there.
    seek(seconds) {
      const target = Math.max(0, Math.min(duration(), seconds));
      const wasPlaying = Boolean(playing);
      stopSources();
      position = target;
      if (wasPlaying) startSources(target);
    },
    setOffset(id, seconds) {
      const stem = stems.find(s => s.id === id);
      if (!stem || !(seconds >= 0 && seconds <= 600)) throw new StemError('An offset must be between 0 and 600 seconds.');
      const wasPlaying = Boolean(playing);
      const at = currentPosition();
      stopSources();
      // Offsets are whole samples of the playback rate, so alignment is exact.
      stem.offset = Math.round(seconds * context.sampleRate) / context.sampleRate;
      position = Math.min(at, duration());
      if (wasPlaying) startSources(position);
    },
    setGain(id, db) {
      const stem = stems.find(s => s.id === id);
      stem.gainDb = db;
      stem.trim.gain.setTargetAtTime(dbToGain(db), context.currentTime, GATE_RAMP_SECONDS / 3);
    },
    setPan(id, value) {
      const stem = stems.find(s => s.id === id);
      const next = Math.max(-1, Math.min(1, value));
      if (next !== stem.pan) setMatched(stem, null); // measured at the old pan
      stem.pan = next;
      if ('pan' in stem.touched || laneActive(stem.automation.pan)) return; // kept for when the lane is switched off
      if (laneAutomated(stem.automation, 'pan')) { // Auto Pan alone: the slider still decides outside its range
        if (playing) scheduleAutomation(stem);
        return;
      }
      stem.panner.pan.setTargetAtTime(stem.pan, context.currentTime, GATE_RAMP_SECONDS / 3);
    },
    // Per-stem width (LAS-128): { enabled, width 0–2, crossoverHz }. Refuses values outside the bounds
    // (StemWidthError) and leaves the stem as it was. Only this stem's branch changes; the settings
    // are kept when it is switched off (bypass), and mono stems keep them without effect.
    setWidth(id, settings) {
      const stem = stems.find(s => s.id === id);
      const next = validateStemWidth({ ...stem.width, ...settings });
      const byLane = laneActive(stem.automation.width) || 'width' in stem.touched;
      const switched = next.enabled !== stem.width.enabled;
      stem.width = next;
      if (!stem.widthNodes.length) return;
      const [direct, filtered] = widthGains(stem);
      const { high, low, filters } = stem.widthNodes;
      const at = context.currentTime, tau = GATE_RAMP_SECONDS / 3;
      for (const filter of filters) filter.frequency.setValueAtTime(next.crossoverHz, at);
      if (!byLane) {
        high.gain.setTargetAtTime(direct, at, tau);
        low.gain.setTargetAtTime(filtered, at, tau);
      } else if (switched && next.enabled) {
        if (playing) scheduleAutomation(stem);
      } else if (switched) {
        glideTo(high.gain, 0);
        glideTo(low.gain, 0);
      }
    },
    // Pan and Width automation (LAS-256): a patch of whole parts, { pan }, { width },
    // { send }, { depth } and/or { autoPan }. Refuses
    // invalid times and values (StemAutomationError) and leaves the stem as it was.
    setAutomation(id, patch) {
      const stem = stems.find(s => s.id === id);
      const before = stem.automation;
      stem.automation = validateAutomation({ ...before, ...patch });
      if (patch.pan || patch.depth || patch.autoPan !== undefined) setMatched(stem, null); // measured with the old lanes
      for (const lane of Object.keys(LANES)) {
        if (laneAutomated(before, lane) && !laneAutomated(stem.automation, lane)) for (const [param, value] of steady(stem, lane, laneSetting(stem, lane))) glideTo(param, value);
      }
      if (playing) scheduleAutomation(stem);
    },
    // Holds one lane at a value by hand while its move is recorded (LAS-257): heard at once in place
    // of the lane, but not a setting, so nothing is saved or exported until the take is stored with
    // setAutomation(). release() gives the lane back.
    touch(id, lane, value) {
      const stem = stems.find(s => s.id === id);
      stem.touched[lane] = value;
      for (const [param, target] of steady(stem, lane, value)) glideTo(param, target);
    },
    release(id, lane) {
      const stem = stems.find(s => s.id === id);
      if (!stem || !(lane in stem.touched)) return;
      delete stem.touched[lane];
      if (laneAutomated(stem.automation, lane)) {
        if (playing) scheduleAutomation(stem);
      } else for (const [param, value] of steady(stem, lane, laneSetting(stem, lane))) glideTo(param, value);
    },
    setDelay: (id, patch) => setSend(id, 'delay', patch),
    async setDepth(id, patch) {
      const stem = stems.find(s => s.id === id);
      const settings = validateStemDepth({ ...stem.depth, ...patch });
      setMatched(stem, null); // the measured match belongs to the old settings
      await setSend(id, 'depth', settings);
    },
    // Matched A/B of the depth (LAS-260): `on` plays the stem without its reflections, lifted to the
    // same average level. Listening only: it is not saved, and a render never reads it. Returns the lift
    // in dB.
    compareDepth(id, on) {
      const stem = stems.find(s => s.id === id);
      if (!on || !stem.depth.enabled) { setMatched(stem, null); return 0; }
      const db = depthMatchDb(stem, heardValue(stem, 'depth', currentPosition()));
      setMatched(stem, { gain: 10 ** (db / 20), db });
      return db;
    },
    // { degrees, heard } switches the height prototype on for this stem (and off for any other); null
    // switches it off. Resolves with the level change that matches it to the stereo path, in dB.
    async setElevation(id, settings) {
      const stem = stems.find(s => s.id === id);
      if (!settings || !stem) { endElevation(); return null; }
      const { degrees = elevation?.degrees ?? 30, heard = elevation?.heard ?? 'height' } = settings;
      const [min, max] = ELEVATION_LIMITS;
      if (!Number.isFinite(degrees) || degrees < min || degrees > max) throw new StemError(`The height must be between ${min} and ${max} degrees.`);
      if (elevation?.stem === stem && elevation.degrees === degrees && elevation.pan === stem.pan) {
        elevation.heard = heard;
        hearElevation();
        return elevation.matchDb;
      }
      endElevation();
      const request = elevationRequest;
      const pan = stem.pan;
      let matchDb;
      try {
        matchDb = await matchElevation({ buffer: stem.buffer, pan }, degrees);
      } catch {
        throw new StemError('This browser could not run its headphone panner; the stem stays in normal stereo.');
      }
      if (request !== elevationRequest || !stems.includes(stem)) return null; // changed or closed meanwhile
      const nodes = { panner: createElevationPanner(context, pan, degrees), direct: new GainNode(context, { gain: 1 }), level: new GainNode(context, { gain: 0 }) };
      elevation = { stem, pan, degrees, heard, matchDb, ...nodes };
      stem.panner.disconnect(stem.gate);
      stem.panner.connect(nodes.direct).connect(stem.gate);
      stem.trim.connect(nodes.panner).connect(nodes.level).connect(stem.gate);
      hearElevation();
      return matchDb;
    },
    elevation: () => (elevation ? { id: elevation.stem.id, pan: elevation.pan, degrees: elevation.degrees, heard: elevation.heard, matchDb: elevation.matchDb } : null),
    // The strip's saved identity (recall and relink). IDs stay unique: a strip that already has this
    // one takes the ID the stem gives up.
    setTrackId(id, trackId) {
      const stem = stems.find(s => s.id === id);
      const other = stems.find(s => s.trackId === trackId);
      if (other) other.trackId = stem.trackId;
      stem.trackId = trackId;
    },
    setMute(id, mute) { stems.find(s => s.id === id).mute = mute; updateGates(); },
    setSolo(id, solo) { stems.find(s => s.id === id).solo = solo; updateGates(); },
    // Peak and RMS (dBFS) of what each strip sends to the bus, from its own analyser.
    levels() {
      const data = new Float32Array(2048);
      return stems.map(stem => {
        stem.meter.getFloatTimeDomainData(data);
        let peak = 0, sum = 0;
        for (const v of data) { peak = Math.max(peak, Math.abs(v)); sum += v * v; }
        return { id: stem.id, peakDb: peak > 0 ? 20 * Math.log10(peak) : null, rmsDb: sum > 0 ? 10 * Math.log10(sum / data.length) : null };
      });
    },
    dispose() {
      stopSources();
      endElevation();
      stems.forEach(release);
      stems.length = 0;
      bus.disconnect();
    },
  };
}
