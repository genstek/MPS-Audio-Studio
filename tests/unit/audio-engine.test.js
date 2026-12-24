import { afterEach, expect, test, vi } from 'vitest';
import { createAudioEngine } from '../../src/audio-engine.js';
import { MAX_AUDIO_FILE_BYTES, audioFileSizeProblem } from '../../src/file-limits.js';

function setup() {
  const sources = [];
  const context = {
    currentTime: 0,
    state: 'running',
    destination: {},
    decodeAudioData: vi.fn().mockResolvedValue({ duration: 10, numberOfChannels: 1, sampleRate: 44100 }),
    resume: vi.fn().mockResolvedValue(),
    suspend: vi.fn().mockResolvedValue(),
    close: vi.fn().mockResolvedValue(),
    createBufferSource() {
      const source = { connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn() };
      sources.push(source);
      return source;
    },
  };
  vi.stubGlobal('AudioContext', vi.fn(function () { return context; }));
  // A stand-in for the output stage (mastering chain and A/B paths, LAS-28).
  const stages = [];
  const createOutput = vi.fn(async (_context, channelCount, params) => {
    const stage = {
      channelCount, params, latency: 83, inputs: ['chain', 'delay'], referenceInput: 'reference', analyser: 'analyser', listening: [],
      setParams: vi.fn(async next => { stage.params = next; return []; }),
      onMeters: vi.fn(listener => { stage.meters = listener; }),
      setListening: vi.fn((which, match) => stage.listening.push([which, match])),
      dispose: vi.fn(),
    };
    stages.push(stage);
    return stage;
  });
  const onEnded = vi.fn();
  // A stand-in for a stem's own chain node (LAS-35).
  const createStemChain = vi.fn(async (_context, params, channels) => ({ node: { connect: vi.fn(), disconnect: vi.fn() }, dispose: vi.fn(), setParams: vi.fn(async () => []), latency: 83, params, channels }));
  // A stand-in for the monitor bus with Master Level (LAS-68).
  const monitors = [];
  const createMonitor = vi.fn((_context, db) => {
    const monitor = { input: 'monitor input', spectrum: 'monitor spectrum', db, setLevel: vi.fn(next => { monitor.db = next; }), levels: vi.fn(() => ({ left: { peak: 0.5 }, right: { peak: 0.25 } })), dispose: vi.fn() };
    monitors.push(monitor);
    return monitor;
  });
  const engine = createAudioEngine(onEnded, { createOutput, createStemChain, createMonitor });
  const file = { name: 'tone.wav', size: 44, arrayBuffer: async () => new TextEncoder().encode('RIFF0000WAVE').buffer };
  return { engine, context, sources, onEnded, file, stages, createOutput, createStemChain, createMonitor, monitors };
}

afterEach(() => vi.unstubAllGlobals());

test('pause preserves the offset, stop resets it, and dispose closes the context', async () => {
  const { engine, context, sources, file } = setup();
  await expect(engine.load(file)).resolves.toEqual({ duration: 10, channels: 1, sampleRate: 44100 });
  await engine.play();
  context.currentTime = 3;
  engine.pause();
  expect(sources[0].stop).toHaveBeenCalledOnce();
  expect(sources[0].disconnect).toHaveBeenCalledOnce();
  expect(sources[0].onended).toBeNull();
  await engine.play();
  expect(sources[1].start).toHaveBeenCalledWith(0, 3);
  engine.stop();
  await engine.play();
  expect(sources[2].start).toHaveBeenCalledWith(0, 0);
  engine.dispose();
  expect(sources[2].disconnect).toHaveBeenCalledOnce();
  expect(context.close).toHaveBeenCalledOnce();
});

test('decode failure preserves the previously loaded track', async () => {
  const { engine, context, sources, file } = setup();
  await engine.load(file);
  await engine.play();
  context.decodeAudioData.mockRejectedValueOnce(new Error('Decode failed'));
  await expect(engine.load(file)).rejects.toThrow('Unable to decode');
  expect(sources[0].stop).not.toHaveBeenCalled();
  engine.stop();
  await engine.play();
  expect(sources[1].buffer.duration).toBe(10);
  engine.dispose();
});

test('natural end disconnects the source and permits playback from the start', async () => {
  const { engine, sources, file, onEnded } = setup();
  await engine.load(file);
  await engine.play();
  sources[0].onended();
  expect(onEnded).toHaveBeenCalledOnce();
  expect(sources[0].disconnect).toHaveBeenCalledOnce();
  await engine.play();
  expect(sources[1].start).toHaveBeenCalledWith(0, 0);
  engine.dispose();
});

