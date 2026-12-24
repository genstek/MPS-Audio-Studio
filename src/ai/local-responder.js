import { CAPABILITIES, CASES, CHAT_SCHEMA, CHAT_VERSION, PROVIDERS, validateReply } from './chat-contract.js';
import { buildSuggestions } from './suggestions.js';
import { SUPPORTED_RATES } from '../dsp/resample.js';
import { BANDS, THRESHOLDS } from '../dsp/timeline-analysis.js';

// LAS-120 (M1): the "Local analysis (no AI model)" responder. A bounded set of known intents, each
// answered only from measurements the app made (Analyze report of the original, and the chat's own
// original-vs-processed render) plus the capability registry. It never invents a number: a missing
// measurement is reported as missing. It is deliberately not a general chatbot; unknown questions
// get an honest "cannot answer locally" with the topics it does cover.

// Ordered: the first intent whose keywords match wins. English and Russian keywords.
const INTENTS = [
  { id: 'providers', words: ['openai', 'chatgpt', 'gpt', 'claude', 'anthropic', 'gemini', 'grok', 'provider', 'model', 'llm', 'api key', 'нейросет', 'модел'] },
  { id: 'de-esser', words: ['de-ess', 'deess', 'de ess', 'sibilan', 'деэссер', 'сибилян'] },
  { id: 'dynamic-eq', words: ['dynamic eq', 'dynamic band', 'динамический эк', 'динамический eq', 'динамическая полос'] },
  { id: 'multiband', words: ['multiband', 'multi-band', 'мультиполос', 'многополос'] },
  // Questions about the module only: plain “bass” is about the tonal balance, and harmonics alone may
  // be about saturation. `together` matches when all of its patterns are in the question.
  { id: 'bass', words: ['bass enhanc', 'enhance the bass', 'enhance bass', 'bass module', 'bass editor', 'bass harmonic', 'sub harmonic', 'энхансер'], together: [/бас|bass/, /гармоник/] },
  { id: 'unsupported', words: ['automation', 'automate', 'автоматизац'] },
  { id: 'sample-rate', words: ['sample rate', 'samplerate', 'upsampl', 'resampl', '96k', '96 k', '48k', '44.1', '88.2', 'khz', 'bit depth', '24-bit', '24 bit', 'дискретизац', 'частота дискрет', 'апсемпл', 'бит'] },
  { id: 'stereo', words: ['stereo', 'width', 'wide', 'widen', 'narrow', 'mono', 'correlation', 'phase', 'pan', 'side', 'стерео', 'ширин', 'шире', 'моно', 'фаз', 'панорам', 'корреляц'] },
  { id: 'peaks', words: ['peak', 'clip', 'headroom', 'true peak', 'dbtp', 'ceiling', 'distort', 'пик', 'клип', 'перегруз', 'запас'] },
  { id: 'loudness', words: ['loud', 'lufs', 'quiet', 'streaming', 'spotify', 'normali', 'lra', 'dynamic range', 'громк', 'тих', 'динамич'] },
  { id: 'tonal', words: ['eq', 'equali', 'tonal', 'harsh', 'muddy', 'mud', 'boomy', 'boxy', 'bright', 'dark', 'thin', 'bass', 'treble', 'mids', 'dip', 'frequenc', 'spectrum', 'suggest', 'vocal', 'эквалайз', 'частот', 'резк', 'грязн', 'гул', 'бубн', 'ярк', 'тёмн', 'темн', 'бас', 'верх', 'середин', 'спектр', 'вокал'] },
  { id: 'context', words: ['status', 'context', 'loaded', 'what do you see', 'what do you know', 'current track', 'session', 'статус', 'контекст', 'загруж'] },
  { id: 'help', words: ['help', 'what can you', 'how do', 'how to', 'hello', 'hi', 'помощ', 'помоги', 'что умеешь', 'привет', 'как'] },
];

