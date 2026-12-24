import { describe, expect, test } from 'vitest';
import { analyze } from '../../src/dsp/analysis.js';
import { analyzeTimeline } from '../../src/dsp/timeline-analysis.js';
import { intentOf } from '../../src/marker-intent.js';
import { renderChain } from '../../src/dsp/chain.js';
import { defaultChain } from '../../src/dsp/chain-params.js';
import { chainRevision } from '../../src/ai/eq-proposal.js';
import { CAPABILITIES, PROVIDERS, buildChatContext, contextKey, outboundPreview, validateReply } from '../../src/ai/chat-contract.js';
import { classifyIntent, respondLocally } from '../../src/ai/local-responder.js';
import { createChatSession } from '../../src/ai/chat-session.js';

// LAS-120 (M1): chat contract, local deterministic responder, session state, invalidation and the
// privacy boundary. No provider is called anywhere; these tests prove the shapes and rules only.
const RATE = 44100;
const CENTRES = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const tones = (gains = {}, seconds = 3) => Float32Array.from({ length: RATE * seconds }, (_, i) => CENTRES
  .reduce((sum, f) => sum + 0.05 * (gains[f] ?? 1) * Math.sin(2 * Math.PI * f * i / RATE + f), 0));
const chain = () => ({ ...defaultChain(), limiter: { ...defaultChain().limiter, enabled: false } });
const file = { name: 'Private Song Title (final).wav' };
const track = { name: file.name, sampleRate: RATE, channels: 2, duration: 3 };

// Analysis and render are the slow part, so they run only when a test needs a measurement, and the
// default signal through the default chain is measured once.
let defaultReport = null;
const measureReport = (params, samples) => {
  const original = analyze(samples, RATE);
  return { original, processed: analyze(renderChain(params, samples, RATE).channels, RATE), sampleRate: RATE };
};
function contextFor({ withAnalysis = false, withMeasurement = false, params, samples, mediaId = 'm1', projectId = 'p1', loaded = true, stemCount = 0 } = {}) {
  const custom = Boolean(params || samples);
  params ??= chain();
  const revision = chainRevision(params);
  let report = null;
  if (withAnalysis || withMeasurement) {
    if (custom) report = measureReport(params, samples ?? [tones({ 250: 2 }), tones({ 250: 2 })]);
    else report = defaultReport ??= measureReport(params, [tones({ 250: 2 }), tones({ 250: 2 })]);
  }
  return buildChatContext({
    track: loaded ? track : null, file: loaded ? file : null,
    analysis: withAnalysis ? { file, report: report.original } : null,
    measurement: withMeasurement ? { mediaId, revision, report } : null,
    chainParams: params, chainRevision: revision, projectId, mediaId: loaded ? mediaId : null, stemCount,
  });
}

describe('intent classification is bounded and deterministic', () => {
  test.each([
    ['How loud is it?', 'loudness'], ['какая громкость', 'loudness'], ['Any clipping or true peak issues?', 'peaks'],
    ['Widen guitar/keys without moving vocal/bass', 'stereo'], ['Is it mono safe?', 'stereo'], ['reduce harsh vocal', 'tonal'],
    ['inspect dip at 3:08', 'position'], ['prepare 96k/24bit export', 'sample-rate'], ['add a de-esser', 'de-esser'], ['add a dynamic eq', 'dynamic-eq'], ['add multiband compression', 'multiband'], ['add automation', 'unsupported'],
    ['Can Claude listen to my mix?', 'providers'], ['What is loaded?', 'context'], ['help', 'help'], ['write me a poem', 'unknown'],
    ['what does the bass enhancer do', 'bass'], ['энхансер баса', 'bass'], ['какие гармоники добавляет bass', 'bass'], ['добавь басу гармоники', 'bass'], ['что такое гармоники', 'unknown'], ['too much bass', 'tonal'],
  ])('%s → %s', (text, intent) => expect(classifyIntent(text)).toBe(intent));
});