test('unsupported names, oversized files and invalid headers are rejected', async () => {
  const { engine, file, context } = setup();
  await expect(engine.load({ ...file, name: 'song.mp3' })).rejects.toThrow('Choose a WAV');
  await expect(engine.load({ ...file, size: 251 * 1024 * 1024 })).rejects.toThrow('at most 250 MiB');
  await expect(engine.load({ ...file, arrayBuffer: async () => new ArrayBuffer(12) })).rejects.toThrow('not a valid WAV');
  expect(context.decodeAudioData).not.toHaveBeenCalled();
  engine.dispose();
});

// LAS-8: import lifecycle.
const decoded = (duration) => ({ duration, numberOfChannels: 1, sampleRate: 44100 });

test('a newer import wins over a slower earlier one', async () => {
  const { engine, context, sources, file } = setup();
  let finishFirst;
  context.decodeAudioData
    .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
    .mockResolvedValueOnce(decoded(5));
  const first = engine.load(file);
  // Start the second import only once the first one is decoding.
  await vi.waitFor(() => expect(finishFirst).toBeTypeOf('function'));
  const second = engine.load({ ...file, name: 'second.wav' });
  await expect(second).resolves.toMatchObject({ duration: 5 });
  finishFirst(decoded(10));
  await expect(first).rejects.toMatchObject({ name: 'SupersededError' });
  await engine.play();
  expect(sources).toHaveLength(1);
  expect(sources[0].buffer.duration).toBe(5);
  engine.dispose();
});

test('disposing during an import discards it without creating an audio context', async () => {
  const { engine, file } = setup();
  let release;
  const pending = engine.load({ ...file, arrayBuffer: () => new Promise(resolve => { release = resolve; }) });
  engine.dispose();
  release(new TextEncoder().encode('RIFF0000WAVE').buffer);
  await expect(pending).rejects.toMatchObject({ name: 'SupersededError' });
  expect(AudioContext).not.toHaveBeenCalled();
});

test('replacing a playing track stops and disconnects its source before the next play', async () => {
  const { engine, sources, file } = setup();
  await engine.load(file);
  await engine.play();
  await engine.load({ ...file, name: 'next.wav' });
  expect(sources[0].stop).toHaveBeenCalledOnce();
  expect(sources[0].disconnect).toHaveBeenCalledOnce();
  expect(sources[0].onended).toBeNull();
  await engine.play();
  expect(sources).toHaveLength(2);
  expect(sources[1].start).toHaveBeenCalledWith(0, 0);
  engine.dispose();
});

// LAS-71: 250 MiB = 262,144,000 bytes is the largest accepted file; one byte more is refused.
test('250 MiB (262,144,000 bytes) is the largest accepted file size, for tracks and stems', async () => {
  const { engine, file, context } = setup();
  expect(MAX_AUDIO_FILE_BYTES).toBe(262_144_000);
  await expect(engine.load({ ...file, size: MAX_AUDIO_FILE_BYTES - 1 })).resolves.toMatchObject({ duration: 10 });
  await expect(engine.load({ ...file, size: MAX_AUDIO_FILE_BYTES })).resolves.toMatchObject({ duration: 10 });
  const decodes = context.decodeAudioData.mock.calls.length;
  await expect(engine.load({ ...file, size: MAX_AUDIO_FILE_BYTES + 1 })).rejects.toThrow('WAV files can be at most 250 MiB (262,144,000 bytes)');
  expect(context.decodeAudioData.mock.calls.length, 'an oversized file is never read or decoded').toBe(decodes);
  stubNodes();
  await engine.openStems();
  await expect(engine.addStem({ ...file, size: MAX_AUDIO_FILE_BYTES + 1 })).rejects.toThrow('at most 250 MiB');
  engine.dispose();
});

test('LAS-71: the size message names the file size and the limit in MiB', () => {
  expect(audioFileSizeProblem(MAX_AUDIO_FILE_BYTES)).toBeNull();
  expect(audioFileSizeProblem(300 * 1048576)).toBe('This file is 300.0 MiB. WAV files can be at most 250 MiB (262,144,000 bytes); choose a smaller file.');
});

test('LAS-71: a read or memory failure during replacement keeps the previous track and explains what to do', async () => {
  const { engine, file, context, sources } = setup();
  await engine.load(file);
  await expect(engine.load({ ...file, name: 'big.wav', arrayBuffer: async () => { throw new DOMException('read failed', 'NotReadableError'); } }))
    .rejects.toThrow('not enough memory for it; close other tabs or choose a smaller file. Nothing was changed.');
  context.decodeAudioData.mockRejectedValueOnce(new RangeError('Array buffer allocation failed'));
  await expect(engine.load({ ...file, name: 'huge.wav' })).rejects.toThrow('There was not enough memory to decode this WAV');
  await engine.play();
  expect(sources).toHaveLength(1);
  expect(sources[0].buffer.duration).toBe(10);
  engine.dispose();
});