export function classifyIntent(text) {
  const t = ` ${String(text ?? '').toLowerCase()} `;
  if (timestamp(t)) return 'position';
  if (/\b(timeline|markers?)\b|таймлайн|маркер/.test(t)) return 'timeline';
  for (const intent of INTENTS) {
    if (intent.together?.every(p => p.test(t))) return intent.id;
    if (intent.words.some(w => (w.length <= 3 && /^[a-z]+$/.test(w) ? new RegExp(`[^\\p{L}]${w}[^\\p{L}]`, 'u').test(t) : t.includes(w)))) return intent.id;
  }
  return 'unknown';
}

const timestamp = text => String(text).match(/(?:^|[^:\d])(\d{1,3}):([0-5]\d)(?![:\d])/);

const fmt = (v, digits = 1) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits).replace('-', '−') : null);
const khz = rate => `${rate / 1000} kHz`;

function measuredRow(label, value, unit, source, algorithm, digits = 1) {
  const shown = fmt(value, digits);
  return shown === null ? null : { kind: 'measured', label, value: `${shown}${unit ? ` ${unit}` : ''}`, provenance: { source, algorithm, scope: 'whole file' } };
}

// Both measured versions that are fresh for this context: the original (Analyze dialog, or the chat
// render's original) and the processed render through the committed chain.
function sources(context) {
  const out = [];
  const original = context.analysis?.report ?? context.measurement?.report.original ?? null;
  if (original) out.push({ source: 'original', algorithm: context.analysis?.algorithm ?? context.measurement.algorithm, report: original });
  if (context.measurement?.report.processed) out.push({ source: 'processed', algorithm: context.measurement.algorithm, report: context.measurement.report.processed });
  return out;
}

// The timeline of the original (LAS-173), when Analyze has measured it for this file. Each row names
// its 2 s window, so a value for one section is never read as a value for the whole track.
const position = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const timelineOf = context => (context.analysis?.report.timeline?.spectral?.length ? context.analysis.report.timeline : null);
const windowScope = timeline => `one ${timeline.windowSeconds.spectral} s window, hop ${timeline.hopSeconds.toFixed(1)} s`;
const sectionRow = (timeline, window, label, value) => ({
  kind: 'measured', label: `${label}, ${position(window.start)}–${position(window.end)}`, value, atSeconds: window.start, positionLabel: position(window.start),
  provenance: { source: 'original', algorithm: timeline.version, scope: windowScope(timeline) },
});
const lowest = (windows, read) => windows.reduce((best, w) => (read(w) !== null && (best === null || read(w) < read(best)) ? w : best), null);

const notMeasured = context => ({
  kind: 'unknown',
  label: 'Not measured yet',
  value: context.measurementStale
    ? 'Your settings changed since the last measurement, so it no longer applies. Choose “Measure original vs processed” again.'
    : 'Use Analyze on the track (original) or “Measure original vs processed” in this panel. I do not estimate values I have not measured.',
});

const noTrack = { kind: 'unknown', label: 'No track loaded', value: 'Import a WAV first. Without audio there is nothing to measure.' };

function reply(intent, explanation, { evidence = [], actions = [], risks = [], unsupported = [], cases = [] } = {}, context) {
  return validateReply({
    schema: `${CHAT_SCHEMA}-reply`, version: CHAT_VERSION, provider: 'local', intent, explanation,
    evidence: evidence.filter(Boolean), actions, risks, unsupported, cases,
    context: { projectId: context.projectId, mediaId: context.mediaId, chainRevision: context.chainRevision },
  });
}

const unsupportedItem = id => ({ capability: id, label: CAPABILITIES[id].label, status: `Planned · no processor available (${CAPABILITIES[id].planned})` });