describe('local responder only reports what was measured', () => {
  test('no track: measurement intents report missing context, never numbers', () => {
    const context = contextFor({ loaded: false });
    for (const q of ['How loud?', 'peaks?', 'stereo width?', 'tonal balance']) {
      const reply = respondLocally(q, context);
      expect(reply.evidence.some(e => e.kind === 'measured')).toBe(false);
      expect(reply.evidence[0].label).toBe('No track loaded');
      expect(reply.actions).toEqual([]);
    }
  });

  test('track loaded but not analysed: says not measured', () => {
    const reply = respondLocally('How loud is it?', contextFor());
    expect(reply.evidence).toEqual([expect.objectContaining({ kind: 'unknown', label: 'Not measured yet' })]);
  });

  test('loudness evidence equals the analysis numbers with provenance', () => {
    const context = contextFor({ withAnalysis: true, withMeasurement: true });
    const reply = respondLocally('How loud is it?', context);
    const original = reply.evidence.find(e => e.label === 'Integrated loudness (original)');
    expect(original.value).toBe(`${context.analysis.report.loudness.integratedLufs.toFixed(1).replace('-', '−')} LUFS`);
    expect(original.provenance).toEqual({ source: 'original', algorithm: 'mps-analysis-1', scope: 'whole file' });
    expect(reply.evidence.some(e => e.label === 'Integrated loudness (processed)' && e.provenance.source === 'processed')).toBe(true);
  });

  test('tonal: EQ candidate from the same measurement as Suggestions, executable, cases cited', () => {
    const reply = respondLocally('Tonal balance — any EQ suggestions?', contextFor({ withMeasurement: true }));
    expect(reply.actions).toHaveLength(1);
    expect(reply.actions[0]).toMatchObject({ capability: 'master-eq', executable: true, label: 'Low-mid build-up (250 Hz)', filters: [{ type: 'bell', frequency: 250, gain: -3, q: 1 }] });
    expect(reply.cases).toContain('MAYAK-3:08');
  });

  test('Go to uses the requested time or a measured original marker', () => {
    const context = contextFor();
    const position = respondLocally('Go to 0:01', context);
    expect(position.evidence[0]).toMatchObject({ value: '0:01', atSeconds: 1 });
    expect(respondLocally('Go to 99:01', context).evidence).toEqual([]);
    const timeline = { version: 'timeline-v1', markers: [{ start: 1.5, title: 'Marker', observation: 'Spectrum changed.' }] };
    const markers = respondLocally('Show timeline markers', { ...context, analysis: { report: { timeline } } });
    expect(markers.evidence[0]).toMatchObject({ atSeconds: 1.5, provenance: { source: 'original' } });
  });

  test('tonal without processed measurement asks for it', () => {
    const reply = respondLocally('eq?', contextFor({ withAnalysis: true }));
    expect(reply.actions).toEqual([]);
    expect(reply.evidence[0].kind).toBe('unknown');
  });

  test('silent audio gives no recommendation', () => {
    const silent = new Float32Array(RATE * 3);
    const reply = respondLocally('tonal balance', contextFor({ withMeasurement: true, samples: [silent, silent] }));
    expect(reply.actions).toEqual([]);
    expect(reply.explanation).toMatch(/silent|too quiet/);
  });

  test('stereo: caveat about whole-file correlation; master width marked unsupported; stem width only with stems', () => {
    const reply = respondLocally('widen guitars', contextFor({ withAnalysis: true }));
    expect(reply.explanation).toMatch(/per band or per section/);
    expect(reply.unsupported.map(u => u.capability)).toContain('master-width');
    expect(reply.actions).toEqual([]);
    expect(respondLocally('widen guitars', contextFor({ withAnalysis: true, stemCount: 3 })).actions[0]).toMatchObject({ capability: 'stem-width', executable: false });
  });

  test('sample rate: upsampling adds no content; providers are not connected; unknown is honest', () => {
    expect(respondLocally('export at 96k?', contextFor()).explanation).toMatch(/adds no musical content/);
    const providers = respondLocally('use Grok', contextFor());
    expect(providers.evidence.filter(e => /Not connected/.test(e.value))).toHaveLength(4);
    expect(respondLocally('write me a poem', contextFor()).explanation).toMatch(/cannot answer/);
  });
});