test('files without a RIFF/WAVE header are rejected before decoding; the extension is case-insensitive', async () => {
  const { engine, file, context } = setup();
  for (const header of ['RIFF0000AVI ', 'RIFX0000WAVE', 'RIF', '']) {
    const bytes = new TextEncoder().encode(header).buffer;
    await expect(engine.load({ ...file, arrayBuffer: async () => bytes }), header).rejects.toThrow('not a valid WAV');
  }
  expect(context.decodeAudioData).not.toHaveBeenCalled();
  await expect(engine.load({ ...file, name: 'TONE.WAV' })).resolves.toMatchObject({ duration: 10 });
  engine.dispose();
});

test('a failed first import leaves nothing to play', async () => {
  const { engine, context, sources, file } = setup();
  context.decodeAudioData.mockRejectedValueOnce(new Error('Decode failed'));
  await expect(engine.load(file)).rejects.toThrow('Unable to decode');
  await engine.play();
  expect(sources).toHaveLength(0);
  engine.dispose();
});

// LAS-9: elapsed position comes from the audio clock.
test('position follows the audio clock, freezes on pause and resets on stop and natural end', async () => {
  const { engine, context, sources, file } = setup();
  expect(engine.position()).toBe(0);
  await engine.load(file);
  context.currentTime = 2;
  await engine.play();
  context.currentTime = 3.5;
  expect(engine.position()).toBe(1.5);
  engine.pause();
  context.currentTime = 9;
  expect(engine.position()).toBe(1.5);
  await engine.play();
  expect(sources[1].start).toHaveBeenCalledWith(0, 1.5);
  context.currentTime = 10;
  expect(engine.position()).toBe(2.5);
  context.currentTime = 30;
  expect(engine.position()).toBe(10); // never past the decoded duration
  engine.stop();
  expect(engine.position()).toBe(0);
  await engine.play();
  context.currentTime = 31;
  sources[2].onended();
  expect(engine.position()).toBe(0);
  engine.dispose();
});

// LAS-11: one start at a time; pause, stop or a new track cancels a start that is still waiting.
function holdResume(context) {
  let release;
  context.resume.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  return () => release();
}

test('a second Play while the first is starting does not add a source', async () => {
  const { engine, context, sources, file } = setup();
  await engine.load(file);
  const release = holdResume(context);
  const first = engine.play();
  await expect(engine.play()).resolves.toBe(false);
  release();
  await expect(first).resolves.toBe(true);
  await expect(engine.play()).resolves.toBe(false); // already playing
  expect(sources).toHaveLength(1);
  engine.dispose();
});

test('stop, pause or a new track while the context resumes cancels the start', async () => {
  for (const cancel of ['stop', 'pause', 'load']) {
    const { engine, context, sources, file } = setup();
    await engine.load(file);
    const release = holdResume(context);
    const start = engine.play();
    if (cancel === 'load') await engine.load({ ...file, name: 'next.wav' });
    else engine[cancel]();
    release();
    await expect(start, cancel).resolves.toBe(false);
    expect(sources, cancel).toHaveLength(0);
    await expect(engine.play(), `${cancel}: Play works afterwards`).resolves.toBe(true);
    expect(sources[0].start, cancel).toHaveBeenCalledWith(0, 0);
    engine.dispose();
  }
});

test('a failed resume can be retried', async () => {
  const { engine, context, sources, file } = setup();
  await engine.load(file);
  context.resume.mockRejectedValueOnce(new Error('Not allowed'));
  await expect(engine.play()).rejects.toThrow('Not allowed');
  await expect(engine.play()).resolves.toBe(true);
  expect(sources).toHaveLength(1);
  engine.dispose();
});

// LAS-12: unload removes the track but keeps the engine usable.
test('unload stops playback, forgets the track and keeps the engine for the next import', async () => {
  const { engine, context, sources, file } = setup();
  await engine.load(file);
  await engine.play();
  context.currentTime = 4;
  engine.unload();
  expect(sources[0].stop).toHaveBeenCalledOnce();
  expect(sources[0].disconnect).toHaveBeenCalledOnce();
  expect(sources[0].onended).toBeNull();
  expect(engine.position()).toBe(0);
  await expect(engine.play()).resolves.toBe(false);
  expect(sources).toHaveLength(1);
  expect(context.suspend).toHaveBeenCalledOnce();
  expect(context.close).not.toHaveBeenCalled();
  await engine.load(file);
  await expect(engine.play()).resolves.toBe(true);
  expect(sources[1].start).toHaveBeenCalledWith(0, 0);
  engine.dispose();
});

