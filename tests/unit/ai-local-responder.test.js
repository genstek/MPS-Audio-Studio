import { describe, expect, test, vi } from 'vitest';
import { analyze } from '../../src/dsp/analysis.js';
import { analyzeTimeline } from '../../src/dsp/timeline-analysis.js';
import { renderChain } from '../../src/dsp/chain.js';
import { defaultChain } from '../../src/dsp/chain-params.js';
import { chainRevision } from '../../src/ai/eq-proposal.js';
import { buildChatRequest, validateChatResponse } from '../../src/ai/chat-contract.js';
import { buildChatContext } from '../../src/ai/chat-context.js';
import { classifyIntent, createLocalProvider, parseTimecode, requestedRate, respondLocally } from '../../src/ai/local-responder.js';

// LAS-120: the local Co-Producer answers only from measurements made on the device. Every number it
// shows must be the report's own number; without a track, a measurement or a supported processor it
// must say so instead of recommending something.
const RATE = 48000;
const CENTRES = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const tones = (seconds = 3, gains = {}) => Float32Array.from({ length: Math.round(RATE * seconds) }, (_, i) => CENTRES
  .reduce((sum, f) => sum + 0.05 * (gains[f] ?? 1) * Math.sin(2 * Math.PI * f * i / RATE + f), 0));
const quiet = () => ({ ...defaultChain(), limiter: { ...defaultChain().limiter, enabled: false } });
const measure = (chain, channels) => ({ original: analyze(channels, RATE), processed: analyze(renderChain(chain, channels, RATE).channels, RATE), sampleRate: RATE });
const track = (channels = 2, seconds = 3) => ({ sampleRate: RATE, channels, duration: seconds });

function ask(text, { chain = quiet(), withTrack = true, channels = 2, stemCount = 0, bundle = {} } = {}) {
  const context = buildChatContext({ projectId: 'p1', mediaId: withTrack ? 'm1' : null, track: withTrack ? track(channels) : null, chain, stemCount });
  const request = buildChatRequest({ id: 'req-1', text, context });
  const raw = respondLocally(request, { chain, ...bundle });
  return { request, raw, reply: validateChatResponse(raw, { request }) };
}
const withoutIds = reply => JSON.parse(JSON.stringify(reply, (key, value) => (key === 'id' && typeof value === 'string' && value.startsWith('eqp_') ? 'eqp' : value)));

describe('topics (a bounded table, not a pseudo-agent)', () => {
  test.each([
    ['widen guitar/keys without moving vocal/bass', 'stereo'],
    ['inspect dip at 3:08', 'section'],
    ['reduce harsh vocal', 'vocal'],
    ['prepare 96k/24bit export', 'sample-rate'],
    ['How loud is it?', 'loudness'],
    ['Any tonal problems?', 'tonal'],
    ['Is the low end muddy?', 'tonal'],
    ['How wide is the stereo image?', 'stereo'],
    ['What do you know about this track?', 'overview'],
    ['What can you do?', 'capabilities'],
    ['Сделай громче', 'loudness'],
    ['Слишком мутный бас', 'tonal'],
    ['Write me a poem about the mix', 'unknown'],
    ['asdf qwerty', 'unknown'],
    ['expand the company', 'unknown'], // "pan" inside a word is not a stereo question
  ])('“%s” → %s', (text, intent) => expect(classifyIntent(text)).toBe(intent));

  test('time and rate parsing', () => {
    expect(parseTimecode('dip at 3:08 please')).toBe(188);
    expect(parseTimecode('at 1:30.5')).toBe(90.5);
    expect(parseTimecode('no time')).toBeNull();
    expect(requestedRate('prepare 96k/24bit')).toBe(96000);
    expect(requestedRate('44.1 kHz?')).toBe(44100);
    expect(requestedRate('at 48000')).toBe(48000);
    expect(requestedRate('louder')).toBeNull();
  });
});