describe('#147 answers from the timeline of the original', () => {
  const rate = 8000, seconds = 12;
  const left = Float32Array.from({ length: rate * seconds }, (_, n) => 0.3 * Math.sin((2 * Math.PI * 300 * n) / rate));
  const right = left.map((v, n) => (n >= 6 * rate && n < 9 * rate ? -v : v));
  const report = { ...analyze([left, right], rate), timeline: analyzeTimeline([left, right], rate) };
  const contextOf = (extra = {}) => buildChatContext({ track: { sampleRate: rate, channels: 2, duration: seconds }, file, analysis: { file, report }, mediaId: 'm', ...extra });

  test('a position is answered with what was measured in its window, with source and scope', () => {
    const reply = respondLocally('Go to 0:07', contextOf());
    const rows = reply.evidence.filter(e => e.kind === 'measured');
    expect(rows.find(r => r.label.startsWith('L/R correlation')).value).toBe('−1.00');
    for (const row of rows) {
      expect(row.label).toMatch(/0:0\d–0:0\d$/);
      expect(row.provenance).toMatchObject({ source: 'original', algorithm: report.timeline.version, scope: expect.stringMatching(/2 s window/) });
    }
    expect(respondLocally('Go to 0:02', contextOf()).evidence.find(r => r.label.startsWith('L/R correlation')).value).toBe('1.00');
    expect(respondLocally('Go to 9:59', contextOf()).evidence).toEqual([]);
  });

  test('the stereo answer names the weakest section and can go there', () => {
    const row = respondLocally('Is it mono compatible?', contextOf()).evidence.find(e => e.label.startsWith('Lowest L/R correlation'));
    expect(row.value).toBe('−1.00');
    expect(row.atSeconds).toBeGreaterThanOrEqual(6);
    expect(row.atSeconds).toBeLessThan(9);
  });

  test('intentional markers are left out of the marker list and never sent out by name', () => {
    const all = respondLocally('Show the timeline markers', contextOf()).evidence;
    const intents = report.timeline.markers.map(intentOf);
    const reply = respondLocally('Show the timeline markers', contextOf({ intents }));
    expect(all.length).toBeGreaterThan(0);
    expect(reply.evidence).toEqual([]);
    expect(reply.explanation).toMatch(/marked as intentional/);
    expect(JSON.stringify(outboundPreview(contextOf({ intents }), 'x'))).not.toMatch(/intentional|markers/i);
  });
});

describe('reply contract', () => {
  const ok = () => respondLocally('help', contextFor());
  test('rejects unknown fields, unconnected providers and fake executable actions', () => {
    expect(() => validateReply({ ...ok(), extra: 1 })).toThrow(/Unknown reply field/);
    expect(() => validateReply({ ...ok(), provider: 'openai' })).toThrow(/not connected/);
    expect(() => validateReply({ ...ok(), actions: [{ capability: 'de-esser', executable: true }] })).toThrow(/no validated apply path/);
    expect(() => validateReply({ ...ok(), actions: [{ capability: 'warp-drive' }] })).toThrow(/Unknown capability/);
    expect(() => validateReply({ ...ok(), evidence: [{ kind: 'measured', label: 'x', value: '1' }] })).toThrow(/provenance/);
  });
  test('only local is connected; only master EQ is executable', () => {
    expect(PROVIDERS.filter(p => p.connected).map(p => p.id)).toEqual(['local']);
    expect(Object.entries(CAPABILITIES).filter(([, c]) => c.executable).map(([id]) => id)).toEqual(['master-eq']);
  });
});

describe('privacy boundary', () => {
  test('the outbound shape holds no file name, bytes, samples or chain body', () => {
    const context = contextFor({ withAnalysis: true, withMeasurement: true });
    const payload = outboundPreview(context, 'Is it too loud?');
    const text = JSON.stringify(payload);
    expect(text).not.toContain('Private Song Title');
    expect(text).not.toContain('.wav');
    expect(text).not.toMatch(/"eq"|"left"|"bands"/);
    expect(Object.keys(payload.context).sort()).toEqual(['capabilities', 'chainRevision', 'original', 'processed', 'stemCount', 'track']);
    expect(text.length).toBeLessThan(4000);
  });
  test('the chat context itself never copies the file name', () => {
    const context = contextFor({ withAnalysis: true, withMeasurement: true });
    const { chainParams, analysis, measurement, ...rest } = context;
    expect(JSON.stringify(rest)).not.toContain('Private');
    expect(JSON.stringify(respondLocally('what is loaded', context))).not.toContain('Private');
    expect(chainParams && analysis && measurement).toBeTruthy();
  });
});

describe('stale measurements are not used', () => {
  test('a measurement of another chain revision or file is ignored and flagged', () => {
    const base = contextFor({ withMeasurement: true });
    const edited = { ...chain(), limiter: { ...chain().limiter, enabled: true } };
    const revision = chainRevision(edited);
    const stale = buildChatContext({ track, file, measurement: { mediaId: 'm1', revision: base.chainRevision, report: base.measurement.report }, chainParams: edited, chainRevision: revision, projectId: 'p1', mediaId: 'm1' });
    expect(stale.measurement).toBeNull();
    expect(stale.measurementStale).toBe(true);
    const otherFile = buildChatContext({ track, file, measurement: { mediaId: 'm1', revision, report: base.measurement.report }, chainParams: edited, chainRevision: revision, mediaId: 'm2' });
    expect(otherFile.measurement).toBeNull();
    expect(buildChatContext({ track, file: { name: 'b.wav' }, analysis: { file, report: {} }, chainRevision: revision }).analysis).toBeNull();
  });
});