test('unload cancels an import in progress and a start waiting for the context', async () => {
  const { engine, context, sources, file } = setup();
  let finishDecode;
  context.decodeAudioData.mockImplementationOnce(() => new Promise(resolve => { finishDecode = resolve; }));
  const pending = engine.load(file);
  await vi.waitFor(() => expect(finishDecode).toBeTypeOf('function'));
  engine.unload();
  finishDecode(decoded(10));
  await expect(pending).rejects.toMatchObject({ name: 'SupersededError' });
  await expect(engine.play()).resolves.toBe(false);

  await engine.load(file);
  const release = holdResume(context);
  const start = engine.play();
  engine.unload();
  release();
  await expect(start).resolves.toBe(false);
  expect(sources).toHaveLength(0);
  engine.dispose();
});

// LAS-8 defect found during LAS-20: the RIFF size bytes were decoded as UTF-8 text, so sizes whose
// bytes form a UTF-8 character shifted 'WAVE' and valid files were rejected.
test('a valid header is accepted whatever bytes its RIFF size field contains', async () => {
  const { engine, file, context } = setup();
  const sizeFields = [[0xcc, 0xba, 0x06, 0x00], [0xc3, 0xa9, 0x00, 0x00], [0xe2, 0x82, 0xac, 0x00], [0xf0, 0x9f, 0x98, 0x80], [0xff, 0xff, 0xff, 0xff]];
  for (const size of sizeFields) {
    const bytes = new Uint8Array([...new TextEncoder().encode('RIFF'), ...size, ...new TextEncoder().encode('WAVE')]).buffer;
    await expect(engine.load({ ...file, arrayBuffer: async () => bytes }), size.join(' ')).resolves.toMatchObject({ duration: 10 });
  }
  expect(context.decodeAudioData).toHaveBeenCalledTimes(sizeFields.length);
  engine.dispose();
});

// LAS-28: the output stage (mastering chain + original path).
test('playback feeds both output paths; one stage is reused until the channel count changes', async () => {
  const { engine, context, sources, file, stages, createOutput } = setup();
  await engine.load(file);
  await engine.play();
  expect(sources[0].connect.mock.calls).toEqual([['chain'], ['delay']]);
  engine.stop();
  await engine.load(file); // same channel count: same stage
  expect(createOutput).toHaveBeenCalledOnce();
  context.decodeAudioData.mockResolvedValueOnce({ duration: 5, numberOfChannels: 2, sampleRate: 44100 });
  await engine.load(file);
  expect(createOutput).toHaveBeenCalledTimes(2);
  expect(stages[0].dispose).toHaveBeenCalledOnce();
  expect(stages[1].channelCount).toBe(2);
  engine.dispose();
  expect(stages[1].dispose).toHaveBeenCalledOnce();
});

test('chain settings, listening choice and loudness match reach the stage, also one built later', async () => {
  const { engine, file, stages } = setup();
  const params = { schema: 'mps-chain', marker: 1 };
  await expect(engine.setChain(params)).resolves.toEqual([]); // no stage yet: kept for later
  engine.listen('original');
  engine.setLoudnessMatch({ processedDb: -4, originalDb: 0 });
  await engine.load(file);
  expect(stages[0].params).toBe(params);
  expect(stages[0].listening.at(-1)).toEqual(['original', { processedDb: -4, originalDb: 0 }]);
  const next = { schema: 'mps-chain', marker: 2 };
  await engine.setChain(next);
  expect(stages[0].setParams).toHaveBeenCalledWith(next);
  engine.listen('processed');
  engine.setLoudnessMatch(null);
  expect(stages[0].listening.at(-1)).toEqual(['processed', { processedDb: 0, originalDb: 0 }]);
  expect(engine.latency()).toBe(83);
  expect(engine.analyser()).toBe('analyser');
  engine.dispose();
});

test('LAS-120: the suggestion A/B trim adds to loudness matching, never boosts, and neither overwrites the other', async () => {
  const { engine, file, stages } = setup();
  await engine.load(file);
  engine.setLoudnessMatch({ processedDb: -4, originalDb: 0 });
  engine.setPreviewTrim(-1.5, 'chat');
  engine.setPreviewTrim(0, 'suggestions');
  expect(stages[0].listening.at(-1)).toEqual(['processed', { processedDb: -5.5, originalDb: 0 }]);
  // Match loudness re-measures while comparing: the trim is kept on top of the new match.
  engine.setLoudnessMatch({ processedDb: -2, originalDb: 0 });
  expect(stages[0].listening.at(-1)).toEqual(['processed', { processedDb: -3.5, originalDb: 0 }]);
  engine.setLoudnessMatch(null);
  expect(stages[0].listening.at(-1)).toEqual(['processed', { processedDb: -1.5, originalDb: 0 }]);
  // Ending the comparison leaves the newest match untouched.
  engine.setLoudnessMatch({ processedDb: -3, originalDb: 0 });
  engine.setPreviewTrim(0, 'chat');
  expect(stages[0].listening.at(-1)).toEqual(['processed', { processedDb: -3, originalDb: 0 }]);
  engine.setPreviewTrim(2); // a boost is refused
  engine.setPreviewTrim(Number.NaN);
  expect(stages[0].listening.at(-1)).toEqual(['processed', { processedDb: -3, originalDb: 0 }]);
  engine.dispose();
});