const handlers = {
  timeline(context) {
    const timeline = context.analysis?.report.timeline;
    if (!context.track.loaded) return reply('timeline', 'Load a track to inspect timeline markers.', {}, context);
    if (!timeline) return reply('timeline', 'The timeline could not be measured for this track.', {}, context);
    const marked = new Set(context.intentionalMarkers ?? []);
    const open = timeline.markers.filter(marker => !marked.has(marker.id));
    const evidence = open.slice(0, 8).map(marker => {
      const seconds = Math.floor(marker.start);
      return {
        kind: 'measured', label: marker.title, value: marker.observation, atSeconds: marker.start,
        positionLabel: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`,
        provenance: { source: 'original', algorithm: timeline.version, scope: 'timeline' },
      };
    });
    return reply('timeline', `${evidence.length ? 'Use Go to to listen from a marker in the original track.' : timeline.markers.length ? 'Every marker on the timeline is marked as intentional.' : 'The timeline found no markers.'}${marked.size && evidence.length ? ` ${marked.size} marked as intentional ${marked.size === 1 ? 'is' : 'are'} left out.` : ''}`, { evidence }, context);
  },
  position(context, text) {
    const [, minutes, seconds] = timestamp(text);
    const atSeconds = Number(minutes) * 60 + Number(seconds);
    const label = `${Number(minutes)}:${seconds}`;
    if (!context.track.loaded || atSeconds > context.track.durationSeconds) {
      return reply('position', 'That position is outside the loaded track.', {}, context);
    }
    const evidence = [{ kind: 'capability', label: 'Requested position', value: label, atSeconds }];
    const timeline = timelineOf(context);
    // The measured window that starts closest before the position and still contains it.
    const window = timeline?.spectral.findLast(w => w.start <= atSeconds && atSeconds <= w.end);
    if (!window) return reply('position', `Use Go to ${label} to listen from the requested position.${timeline ? '' : ' Analyze the track to see what was measured there.'}`, { evidence }, context);
    const level = fmt(window.totalDbfs);
    evidence.push(sectionRow(timeline, window, 'Level', level === null ? 'digital silence' : `${level} dBFS`));
    for (const band of BANDS) {
      const share = fmt(window.bands?.[band.id]?.relativeDb);
      if (share !== null) evidence.push(sectionRow(timeline, window, band.label, `${share} dB relative to the window total`));
    }
    const correlation = fmt(window.stereo?.correlation, 2);
    if (correlation !== null) evidence.push(sectionRow(timeline, window, 'L/R correlation', correlation));
    return reply('position', `This is what was measured in the original around ${label}. A dip can be the arrangement; compare it with the sections before and after, and listen before changing the EQ.`, { evidence, cases: ['MAYAK-3:08'] }, context);
  },
  help(context) {
    return reply('help', 'I am the local analysis mode: I answer from measurements this app made on your device, and I say so when something is not measured or not supported. Ask about loudness, peaks, stereo/mono, tonal balance (EQ), sample rate, or what is loaded. No AI model is used and nothing leaves your device.', {
      evidence: Object.entries(CAPABILITIES).filter(([, c]) => c.available).map(([, c]) => ({ kind: 'capability', label: c.label, value: c.where })),
      unsupported: Object.entries(CAPABILITIES).filter(([, c]) => !c.available).map(([id]) => unsupportedItem(id)),
    }, context);
  },

  context(context) {
    const t = context.track;
    const evidence = [t.loaded
      ? { kind: 'measured', label: 'Track', value: `${fmt(t.durationSeconds)} s · ${t.channels === 1 ? 'mono' : t.channels === 2 ? 'stereo' : `${t.channels} channels`} · ${t.sampleRate.toLocaleString('en-US')} Hz decoded`, provenance: { source: 'original', algorithm: 'decoder', scope: 'whole file' } }
      : noTrack,
    { kind: 'capability', label: 'Stems loaded', value: String(context.stemCount) },
    { kind: 'capability', label: 'Chain revision', value: context.chainRevision ?? '—' },
    { kind: context.analysis ? 'capability' : 'unknown', label: 'Original analysis', value: context.analysis ? `Available (${context.analysis.algorithm}, ${context.analysis.provenance?.scope ?? 'whole-file'}${context.analysis.provenance?.timeline ? `; timeline ${context.analysis.provenance.timeline.spectralWindows} windows, ${context.analysis.provenance.timeline.markers} markers` : ''})` : 'Not analyzed yet' },
    { kind: context.measurement ? 'capability' : 'unknown', label: 'Processed measurement', value: context.measurement ? `Available for this chain revision (${context.measurement.algorithm})` : context.measurementStale ? 'Out of date: settings changed' : 'Not measured yet' }];
    return reply('context', t.loaded ? 'This is what I know about the current session.' : 'No track is loaded, so I have no audio measurements.', { evidence }, context);
  },

  loudness(context) {
    if (!context.track.loaded) return reply('loudness', 'I cannot report loudness without a track.', { evidence: [noTrack] }, context);
    const rows = sources(context).flatMap(({ source, algorithm, report }) => [
      measuredRow(`Integrated loudness (${source})`, report.loudness?.integratedLufs, 'LUFS', source, algorithm),
      measuredRow(`Loudness range (${source})`, report.loudness?.rangeLu, 'LU', source, algorithm),
      measuredRow(`Short-term max (${source})`, report.loudness?.shortTermMaxLufs, 'LUFS', source, algorithm),
    ]).filter(Boolean);
    if (!rows.length) return reply('loudness', 'Loudness has not been measured for this track and these settings yet.', { evidence: [notMeasured(context)] }, context);
    return reply('loudness', 'Measured loudness (ITU-R BS.1770 / EBU R128 gating, whole file). MPS does not enforce a loudness target; many streaming services normalise playback, so louder is not automatically better. Use Match loudness to compare Original and Processed fairly.', {
      evidence: rows,
      risks: ['Raising loudness with the limiter reduces peak-to-loudness ratio and can audibly flatten transients.'],
      cases: ['LISTENED-PREFERENCE'],
    }, context);
  },

  peaks(context) {
    if (!context.track.loaded) return reply('peaks', 'I cannot report peaks without a track.', { evidence: [noTrack] }, context);
    const rows = sources(context).flatMap(({ source, algorithm, report }) => [
      measuredRow(`True peak (${source})`, report.peaks?.truePeakDbtp, 'dBTP', source, algorithm, 2),
      measuredRow(`Sample peak (${source})`, report.peaks?.samplePeakDbfs, 'dBFS', source, algorithm, 2),
      typeof report.clipping?.clippedSamples === 'number' ? { kind: 'measured', label: `Clipped samples (${source})`, value: String(report.clipping.clippedSamples), provenance: { source, algorithm, scope: 'whole file' } } : null,
    ]).filter(Boolean);
    if (context.limiterCeilingDbtp !== null) rows.push({ kind: 'capability', label: 'Limiter ceiling (your setting)', value: `${fmt(context.limiterCeilingDbtp)} dBTP` });
    if (!rows.some(r => r.kind === 'measured')) return reply('peaks', 'Peaks have not been measured for this track and these settings yet.', { evidence: [notMeasured(context), ...rows] }, context);
    return reply('peaks', 'Measured peaks (true peak with oversampling, whole file).', { evidence: rows }, context);
  },

  stereo(context) {
    const timeline = timelineOf(context);
    const caveat = `Whole-file correlation cannot show width or mono safety per band or per section.${timeline ? '' : ' Analyze the track to measure it section by section.'}`;
    if (!context.track.loaded) return reply('stereo', 'I cannot assess stereo without a track.', { evidence: [noTrack] }, context);
    if (context.track.channels === 1) return reply('stereo', 'The track is mono, so there is no stereo image to measure.', { evidence: [{ kind: 'measured', label: 'Channels', value: '1 (mono)', provenance: { source: 'original', algorithm: 'decoder', scope: 'whole file' } }] }, context);
    const rows = sources(context).flatMap(({ source, algorithm, report }) => (report.stereo ? [
      measuredRow(`L/R correlation (${source})`, report.stereo.correlation, '', source, algorithm, 2),
      measuredRow(`Loudness change when summed to mono (${source})`, report.stereo.monoLoudnessChangeDb, 'dB', source, algorithm),
    ] : [])).filter(Boolean);
    if (timeline) {
      const audible = timeline.spectral.filter(w => w.stereo && w.totalDbfs !== null && w.totalDbfs > THRESHOLDS.audibleDbfs);
      const phase = lowest(audible, w => w.stereo.correlation);
      const mono = lowest(audible, w => (w.stereo.monoCancels ? -Infinity : w.stereo.monoFoldDb));
      if (phase) rows.push(sectionRow(timeline, phase, 'Lowest L/R correlation', fmt(phase.stereo.correlation, 2)));
      if (mono) rows.push(sectionRow(timeline, mono, 'Largest change when summed to mono', mono.stereo.monoCancels ? 'cancels to silence' : `${fmt(mono.stereo.monoFoldDb)} dB`));
    }
    const unsupported = [unsupportedItem('master-width')];
    const actions = context.stemCount > 0 ? [{ capability: 'stem-width', executable: false, label: 'Per-stem width', detail: 'Widen chosen instruments per stem (crossover keeps bass narrow); keep lead vocal and bass centred. Manual control in the Stems mixer.' }] : [];
    return reply('stereo', rows.length ? `Measured stereo (${timeline ? 'whole file, and the weakest sections of the original' : 'whole file'}). ${caveat}` : `Stereo has not been measured yet. ${caveat}`, {
      evidence: rows.length ? rows : [notMeasured(context)],
      actions, unsupported,
      risks: ['Widening the whole mix also widens phase-sensitive synths and strings and can weaken the mono sum.'],
      cases: ['POBUD-V5-STAGE', 'MAYAK-PAN'],
    }, context);
  },

  tonal(context) {
    if (!context.track.loaded) return reply('tonal', 'I cannot assess tonal balance without a track.', { evidence: [noTrack] }, context);
    if (!context.measurement) {
      return reply('tonal', 'For tonal balance I need the original-vs-processed measurement of your current settings (the same one Suggestions uses).', {
        evidence: [notMeasured(context)], cases: ['MAYAK-3:08'],
      }, context);
    }
    const items = buildSuggestions(context.measurement.report, { chain: context.chainParams, sampleRate: context.measurement.report.sampleRate ?? context.track.sampleRate, projectId: context.projectId, mediaId: context.mediaId });
    const evidence = items.flatMap(item => item.evidence.map(value => ({ kind: 'measured', label: item.title, value, provenance: { source: item.provenance.measuredOn, algorithm: item.algorithm, scope: 'whole file' } })));
    const actions = items.filter(item => item.kind === 'proposal').map(item => ({
      capability: 'master-eq',
      executable: Boolean(item.proposal),
      proposal: item.proposal,
      label: item.title,
      detail: item.supported ? item.reason : item.unsupportedReason,
      filters: item.filters,
      risk: item.risk,
      supported: item.supported,
    }));
    const explanation = actions.length
      ? 'The measurement found these EQ candidates. Preview a candidate before applying it.'
      : (items.find(i => i.kind === 'none')?.reason ?? items[0]?.unsupportedReason ?? 'No EQ candidate was found.');
    return reply('tonal', explanation, {
      evidence: evidence.length ? evidence : items.filter(i => i.unsupportedReason).map(i => ({ kind: 'unknown', label: i.title, value: i.unsupportedReason })),
      actions,
      risks: [items[0]?.limitations].filter(Boolean),
      cases: ['MAYAK-3:08', 'LISTENED-PREFERENCE'],
    }, context);
  },

  'sample-rate'(context) {
    const evidence = [context.track.loaded
      ? { kind: 'measured', label: 'Decoded sample rate', value: `${context.track.sampleRate.toLocaleString('en-US')} Hz`, provenance: { source: 'original', algorithm: 'decoder', scope: 'whole file' } }
      : noTrack,
    { kind: 'capability', label: CAPABILITIES['export-resample'].label, value: CAPABILITIES['export-resample'].where }];
    const up = context.track.loaded ? SUPPORTED_RATES.filter(r => r > context.track.sampleRate) : [];
    return reply('sample-rate', `Export can convert the sample rate (${SUPPORTED_RATES.map(khz).join(', ')}). Converting up${up.length ? ` (e.g. to ${khz(up[up.length - 1])})` : ''} is a delivery-format choice: it adds no musical content above the original band limit. The export format is independent of creative processing.`, {
      evidence, cases: ['POBUD-V5-96K'],
    }, context);
  },

  'de-esser'(context) {
    return reply('de-esser', 'The master chain has a de-esser: open it with Mixer → Edit de-esser. Listen to the detector there to find the frequency, then lower the threshold until the meter moves on S sounds only. I cannot measure sibilance or set it for you.', {
      evidence: [{ kind: 'capability', label: CAPABILITIES['de-esser'].label, value: CAPABILITIES['de-esser'].where }],
    }, context);
  },

  'dynamic-eq'(context) {
    return reply('dynamic-eq', 'Every bell and shelf band of the master EQ can be dynamic: open Mixer → Edit EQ, choose a band and switch Dynamic on. It moves only while its part of the sound is above the threshold, and never by more than the range. I cannot set it for you.', {
      evidence: [{ kind: 'capability', label: CAPABILITIES['dynamic-eq'].label, value: CAPABILITIES['dynamic-eq'].where }],
    }, context);
  },

  multiband(context) {
    return reply('multiband', 'The master chain has a multiband compressor: open it with Mixer → Edit multiband. Low, mid and high each have their own threshold, ratio, times and gain. With no reduction the sound passes unchanged. I cannot set it for you.', {
      evidence: [{ kind: 'capability', label: CAPABILITIES.multiband.label, value: CAPABILITIES.multiband.where }],
    }, context);
  },

  bass(context) {
    return reply('bass', 'The master chain has bass enhancement: open it with Mixer → Edit bass. It adds harmonics of the low end, so that small speakers suggest the bass, and can cut the lowest frequencies. To change how loud the bass is, use the EQ. I cannot set it for you.', {
      evidence: [{ kind: 'capability', label: CAPABILITIES.bass.label, value: CAPABILITIES.bass.where }],
    }, context);
  },

  unsupported(context) {
    const ids = ['automation'];
    return reply('unsupported', 'That processor is not implemented in MPS yet, so I cannot offer it or pretend to apply it. Today the master chain has EQ, tone EQ, de-esser, multiband compressor, compressor, saturation, bass enhancement, Space and limiter; per-stem width is in the Stems mixer.', {
      unsupported: ids.map(unsupportedItem),
      evidence: ['master-eq', 'master-compressor'].map(id => ({ kind: 'capability', label: CAPABILITIES[id].label, value: CAPABILITIES[id].where })),
    }, context);
  },

  providers(context) {
    return reply('providers', 'Only the local analysis mode is active. OpenAI, Claude, Gemini and Grok are not connected: no request is sent to them, no key is stored, and a consumer subscription does not grant API access. A later milestone (LAS-121) adds server-side adapters with a per-request preview of exactly what would be sent.', {
      evidence: PROVIDERS.map(p => ({ kind: 'capability', label: p.label, value: p.status })),
    }, context);
  },

  unknown(context) {
    return reply('unknown', 'I cannot answer that in local analysis mode: I only cover a fixed set of measured topics and do not guess. Try asking about loudness, peaks, stereo/mono, tonal balance (EQ), sample rate, supported processors, or what is loaded.', {}, context);
  },
};

export function respondLocally(text, context) {
  return handlers[classifyIntent(text)](context, text);
}

export { CASES };