describe('missing context is reported, never filled in', () => {
  test.each(['How loud is it?', 'Any tonal problems?', 'How wide is it?', 'What do you know about this track?', 'What happens at 0:30?'])('no track: “%s”', text => {
    const { reply } = ask(text, { withTrack: false });
    expect(reply.explanation).toMatch(/No track is loaded, so there is nothing measured to discuss and I will not guess/);
    expect(reply.actions).toEqual([]);
    expect(reply.evidence).toEqual([]);
  });

  test('stems without a track: says stems are not measured here (LAS-122)', () => {
    const { reply } = ask('How loud is it?', { withTrack: false, stemCount: 3 });
    expect(reply.explanation).toMatch(/3 stems are loaded, but the Co-Producer measures only an imported track/);
    expect(reply.unsupported.map(u => u.capability)).toEqual(['stem-analysis']);
  });

  test('a measured topic without a measurement says it cannot answer yet', () => {
    expect(ask('How loud is it?').reply.explanation).toMatch(/has not been measured with your current settings/);
  });

  test('a measurement failure is shown as such', () => {
    const { reply } = ask('How loud is it?', { bundle: { measurementError: 'This file is not a WAV.' } });
    expect(reply.explanation).toBe('The measurement could not be made: This file is not a WAV. Nothing was changed.');
    expect(reply.actions).toEqual([]);
  });

  test('a silent WAV gets no recommendation', () => {
    const silence = [new Float32Array(RATE * 2), new Float32Array(RATE * 2)];
    const measurement = measure(quiet(), silence);
    for (const text of ['How loud is it?', 'How wide is it?', 'What do you know about this track?']) {
      const { reply } = ask(text, { bundle: { measurement } });
      expect(reply.explanation).toMatch(/silent or too quiet/);
      expect(reply.actions).toEqual([]);
    }
    const tonal = ask('Any tonal problems?', { bundle: { measurement } }).reply;
    expect(tonal.explanation).toMatch(/silent or too quiet to judge a tonal balance/);
    expect(tonal.actions).toEqual([]);
  });

  test('out-of-scope questions are declined honestly', () => {
    const { reply } = ask('Write me a poem');
    expect(reply.explanation).toMatch(/I can’t answer that in local analysis mode/);
    expect(reply.unsupported.map(u => u.capability)).toEqual(['provider-chat']);
  });
});