test('meters from the stage reach every listener until it unsubscribes', async () => {
  const { engine, file, stages } = setup();
  const first = vi.fn(), second = vi.fn();
  const stopFirst = engine.onMeters(first);
  engine.onMeters(second);
  await engine.load(file);
  stages[0].meters({ compressorGainReductionDb: 3, limiterGainReductionDb: 1 });
  stopFirst();
  stages[0].meters({ compressorGainReductionDb: 2, limiterGainReductionDb: 0 });
  expect(first).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledTimes(2);
  engine.dispose();
});

test('the stage that played last keeps the meters, so a tail after Pause is read', async () => {
  const { engine, file, stages } = setup();
  const heard = vi.fn();
  engine.onMeters(heard);
  await engine.load(file);
  vi.stubGlobal('GainNode', vi.fn(function () { return { connect: node => node, disconnect: () => {}, gain: { value: 1 } }; }));
  const session = await engine.openStems();
  let playing = true;
  vi.spyOn(session, 'playing').mockImplementation(() => playing);
  const speaks = () => {
    heard.mockClear();
    stages[0].meters('track');
    stages[1].meters('stems');
    return heard.mock.calls.flat();
  };
  expect(speaks()).toEqual(['stems']);
  playing = false; // paused: the reverb of the stems still sounds
  expect(speaks()).toEqual(['stems']);
  await engine.play();
  expect(speaks()).toEqual(['track']);
  engine.pause();
  expect(speaks()).toEqual(['track']);
  playing = true;
  expect(speaks()).toEqual(['stems']);
  engine.clearStems();
  expect(speaks()).toEqual(['track']);
  engine.dispose();
});

test('a stage built for a superseded import is disposed; a stage failure is reported clearly', async () => {
  const { engine, file, stages, createOutput } = setup();
  let release;
  createOutput.mockImplementationOnce(async (...args) => {
    await new Promise(resolve => { release = resolve; });
    return createOutput.getMockImplementation()(...args);
  });
  const first = engine.load(file);
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  const second = engine.load(file);
  release();
  await expect(first).rejects.toMatchObject({ name: 'SupersededError' });
  await second;
  expect(stages.filter(stage => stage.dispose.mock.calls.length)).toHaveLength(1);
  engine.dispose();

  const failing = setup();
  failing.createOutput.mockRejectedValueOnce(new Error('worklet'));
  await expect(failing.engine.load(failing.file)).rejects.toThrow('Audio processing could not start');
  failing.engine.dispose();
});

test('files with more than two channels get a stereo output stage (played as a downmix)', async () => {
  const { engine, context, file, createOutput } = setup();
  context.decodeAudioData.mockResolvedValueOnce({ duration: 2, numberOfChannels: 4, sampleRate: 48000 });
  await expect(engine.load(file)).resolves.toMatchObject({ channels: 4 });
  expect(createOutput.mock.calls[0][1]).toBe(2);
  engine.dispose();
});

// LAS-31: comparison monitor.
const GAINS = { processedDb: -3, originalDb: 0, referenceDb: -1.5 };
const SECTIONS = { mixSection: { start: 2, end: 8 }, referenceSection: { start: 1, end: 6 } };