describe('chat session', () => {
  const ctx = (mediaId = 'm1', rev = 'r1') => ({ projectId: 'p1', mediaId, chainRevision: rev, track: { loaded: true } });
  const fakeReply = text => ({ explanation: `echo ${text}` });

  test('two sequential questions keep history, roles and timestamps', async () => {
    let t = 1000;
    const session = createChatSession({ responder: fakeReply, now: () => t++ });
    await session.send('first', ctx());
    await session.send('second', ctx());
    const { messages } = session.getState();
    expect(messages.map(m => [m.role, m.status])).toEqual([['user', 'sent'], ['assistant', 'done'], ['user', 'sent'], ['assistant', 'done']]);
    expect(messages[3].text).toBe('echo second');
    expect(messages.every(m => typeof m.at === 'number')).toBe(true);
  });

  test('empty, too long, busy and not-connected requests are refused', async () => {
    let release;
    const session = createChatSession({ responder: () => new Promise(r => { release = r; }) });
    expect(await session.send('   ', ctx())).toEqual({ ok: false, reason: 'empty' });
    expect(await session.send('x'.repeat(2001), ctx())).toEqual({ ok: false, reason: 'too-long' });
    expect(await session.send('hi', ctx(), 'openai')).toEqual({ ok: false, reason: 'not-connected' });
    const first = session.send('hi', ctx());
    expect(await session.send('again', ctx())).toEqual({ ok: false, reason: 'busy' });
    release({ explanation: 'ok' });
    expect((await first).ok).toBe(true);
  });

  test('cancel drops a late result', async () => {
    let release;
    const session = createChatSession({ responder: () => new Promise(r => { release = r; }) });
    const pending = session.send('slow', ctx());
    session.cancel();
    release({ explanation: 'late' });
    expect(await pending).toEqual({ ok: false, reason: 'cancelled' });
    const last = session.getState().messages.at(-1);
    expect(last.status).toBe('cancelled');
    expect(last.text).not.toContain('late');
    expect(session.getState().pending).toBeNull();
  });

  test('media / project / chain change cancels pending work and marks earlier answers stale', async () => {
    let release;
    const session = createChatSession({ responder: text => (text === 'slow' ? new Promise(r => { release = r; }) : fakeReply(text)) });
    session.setContext(ctx());
    await session.send('done one', ctx());
    const pending = session.send('slow', ctx());
    expect(session.setContext(ctx('m2'))).toBe(true);
    release({ explanation: 'old track answer' });
    expect(await pending).toEqual({ ok: false, reason: 'cancelled' });
    const statuses = session.getState().messages.filter(m => m.role === 'assistant').map(m => m.status);
    expect(statuses).toEqual(['stale', 'stale']);
    expect(session.getState().messages.some(m => m.text === 'old track answer')).toBe(false);
    expect(session.setContext(ctx('m2'))).toBe(false);
    expect(session.setContext(ctx('m2', 'r2'))).toBe(true); // chain edit
  });

  test('retry re-asks the question; clear empties the history; errors are shown', async () => {
    let fail = true;
    const session = createChatSession({ responder: () => { if (fail) throw new Error('boom'); return { explanation: 'fine' }; } });
    await session.send('q', ctx());
    const failed = session.getState().messages[1];
    expect(failed.status).toBe('error');
    fail = false;
    await session.retry(failed.id, ctx());
    expect(session.getState().messages.at(-1)).toMatchObject({ status: 'done', text: 'fine' });
    session.clear();
    expect(session.getState().messages).toEqual([]);
  });

  test('the real local responder works through the session', async () => {
    const session = createChatSession({ responder: respondLocally });
    const context = contextFor({ withAnalysis: true });
    const result = await session.send('How loud is it?', context);
    expect(result.ok).toBe(true);
    expect(result.reply.context).toEqual({ projectId: 'p1', mediaId: 'm1', chainRevision: context.chainRevision });
    expect(contextKey(context)).toBe(`p1|m1|${context.chainRevision}`);
  });
});