describe('answers use the measured numbers only', () => {
  const chain = quiet();
  const audio = [tones(), tones()];
  const measurement = measure(chain, audio);
  const fmt = (v, d = 1) => v.toFixed(d).replace('-', '−');

  test('loudness: evidence is the report’s own values with provenance; no target is invented', () => {
    const { reply } = ask('How loud is it?', { chain, bundle: { measurement } });
    const value = label => reply.evidence.find(e => e.label === label).value;
    expect(value('Integrated loudness (processed)')).toBe(`${fmt(measurement.processed.loudness.integratedLufs)} LUFS`);
    expect(value('Integrated loudness (original)')).toBe(`${fmt(measurement.original.loudness.integratedLufs)} LUFS`);
    expect(value('True peak (processed)')).toBe(`${fmt(measurement.processed.peaks.truePeakDbtp, 2)} dBTP`);
    for (const item of reply.evidence) {
      expect(item).toMatchObject({ source: 'suggest-render', algorithm: 'mps-analysis-1', sampleRate: RATE });
      expect(['original', 'processed']).toContain(item.measuredOn);
    }
    expect(reply.explanation).toMatch(/No loudness target is assumed/);
    expect(reply.actions.map(a => [a.capability, a.status])).toEqual([['limiter', 'manual']]);
  });

  test('loudness: a true peak above −1 dBTP is named as a risk', () => {
    const sine = Float32Array.from({ length: RATE * 3 }, (_, i) => 0.98 * Math.sin(2 * Math.PI * 997 * i / RATE));
    const hot = [sine, sine];
    const { reply } = ask('true peak?', { chain, bundle: { measurement: measure(chain, hot) } });
    expect(reply.risks.join(' ')).toMatch(/above (0|−1) dBTP/);
  });

  test('tonal: a measured 250 Hz excess becomes an executable, validated EQ proposal for exactly these settings', () => {
    const boomy = [tones(3, { 250: 3 }), tones(3, { 250: 3 })];
    const { reply, request } = ask('Any tonal problems?', { chain, bundle: { measurement: measure(chain, boomy) } });
    const eq = reply.actions.filter(a => a.status === 'available');
    expect(eq.map(a => a.id)).toEqual(['low-mid-buildup']);
    expect(eq[0]).toMatchObject({ capability: 'master-eq', filters: [{ type: 'bell', frequency: 250 }] });
    expect(eq[0].filters[0].gain).toBeLessThan(0); // a cut, never a boost
    expect(eq[0].proposal.base).toEqual({ chainRevision: request.context.chainRevision, projectId: 'p1', mediaId: 'm1' });
    expect(reply.evidence.some(e => e.value.includes('250 Hz octave band (processed)'))).toBe(true);
    expect(reply.cases).toEqual(['MAYAK-308-DIP', 'LISTENER-PREFERENCE']);
  });

  test('tonal: a bypassed EQ gives no action and says why', () => {
    const bypassed = { ...chain, eq: { ...chain.eq, enabled: false } };
    const { reply } = ask('Any tonal problems?', { chain: bypassed, bundle: { measurement } });
    expect(reply.actions).toEqual([]);
    expect(reply.explanation).toMatch(/EQ is bypassed/);
  });

  test('stereo: width is never executable; per-stem width is manual and master width planned', () => {
    const { reply } = ask('Can you widen the guitars without moving the vocal?', { chain, bundle: { measurement }, stemCount: 2 });
    expect(reply.actions.map(a => [a.capability, a.status])).toEqual([['stem-width', 'manual'], ['master-width', 'planned']]);
    expect(reply.explanation).toMatch(/does not prove mono safety in every band or section/);
    expect(reply.explanation).toMatch(/keep the lead vocal and bass centred/);
    expect(reply.cases).toEqual(['POBUD-V5-ANCHOR', 'MAYAK-GUITAR-PAN']);
    expect(reply.evidence.find(e => e.label === 'L/R correlation (processed)').value).toBe(measurement.processed.stereo.correlation.toFixed(2).replace('-', '−'));
  });

  test('stereo: a mono file says stereo measures do not apply', () => {
    const { reply } = ask('How wide is it?', { channels: 1, bundle: { measurement: measure(chain, [tones()]) } });
    expect(reply.explanation).toMatch(/mono file/);
    expect(reply.actions).toEqual([]);
  });

  test('sample rate: upsampling adds no content, unavailable rates are named, the header is cited', () => {
    const header = { encoding: 'pcm', channels: 2, sampleRate: 48000, bitsPerSample: 24, blockAlign: 6 };
    const up = ask('prepare 96k/24bit export', { bundle: { header } }).reply;
    expect(up.explanation).toMatch(/This track's file is 48,000 Hz/);
    expect(up.explanation).toMatch(/does not add detail: the file has no content above 24,000 Hz/);
    expect(up.evidence[0]).toMatchObject({ label: 'File format', value: '48,000 Hz · 24-bit PCM · stereo (from the WAV header)', source: 'track-metadata' });
    expect(up.actions.map(a => [a.capability, a.status])).toEqual([['export-format', 'manual']]);
    expect(up.cases).toEqual(['POBUD-96K']);
    expect(ask('export at 192k?', { bundle: { header } }).reply.explanation).toMatch(/192 kHz is not an available export rate/);
    expect(ask('what sample rate?', { withTrack: false }).reply.explanation).toMatch(/No track is loaded, so I can only answer in general/);
  });

  test('vocal: de-esser and dynamic EQ are planned, not offered as Apply', () => {
    const { reply } = ask('reduce harsh vocal', { chain, bundle: { measurement } });
    expect(reply.actions.map(a => [a.capability, a.status])).toEqual([['de-esser', 'planned'], ['dynamic-eq', 'planned']]);
    expect(reply.evidence.map(e => e.label)).toEqual(['4 kHz octave band (processed)', '8 kHz octave band (processed)']);
  });

  test('deterministic: the same question and measurements give the same answer', () => {
    const boomy = measure(chain, [tones(3, { 250: 3 }), tones(3, { 250: 3 })]);
    for (const text of ['Any tonal problems?', 'How loud is it?', 'How wide is it?', 'What do you know about this track?']) {
      expect(withoutIds(ask(text, { chain, bundle: { measurement: boomy } }).raw)).toEqual(withoutIds(ask(text, { chain, bundle: { measurement: boomy } }).raw));
    }
  });
});

describe('sections (timeline of the original file)', () => {
  // 0–6 s full spectrum, 6–12 s without the 2–8 kHz octaves: a spectral change near 6 s.
  const seconds = 12;
  const signal = Float32Array.from({ length: RATE * seconds }, (_, i) => CENTRES
    .reduce((sum, f) => sum + (i >= RATE * 6 && f >= 2000 && f <= 8000 ? 0 : 0.05 * Math.sin(2 * Math.PI * f * i / RATE + f)), 0));
  const timeline = analyzeTimeline([signal, signal], RATE, { hopSeconds: 1 });

  test('a time near a marker gets the marker, its hypothesis and a seekable time', () => {
    expect(timeline.markers.length).toBeGreaterThan(0);
    const { reply } = ask('What happens at 0:07?', { bundle: { timeline } });
    const seekable = reply.evidence.filter(e => e.atSeconds !== null);
    expect(seekable.length).toBeGreaterThan(1);
    seekable.forEach(e => expect(e).toMatchObject({ measuredOn: 'original', source: 'timeline-analysis', algorithm: 'mps-timeline-1' }));
    expect(reply.explanation).toMatch(/Markers are observations, not defects/);
    expect(reply.unsupported.map(u => u.capability)).toEqual(['section-eq']);
    expect(reply.cases).toEqual(['MAYAK-308-DIP']);
  });

  test('a time after the end is named as such', () => {
    expect(ask('What happens at 9:00?', { bundle: { timeline } }).reply.explanation).toMatch(/9:00 is after the end of the track/);
  });
});

describe('local provider', () => {
  const chain = quiet();
  const context = buildChatContext({ projectId: 'p1', mediaId: 'm1', track: track(), chain });
  const env = { mediaId: 'm1', chainRevision: chainRevision(chain), chain };
  const deps = () => ({
    getEnv: () => env,
    measureProcessed: vi.fn(async () => measure(chain, [tones(), tones()])),
    measureTimeline: vi.fn(async () => ({ markers: [], points: [], hopSeconds: 1, version: 'mps-timeline-1', input: { duration: 3, sampleRate: RATE } })),
    readHeader: vi.fn(async () => ({ encoding: 'pcm', channels: 2, sampleRate: RATE, bitsPerSample: 16, blockAlign: 4 })),
  });
  const request = text => buildChatRequest({ id: 'r1', text, context });

  test('measures only what the topic needs', async () => {
    const d = deps();
    const respond = createLocalProvider(d);
    await respond(request('What can you do?'));
    expect([d.measureProcessed, d.measureTimeline, d.readHeader].map(f => f.mock.calls.length)).toEqual([0, 0, 0]);
    await respond(request('How loud is it?'));
    await respond(request('What happens at 0:01?'));
    await respond(request('export at 96k?'));
    expect([d.measureProcessed, d.measureTimeline, d.readHeader].map(f => f.mock.calls.length)).toEqual([1, 1, 1]);
  });

  test('never measures another track or other settings than the request names', async () => {
    const d = deps();
    const respond = createLocalProvider({ ...d, getEnv: () => ({ ...env, mediaId: 'm2' }) });
    await respond(request('How loud is it?'));
    expect(d.measureProcessed).not.toHaveBeenCalled();
  });

  test('a cancelled measurement rejects with AbortError; a failed one becomes an honest answer', async () => {
    const abort = Object.assign(new Error('Cancelled.'), { name: 'AbortError' });
    await expect(createLocalProvider({ ...deps(), measureProcessed: async () => { throw abort; } })(request('How loud?'))).rejects.toMatchObject({ name: 'AbortError' });
    const raw = await createLocalProvider({ ...deps(), measureProcessed: async () => { throw new Error('Rendering failed.'); } })(request('How loud?'));
    expect(raw.explanation).toMatch(/could not be made: Rendering failed\./);
    const stages = [];
    await createLocalProvider(deps())(request('How loud?'), { onStage: s => stages.push(s) });
    expect(stages).toEqual(['Measuring this track with your current settings…']);
  });
});