test('the comparison monitor loops both sections, replaces playback and never touches the chain settings', async () => {
  const { engine, sources, stages, file } = setup();
  await engine.load(file);
  await engine.play();
  const stage = stages[0];
  const paramsBefore = stage.params;
  await expect(engine.startComparison({ referenceBytes: new ArrayBuffer(8), ...SECTIONS, gains: GAINS, audible: 'reference' })).resolves.toBe(true);
  expect(sources[0].stop).toHaveBeenCalledOnce(); // normal playback stopped
  const [mix, reference] = sources.slice(1);
  expect(mix).toMatchObject({ loop: true, loopStart: 2, loopEnd: 8 });
  expect(mix.connect.mock.calls.map(call => call[0])).toEqual(['chain', 'delay']);
  expect(mix.start).toHaveBeenCalledWith(0.05, 2);
  expect(reference).toMatchObject({ loop: true, loopStart: 1, loopEnd: 6 });
  expect(reference.connect.mock.calls.map(call => call[0])).toEqual(['reference']);
  expect(stage.listening.at(-1)).toEqual(['reference', GAINS]);
  engine.compareListen('processed');
  expect(stage.listening.at(-1)).toEqual(['processed', GAINS]);
  // Master listening and loudness matching are kept for later, not applied over the comparison.
  engine.listen('original');
  engine.setLoudnessMatch({ processedDb: -6, originalDb: 0 });
  expect(stage.listening.at(-1)).toEqual(['processed', GAINS]);
  expect(engine.comparing()).toBe(true);
  engine.stopComparison();
  expect(mix.stop).toHaveBeenCalledOnce();
  expect(reference.stop).toHaveBeenCalledOnce();
  expect(stage.listening.at(-1)).toEqual(['original', { processedDb: -6, originalDb: 0 }]);
  expect(engine.comparing()).toBe(false);
  expect(stage.setParams).not.toHaveBeenCalled();
  expect(stage.params).toBe(paramsBefore);
});

test('play, stop, a new import and removal each end the comparison monitor', async () => {
  for (const action of ['play', 'stop', 'load', 'unload']) {
    const { engine, sources, file } = setup();
    await engine.load(file);
    await engine.startComparison({ referenceBytes: new ArrayBuffer(8), ...SECTIONS, gains: GAINS, audible: 'processed' });
    const loops = sources.slice(0, 2);
    await (action === 'load' ? engine.load(file) : engine[action]());
    for (const loop of loops) expect(loop.stop, action).toHaveBeenCalledOnce();
    expect(engine.comparing(), action).toBe(false);
  }
});

test('a comparison cancelled while the reference decodes never starts, and a bad reference is refused', async () => {
  const { engine, context, sources, file } = setup();
  await engine.load(file);
  let finishDecode;
  context.decodeAudioData = vi.fn(() => new Promise(resolve => { finishDecode = resolve; }));
  const starting = engine.startComparison({ referenceBytes: new ArrayBuffer(8), ...SECTIONS, gains: GAINS, audible: 'reference' });
  engine.stopComparison();
  finishDecode({ duration: 10, numberOfChannels: 2, sampleRate: 44100 });
  await expect(starting).resolves.toBe(false);
  expect(sources).toHaveLength(0);
  context.decodeAudioData = vi.fn().mockRejectedValue(new Error('bad'));
  await expect(engine.startComparison({ referenceBytes: new ArrayBuffer(8), ...SECTIONS, gains: GAINS, audible: 'reference' })).rejects.toThrow('Unable to decode the reference for listening.');
  const empty = setup().engine;
  await expect(empty.startComparison({ referenceBytes: new ArrayBuffer(8), ...SECTIONS, gains: GAINS, audible: 'reference' })).rejects.toThrow('Import a track first.');
});

test('LAS-32: the monitor takes new matching gains after the previewed proposal was measured', async () => {
  const { engine, stages, file } = setup();
  await engine.load(file);
  await engine.startComparison({ referenceBytes: new ArrayBuffer(8), ...SECTIONS, gains: GAINS, audible: 'processed' });
  const updated = { processedDb: -5, originalDb: 0, referenceDb: -1.5 };
  engine.compareListen('processed', updated);
  expect(stages[0].listening.at(-1)).toEqual(['processed', updated]);
  engine.compareListen('reference');
  expect(stages[0].listening.at(-1)).toEqual(['reference', updated]); // kept for later switches
  engine.stopComparison();
  engine.compareListen('processed', GAINS); // ignored without a running monitor
  expect(stages[0].listening.at(-1)).toEqual(['processed', { processedDb: 0, originalDb: 0 }]);
});

// LAS-34: the stem session's place in the engine (its own stereo stage, shared settings, one player
// at a time). Web Audio nodes are replaced by recording stand-ins.
function stubNodes() {
  const param = () => ({ value: 1, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn(), setTargetAtTime: vi.fn() });
  const started = [];
  class Node {
    constructor(_context, options = {}) { this.options = options; this.connect = vi.fn(next => next); this.disconnect = vi.fn(); }
  }
  vi.stubGlobal('GainNode', class extends Node { constructor(c, o) { super(c, o); this.gain = param(); } });
  vi.stubGlobal('StereoPannerNode', class extends Node { constructor(c, o) { super(c, o); this.pan = param(); } });
  vi.stubGlobal('AnalyserNode', class extends Node { getFloatTimeDomainData() {} });
  vi.stubGlobal('AudioBufferSourceNode', class extends Node {
    constructor(c, o) { super(c, o); this.buffer = o.buffer; this.start = vi.fn(); this.stop = vi.fn(); started.push(this); }
  });
  return started;
}

test('LAS-34: stems get their own stereo stage, follow the chain settings and the listening switch, and take turns with the single track', async () => {
  const { makeWav } = await import('../fixtures/wav.js');
  const started = stubNodes();
  const { engine, context, sources, stages, file, createOutput } = setup();
  context.sampleRate = 44100;
  await engine.load(file);
  await engine.play();
  await engine.openStems();
  expect(createOutput).toHaveBeenLastCalledWith(context, 2, expect.any(Object), 'monitor input', { protectPeaks: true });
  const stemStage = stages.at(-1);
  stemStage.analyser = { fftSize: 32, getFloatTimeDomainData: () => {} };
  const wav = makeWav({ seconds: 2, channels: 1, sampleRate: 48000 });
  const stemFile = { name: 'bass.wav', size: wav.length, arrayBuffer: async () => wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) };
  context.decodeAudioData = vi.fn().mockResolvedValue({ duration: 2, numberOfChannels: 1, sampleRate: 44100 });
  await engine.addStem(stemFile);
  expect(engine.stemSession().stems()[0]).toMatchObject({ name: 'bass.wav', fileSampleRate: 48000, fileChannels: 1, duration: 2 });
  // Settings and the Processed/Original choice reach both stages; single-track loudness matching
  // does not apply to the stems.
  const next = { ...stages[0].params, limiter: { ...stages[0].params.limiter, inputGain: 3 } };
  await engine.setChain(next);
  expect(stemStage.params).toBe(next);
  expect(stages[0].params).toBe(next);
  engine.listen('original');
  expect(stemStage.listening.at(-1)).toEqual(['original', { processedDb: 0, originalDb: 0 }]);
  // Playing the stems stops the single track; playing the single track pauses the stems.
  await expect(engine.playStems()).resolves.toBe(true);
  expect(sources[0].stop).toHaveBeenCalledOnce();
  expect(started).toHaveLength(1);
  expect(engine.stemSession().playing()).toBe(true);
  await engine.play();
  expect(started[0].stop).toHaveBeenCalledOnce();
  expect(engine.stemSession().playing()).toBe(false);
  engine.dispose();
  expect(stemStage.dispose).toHaveBeenCalledOnce();
});

test('LAS-34: a stem that is not a decodable WAV is refused with a reason', async () => {
  stubNodes();
  const { engine, context } = setup();
  await engine.openStems();
  await expect(engine.addStem({ name: 'notes.txt', size: 4, arrayBuffer: async () => new ArrayBuffer(4) })).rejects.toThrow('Choose a WAV file.');
  const { makeWav } = await import('../fixtures/wav.js');
  const wav = makeWav();
  context.decodeAudioData = vi.fn().mockRejectedValue(new Error('bad'));
  await expect(engine.addStem({ name: 'x.wav', size: wav.length, arrayBuffer: async () => wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) })).rejects.toThrow('Unable to decode this WAV.');
  expect(engine.stemSession().stems()).toEqual([]);
});

test('LAS-254: a stem still loading when the session is replaced is not added to the new one', async () => {
  const { makeWav } = await import('../fixtures/wav.js');
  stubNodes();
  const { engine, context } = setup();
  await engine.openStems();
  const wav = makeWav({ seconds: 1, channels: 1 });
  let decoded;
  context.decodeAudioData = vi.fn(() => new Promise(resolve => { decoded = resolve; }));
  const loading = engine.addStem({ name: 'old.wav', size: wav.length, arrayBuffer: async () => wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) });
  await vi.waitFor(() => expect(context.decodeAudioData).toHaveBeenCalled());
  engine.clearStems();
  await engine.openStems();
  decoded({ duration: 1, numberOfChannels: 1, sampleRate: 44100 });
  await expect(loading).rejects.toThrow('closed while this file was loading');
  expect(engine.stemSession().stems()).toEqual([]);
});

test('LAS-35: each stem gets its own chain, bypassed and sized to its channels; new settings reach its live node', async () => {
  const { makeWav } = await import('../fixtures/wav.js');
  const { bypassChain } = await import('../../src/dsp/stem-render.js');
  stubNodes();
  const { engine, context, createStemChain } = setup();
  context.sampleRate = 44100;
  await engine.openStems();
  const wav = makeWav({ seconds: 1, channels: 1, sampleRate: 44100 });
  context.decodeAudioData = vi.fn().mockResolvedValue({ duration: 1, numberOfChannels: 1, sampleRate: 44100 });
  const id = await engine.addStem({ name: 'vocal.wav', size: wav.length, arrayBuffer: async () => wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) });
  expect(createStemChain).toHaveBeenCalledWith(context, bypassChain(), 1);
  const chain = await createStemChain.mock.results[0].value;
  const stem = engine.stemSession().stems()[0];
  expect(stem).toMatchObject({ chainLabel: 'bypass', params: bypassChain() });
  expect(stem.sha256).toMatch(/^[0-9a-f]{64}$/);
  const settings = { ...bypassChain(), limiter: { ...bypassChain().limiter, enabled: true } };
  await engine.stemSession().setChain(id, settings, 'from limiter.json');
  expect(chain.setParams).toHaveBeenCalledWith(settings);
  expect(engine.stemSession().stems()[0]).toMatchObject({ chainLabel: 'from limiter.json', params: settings });
});

// LAS-68: Master Level is a monitor volume after the A/B paths, shared by the single track and the stems.
test('LAS-68: one monitor bus is made with the context; every output stage plays into it', async () => {
  const { engine, context, createOutput, createMonitor, monitors } = setup();
  expect(engine.outputLevels()).toBeNull();
  engine.setMasterLevel(-6);
  await engine.load(file());
  expect(createMonitor).toHaveBeenCalledOnce();
  expect(createMonitor).toHaveBeenCalledWith(context, -6);
  expect(createOutput).toHaveBeenLastCalledWith(context, 1, expect.any(Object), 'monitor input');
  stubNodes();
  await engine.openStems();
  expect(createOutput).toHaveBeenLastCalledWith(context, 2, expect.any(Object), 'monitor input', { protectPeaks: true });
  expect(createMonitor).toHaveBeenCalledOnce();
  expect(engine.outputLevels()).toEqual({ left: { peak: 0.5 }, right: { peak: 0.25 } });
  expect(engine.outputAnalyser()).toBe('monitor spectrum');
  engine.dispose();
  expect(monitors[0].dispose).toHaveBeenCalledOnce();

  function file() { return { name: 'tone.wav', size: 44, arrayBuffer: async () => new TextEncoder().encode('RIFF0000WAVE').buffer }; }
});

test('LAS-68: the level is clamped to mute…0 dB, kept through transport, unload and replacement, and never sent with the chain settings', async () => {
  const { engine, file, monitors, stages } = setup();
  await engine.load(file);
  expect(engine.setMasterLevel(-12.5)).toBe(-12.5);
  expect(monitors[0].setLevel).toHaveBeenLastCalledWith(-12.5);
  expect(engine.setMasterLevel(6)).toBe(0); // no positive gain without a headroom decision
  expect(engine.setMasterLevel(-61)).toBe(-Infinity); // below −60 dB is mute
  expect(engine.setMasterLevel(-Infinity)).toBe(-Infinity);
  engine.setMasterLevel(-9);
  await engine.play();
  engine.pause();
  await engine.play();
  engine.stop();
  engine.unload();
  await engine.load({ ...file, name: 'next.wav' });
  expect(engine.masterLevel()).toBe(-9);
  expect(monitors).toHaveLength(1);
  expect(monitors[0].setLevel).toHaveBeenLastCalledWith(-9);
  for (const stage of stages) for (const [params] of stage.setParams.mock.calls) expect(JSON.stringify(params)).not.toMatch(/master/i);
  engine.dispose();
});

// LAS-67: seeking (FF/RWD and the timeline) moves the one source; it never adds a second one.
test('LAS-67: seek while playing restarts the single source at the new place; while paused it cues the next Play', async () => {
  const { engine, context, sources, file } = setup();
  expect(engine.seek(3)).toBe(0); // nothing loaded
  await engine.load(file); // 10 s
  await engine.play();
  context.currentTime = 2;
  expect(engine.seek(engine.position() + 5)).toBe(7);
  expect(sources[0].stop).toHaveBeenCalledOnce();
  expect(sources[0].onended).toBeNull();
  expect(sources[1].start).toHaveBeenCalledWith(0, 7);
  expect(engine.position()).toBe(7);
  expect(engine.seek(-4)).toBe(0); // clamped at the start
  expect(sources[2].start).toHaveBeenCalledWith(0, 0);
  engine.pause();
  expect(engine.seek(9.5)).toBe(9.5);
  expect(sources).toHaveLength(3); // paused: nothing started
  expect(engine.position()).toBe(9.5);
  await engine.play();
  expect(sources[3].start).toHaveBeenCalledWith(0, 9.5);
  engine.dispose();
});

test('LAS-67: seeking to the end clamps; Play from the end starts again at 0; an invalid time seeks to 0', async () => {
  const { engine, sources, file } = setup();
  await engine.load(file);
  expect(engine.seek(99)).toBe(10);
  await engine.play();
  expect(sources[0].start).toHaveBeenCalledWith(0, 0);
  expect(engine.seek(Number.NaN)).toBe(0);
  engine.dispose();
});
