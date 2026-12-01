import { CHAT_SCHEMA, CHAT_VERSION } from './chat-contract.js';
import { CAPABILITIES } from './capabilities.js';
import { SUGGESTION_ALGORITHM, buildSuggestions } from './suggestions.js';
import { SUPPORTED_RATES } from '../dsp/resample.js';

// LAS-120: the LOCAL mode of the AI Co-Producer. No model is involved: a small, bounded table of topics
// is matched against the user's text, and each topic has a fixed answer built only from measurements
// made on this device (the render worker's original + processed analysis from LAS-174, the timeline
// analysis of LAS-173, the WAV header) and from the capability registry. When a value is not measured
// the answer says so; when a question is outside the table the answer says it cannot help. The output
// is a raw mps-ai-chat v1 response that the session validates like any provider's.
export const LOCAL_RESPONDER_VERSION = 'mps-local-coproducer-1';
const LOCAL_LIMITATION = 'Local analysis mode: fixed rules over measurements made on this device. No AI model was used and nobody listened to the audio.';
const QUIET_RMS_DBFS = -70; // the same floor as the Suggestions (below it the measurement is noise)
const SECTION_WINDOW_S = 3;
const MAX_MARKERS = 6;

// ------------------------------------------------------------------------------------------ topics

// One topic per message, first match wins. The order resolves overlaps ("widen the guitar without
// moving the vocal" is a stereo question, not a vocal one). Russian stems cover the owner's language.
const OUT_OF_SCOPE = /\b(lyrics?|poems?|jokes?|weather|translate|recipes?|compose|sing)\b|\bwrite (me )?(a |some )?(song|code|story)\b|текст песни|стих|анекдот|погод|переведи|сочини/;
const TOPICS = [
  ['section', /\b\d{1,2}:[0-5]\d\b|\b(sections?|bridge|chorus|verse|intro|outro|markers?|timeline|dips?)\b|секци|припев|куплет|провал|таймлайн/],
  ['stereo', /\b(stereo|widths?|wider|widen\w*|wide|narrow\w*|mono|pan|pans|panning|panned|phase|correlation|m\/s|mid[- ]?side|side|balance|imaging|image)\b|стерео|ширин|шире|моно|панорам|фаз/],
  ['vocal', /\b(vocals?|voice|sibilan\w*|de-?ess\w*|esses)\b|вокал|голос|сибил|шипя/],
  ['sample-rate', /\b(sample[- ]?rates?|khz|(44[.,]1|48|88[.,]2|96|192)\s?k(hz)?|upsampl\w*|resampl\w*|downsampl\w*|bit[- ]?depth|(16|24|32)[- ]?bits?|dither\w*|hi-?res)\b|дискрет|\bбит/],
  ['loudness', /\b(loud\w*|lufs|true[- ]?peaks?|peaks?|dbtp|dynamics?|lra|limit\w*|clip\w*|streaming|normali[sz]\w*)\b|громк|громч|тише|пик|динамик|лимит/],
  ['tonal', /\b(eq|equali[sz]\w*|tonal\w*|tone|harsh\w*|mud\w*|boxy|boxiness|bright\w*|dull|thin|boom\w*|low[- ]?end|bass|low[- ]?mids?|mids?|midrange|treble|highs|frequenc\w*|spectr\w*|presence|air)\b|эквал|тембр|мутн|резк|бас|низ|верх|середин|частот/],
  ['overview', /\b(overview|summary|summari[sz]e|context|status|track|know|analy[sz]\w*|measure\w*|check)\b|обзор|трек|анализ/],
  ['capabilities', /\b(help|capabilit\w*|features?|support\w*|can you|what can)\b|помо|умеешь|можешь/],
];

export function classifyIntent(text) {
  const t = String(text ?? '').toLowerCase();
  if (OUT_OF_SCOPE.test(t)) return 'unknown';
  for (const [intent, pattern] of TOPICS) if (pattern.test(t)) return intent;
  return 'unknown';
}

// "3:08", "1:30.5" → seconds; null when the text names no time.
export function parseTimecode(text) {
  const match = String(text ?? '').match(/\b(\d{1,2}):([0-5]\d)(?:[.,](\d))?\b/);
  return match ? Number(match[1]) * 60 + Number(match[2]) + (match[3] ? Number(match[3]) / 10 : 0) : null;
}

// A sample rate the user asked about ("96k", "48 kHz", "44100"); null when none.
export function requestedRate(text) {
  const t = String(text ?? '').toLowerCase();
  const short = t.match(/\b(44[.,]1|48|88[.,]2|96|192)\s?k(hz)?\b/);
  if (short) return Math.round(Number(short[1].replace(',', '.')) * 1000);
  const long = t.match(/\b(44100|48000|88200|96000|192000)\b/);
  return long ? Number(long[1]) : null;
}

const MEASURED_TOPICS = new Set(['overview', 'loudness', 'tonal', 'stereo', 'vocal']);
export const needsMeasurement = intent => MEASURED_TOPICS.has(intent);
export const needsTimeline = intent => intent === 'section';
export const needsHeader = intent => intent === 'sample-rate';

// ----------------------------------------------------------------------------------------- format

const minus = text => text.replace(/-/g, '−');
const finite = value => typeof value === 'number' && Number.isFinite(value);
const num = (value, digits = 1) => minus(value.toFixed(digits));
const unit = (value, label, digits = 1) => (finite(value) ? `${num(value, digits)} ${label}` : 'not measurable');
const signed = (value, label, digits = 1) => (finite(value) ? `${value > 0 ? '+' : ''}${num(value, digits)} ${label}` : 'not measurable');
const hz = rate => `${Number(rate).toLocaleString('en-US')} Hz`;
const khz = rate => `${rate / 1000} kHz`;
export const clock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ----------------------------------------------------------------------------------------- answers

function begin(request, intent) {
  const { projectId, mediaId, chainRevision, sampleRate } = request.context;
  return {
    schema: CHAT_SCHEMA, version: CHAT_VERSION, kind: 'response', requestId: request.id, provider: request.provider, intent,
    context: { projectId, mediaId, chainRevision, sampleRate },
    explanation: '', evidence: [], actions: [], risks: [], unsupported: [], cases: [], limitations: [],
  };
}

const say = (out, ...parts) => { out.explanation = [out.explanation, ...parts].filter(Boolean).join(' '); };
const addEvidence = (out, item) => out.evidence.push({ id: `e${out.evidence.length + 1}`, algorithm: null, sampleRate: null, atSeconds: null, ...item });
const addUnsupported = (out, id) => { if (!out.unsupported.some(u => u.capability === id) && !out.actions.some(a => a.capability === id)) out.unsupported.push({ capability: id, reason: CAPABILITIES[id].detail }); };
const addAction = (out, id, extra = {}) => out.actions.push({ id, title: CAPABILITIES[id].label, capability: id, status: CAPABILITIES[id].status === 'executable' ? 'available' : CAPABILITIES[id].status, detail: CAPABILITIES[id].detail, ...extra });
const cite = (out, ...ids) => ids.forEach(id => { if (!out.cases.includes(id)) out.cases.push(id); });

function trackEvidence(out, context) {
  addEvidence(out, {
    label: 'Track',
    value: `${hz(context.sampleRate)} as decoded for playback · ${context.channels === 1 ? 'mono' : 'stereo'} · ${context.durationSeconds.toFixed(1)} s`,
    measuredOn: 'track', source: 'track-metadata', sampleRate: context.sampleRate,
  });
}

function settingsEvidence(out, context) {
  const chain = context.chain;
  if (!chain) return;
  const eq = chain.eq.enabled ? `EQ on (${plural(chain.eq.activeBands, 'active band')})` : 'EQ bypassed';
  const limiter = chain.limiter.enabled ? `limiter on (ceiling ${unit(chain.limiter.ceiling, 'dBTP')})` : 'limiter off';
  addEvidence(out, {
    label: 'Your settings',
    value: `${eq} · compressor ${chain.compressor ? 'on' : 'off'} · space ${chain.space ? 'on' : 'off'} · ${limiter} · revision ${context.chainRevision}`,
    measuredOn: 'settings', source: 'settings',
  });
}

// One measured value of the original file and/or the processed render (render worker 'suggest').
function measured(out, measurement, which, label, value) {
  const report = measurement[which];
  addEvidence(out, {
    label: `${label} (${which})`, value,
    measuredOn: which, source: 'suggest-render', algorithm: report?.version ?? null, sampleRate: measurement.sampleRate ?? report?.input?.sampleRate ?? null,
  });
}

const isSilent = report => !report || report.levels?.rmsDbfs === null || !(report.levels?.rmsDbfs >= QUIET_RMS_DBFS);

function missingTrack(out, context) {
  if (context.stemCount > 0) {
    addEvidence(out, { label: 'Stems', value: `${plural(context.stemCount, 'stem')} loaded in the Stems mixer`, measuredOn: 'stems', source: 'stem-session' });
    say(out, `${plural(context.stemCount, 'stem')} ${context.stemCount === 1 ? 'is' : 'are'} loaded, but the Co-Producer measures only an imported track for now, so there are no measurements to discuss. Import a WAV track, or ask “What can you do?”.`);
    addUnsupported(out, 'stem-analysis');
    return;
  }
  say(out, 'No track is loaded, so there is nothing measured to discuss and I will not guess. Import a WAV file, then ask again. I can still explain what MPS can and cannot do: ask “What can you do?”.');
}

function failed(out, error) {
  say(out, `The measurement could not be made: ${error} Nothing was changed.`);
}

function silent(out) {
  say(out, 'The measured audio is silent or too quiet (RMS below −70 dBFS) to judge, so I make no recommendation.');
}

function overview(out, { context, measurement, timeline, measurementError }) {
  trackEvidence(out, context);
  settingsEvidence(out, context);
  if (context.stemCount > 0) addEvidence(out, { label: 'Stems', value: `${plural(context.stemCount, 'stem')} loaded (not measured by the Co-Producer)`, measuredOn: 'stems', source: 'stem-session' });
  if (measurementError) return failed(out, measurementError);
  if (!measurement) return say(out, 'The track has not been measured yet.');
  const { original, processed } = measurement;
  for (const which of ['original', 'processed']) {
    const report = measurement[which];
    measured(out, measurement, which, 'Loudness and true peak', `${unit(report.loudness.integratedLufs, 'LUFS')} integrated · ${unit(report.peaks.truePeakDbtp, 'dBTP', 2)} true peak`);
  }
  if (processed.stereo) measured(out, measurement, 'processed', 'L/R correlation', finite(processed.stereo.correlation) ? num(processed.stereo.correlation, 2) : 'not measurable');
  if (isSilent(processed)) return silent(out);
  say(out, `Here is what is measured for this track. After your current settings it measures ${unit(processed.loudness.integratedLufs, 'LUFS')} integrated with a true peak of ${unit(processed.peaks.truePeakDbtp, 'dBTP', 2)} (original file: ${unit(original.loudness.integratedLufs, 'LUFS')}, ${unit(original.peaks.truePeakDbtp, 'dBTP', 2)}).`);
  if (timeline) say(out, `The timeline analysis found ${plural(timeline.markers.length, 'marker')}; ask about a time such as “What happens at 0:30?”.`);
  say(out, 'Ask about loudness, tonal balance, stereo width, sample rate or a time position for details.');
  cite(out, 'LISTENER-PREFERENCE');
}

function loudness(out, { context, measurement, measurementError }) {
  if (measurementError) return failed(out, measurementError);
  const { original, processed } = measurement;
  for (const which of ['original', 'processed']) {
    const report = measurement[which];
    measured(out, measurement, which, 'Integrated loudness', unit(report.loudness.integratedLufs, 'LUFS'));
    measured(out, measurement, which, 'True peak', unit(report.peaks.truePeakDbtp, 'dBTP', 2));
    measured(out, measurement, which, 'Loudness range', unit(report.loudness.rangeLu, 'LU'));
  }
  measured(out, measurement, 'processed', 'Peak to loudness ratio', unit(processed.levels.plrDb, 'dB'));
  if (isSilent(processed)) return silent(out);
  say(out, `After your current settings the track measures ${unit(processed.loudness.integratedLufs, 'LUFS')} integrated, a true peak of ${unit(processed.peaks.truePeakDbtp, 'dBTP', 2)} and a loudness range of ${unit(processed.loudness.rangeLu, 'LU')} (original file: ${unit(original.loudness.integratedLufs, 'LUFS')}, ${unit(original.peaks.truePeakDbtp, 'dBTP', 2)}).`);
  say(out, 'No loudness target is assumed: streaming services normalise playback level, and the right loudness depends on the music.');
  const peak = processed.peaks.truePeakDbtp;
  if (finite(peak) && peak > 0) out.risks.push(`The processed true peak is ${unit(peak, 'dBTP', 2)}, above 0 dBTP: the output can clip on playback and after encoding.`);
  else if (finite(peak) && peak > -1) out.risks.push(`The processed true peak is ${unit(peak, 'dBTP', 2)}, above −1 dBTP. Lossy encoding can then clip; many delivery specifications ask for −1 dBTP or lower.`);
  if (processed.clipping?.clippedRuns > 0) out.risks.push(`The processed render has ${plural(processed.clipping.clippedRuns, 'run')} of 3 or more samples at full scale (possible clipping).`);
  addAction(out, 'limiter', { detail: `${CAPABILITIES.limiter.detail} Now: ${context.chain?.limiter.enabled ? `on, ceiling ${unit(context.chain.limiter.ceiling, 'dBTP')}` : 'off'}.` });
  out.limitations.push('Integrated loudness and true peak are whole-file values (ITU-R BS.1770-4 method); they do not say how loud one section feels.');
  cite(out, 'LISTENER-PREFERENCE');
}

function tonal(out, { context, chain, measurement, measurementError }) {
  if (measurementError) return failed(out, measurementError);
  if (!chain) return say(out, 'Your current settings are not available, so I cannot check the EQ.');
  const items = buildSuggestions(measurement, { chain, sampleRate: measurement.sampleRate ?? context.sampleRate, projectId: context.projectId, mediaId: context.mediaId });
  const algorithm = `${(measurement.processed ?? measurement.original)?.version ?? 'analysis'} · ${SUGGESTION_ALGORITHM}`;
  const evidenceOf = item => item.evidence.forEach(text => addEvidence(out, {
    label: item.title, value: text, measuredOn: item.provenance?.measuredOn ?? 'processed', source: 'suggest-render', algorithm, sampleRate: item.provenance?.sampleRate ?? null,
  }));
  const proposals = items.filter(item => item.kind === 'proposal' && item.supported && item.proposal);
  if (proposals.length) {
    say(out, `I found ${plural(proposals.length, 'measured reason')} for a gentle EQ cut after your current settings. Each card can be previewed against your current settings at matched level; nothing changes until you press Apply, and Apply is one undo step.`);
  }
  for (const item of items) {
    if (item.kind === 'proposal') {
      evidenceOf(item);
      if (item.supported && item.proposal) {
        out.actions.push({ id: item.id, title: item.title, capability: 'master-eq', status: 'available', detail: item.reason, risk: item.risk, filters: item.filters, proposal: item.proposal });
      } else {
        out.risks.push(`${item.title}: not suggested — ${item.unsupportedReason}`);
      }
    } else if (item.kind === 'observation') {
      evidenceOf(item);
      say(out, item.reason);
    } else if (item.kind === 'none') {
      evidenceOf(item);
      say(out, `${item.message} ${item.reason}`);
    } else {
      say(out, item.unsupportedReason);
    }
  }
  if (items[0]?.limitations) out.limitations.push(items[0].limitations);
  addUnsupported(out, 'dynamic-eq');
  addUnsupported(out, 'section-eq');
  cite(out, 'MAYAK-308-DIP', 'LISTENER-PREFERENCE');
}

function stereo(out, { context, measurement, timeline, measurementError }) {
  if (context.channels === 1) {
    trackEvidence(out, context);
    say(out, 'This is a mono file, so stereo width, balance and correlation do not apply, and EQ cannot make it wider.');
    addUnsupported(out, 'master-width');
    return;
  }
  if (measurementError) return failed(out, measurementError);
  const { original, processed } = measurement;
  if (isSilent(processed)) return silent(out);
  const p = processed.stereo ?? {};
  const o = original.stereo ?? {};
  measured(out, measurement, 'original', 'L/R correlation', finite(o.correlation) ? num(o.correlation, 2) : 'not measurable');
  measured(out, measurement, 'processed', 'L/R correlation', finite(p.correlation) ? num(p.correlation, 2) : 'not measurable');
  measured(out, measurement, 'original', 'Side relative to mid', unit(o.sideToMidDb, 'dB'));
  measured(out, measurement, 'processed', 'Side relative to mid', unit(p.sideToMidDb, 'dB'));
  measured(out, measurement, 'processed', 'Left relative to right', signed(p.balanceDb, 'dB'));
  measured(out, measurement, 'processed', 'Loudness change in mono', signed(p.monoLoudnessChangeDb, 'LU'));
  say(out, `After your current settings the whole-file L/R correlation is ${finite(p.correlation) ? num(p.correlation, 2) : 'not measurable'}, the side signal is ${unit(p.sideToMidDb, 'dB')} relative to mid, and folding to mono changes the loudness by ${signed(p.monoLoudnessChangeDb, 'LU')}.`);
  if (finite(p.correlation) && p.correlation < 0) say(out, 'A negative correlation means a lot of out-of-phase content: check the mix in mono before anything else.');
  else say(out, 'A positive whole-file correlation does not prove mono safety in every band or section.');
  say(out, 'MPS has no master width processor, so I cannot propose a width change.');
  say(out, context.stemCount > 0
    ? 'Per-stem width is in the Stems mixer: keep the lead vocal and bass centred and widen guitars, keys or ambience by hand.'
    : 'With the stems loaded in the Stems mixer, per-stem width can be set by hand while the lead vocal and bass stay centred.');
  if (timeline) {
    const markers = timeline.markers.filter(m => m.kind === 'phase-risk' || m.kind === 'balance-offset').slice(0, MAX_MARKERS);
    markers.forEach(m => addEvidence(out, { label: m.title, value: m.observation, measuredOn: 'original', source: 'timeline-analysis', algorithm: timeline.version, sampleRate: timeline.input?.sampleRate ?? null, atSeconds: m.start }));
    if (markers.length) say(out, `The timeline of the original file has ${plural(markers.length, 'stereo marker')}; listen to them before deciding — an offset can be a deliberate pan.`);
  }
  addAction(out, 'stem-width');
  addAction(out, 'master-width');
  addUnsupported(out, 'auto-pan');
  out.limitations.push('Whole-file stereo values average the whole song; width and phase must be checked by section and band.');
  cite(out, 'POBUD-V5-ANCHOR', 'MAYAK-GUITAR-PAN');
}

function sampleRate(out, { request, context, header, measurement }) {
  const target = requestedRate(request.text);
  const fileRate = header?.sampleRate ?? measurement?.sampleRate ?? null;
  if (header) {
    addEvidence(out, { label: 'File format', value: `${hz(header.sampleRate)} · ${header.bitsPerSample}-bit ${header.encoding === 'float' ? 'float' : 'PCM'} · ${header.channels === 1 ? 'mono' : 'stereo'} (from the WAV header)`, measuredOn: 'track', source: 'track-metadata', sampleRate: header.sampleRate });
  }
  if (context.sampleRate !== null) trackEvidence(out, context);
  const rates = SUPPORTED_RATES.map(khz).join(', ');
  if (fileRate) say(out, `This track's file is ${hz(fileRate)}.`);
  else if (context.mediaId === null) say(out, 'No track is loaded, so I can only answer in general.');
  say(out, `Export can write ${rates}, as 24-bit PCM or 16-bit PCM with TPDF dither.`);
  if (target && !SUPPORTED_RATES.includes(target)) say(out, `${khz(target)} is not an available export rate.`);
  else if (target && fileRate && target > fileRate) say(out, `Converting ${khz(fileRate)} → ${khz(target)} does not add detail: the file has no content above ${hz(fileRate / 2)} (its Nyquist frequency). Choose ${khz(target)} when a delivery asks for it, not to improve the sound.`);
  else if (target && fileRate && target < fileRate) say(out, `Converting ${khz(fileRate)} → ${khz(target)} removes content above about ${hz(Math.round(target * 0.45))} with the anti-aliasing filter.`);
  else if (target && fileRate) say(out, `The file is already ${khz(target)}; exporting at the same rate converts nothing.`);
  else say(out, 'Upsampling never adds content above the source’s Nyquist frequency; downsampling removes content near the top of the band. Keep the source rate unless a delivery needs another.');
  if (/\b(16|24)[- ]?bits?\b/.test(request.text.toLowerCase())) say(out, '24-bit keeps the resolution of the processing; 16-bit adds TPDF dither, as for CD-style delivery.');
  addAction(out, 'export-format');
  out.limitations.push('Playback may resample for your audio device; export and measurements use the file’s own samples at its own rate.');
  cite(out, 'POBUD-96K');
}

function vocal(out, { measurement, measurementError }) {
  say(out, 'MPS has no de-esser or dynamic EQ yet, so harshness or sibilance in a vocal cannot be reduced only where it happens. A static master EQ cut acts on every instrument in that band for the whole song, so it is a compromise. The tonal check (“Any tonal problems?”) proposes a 4 kHz cut only when that octave measurably stands out.');
  if (measurementError) say(out, `The measurement could not be made: ${measurementError}`);
  else if (measurement && !isSilent(measurement.processed)) {
    for (const centreHz of [4000, 8000]) {
      const band = measurement.processed.spectrum?.bands?.find(b => b.centreHz === centreHz);
      if (band && finite(band.levelDb)) measured(out, measurement, 'processed', `${khz(centreHz)} octave band`, `${num(band.levelDb)} dB relative to the total`);
    }
  }
  out.risks.push('Adding reverb or delay to a harsh vocal can make consonants metallic (case MAYAK-WET-VOCAL).');
  addAction(out, 'de-esser');
  addAction(out, 'dynamic-eq');
  addUnsupported(out, 'stem-analysis');
  out.limitations.push('Octave levels are whole-file averages of the full mix; they cannot isolate the vocal.');
  cite(out, 'MAYAK-WET-VOCAL', 'LISTENER-PREFERENCE');
}

function section(out, { request, context, timeline, measurementError }) {
  if (measurementError) return failed(out, measurementError);
  if (!timeline) return say(out, 'The timeline of this track is not available, so I cannot inspect a section.');
  const at = parseTimecode(request.text);
  const provenance = { measuredOn: 'original', source: 'timeline-analysis', algorithm: timeline.version, sampleRate: timeline.input?.sampleRate ?? null };
  const duration = timeline.input?.duration ?? context.durationSeconds ?? 0;
  if (at !== null && at > duration) {
    say(out, `${clock(at)} is after the end of the track (${clock(duration)}).`);
  } else if (at !== null) {
    const nearest = timeline.points.reduce((best, p) => (best === null || Math.abs(p.time - at) < Math.abs(best.time - at) ? p : best), null);
    if (nearest) addEvidence(out, { ...provenance, label: `Loudness near ${clock(at)}`, value: `${unit(nearest.shortTermLufs, 'LUFS')} short-term (3 s) · ${unit(nearest.momentaryLufs, 'LUFS')} momentary, at ${clock(nearest.time)}`, atSeconds: nearest.time });
    const markers = timeline.markers.filter(m => m.end >= at - SECTION_WINDOW_S && m.start <= at + SECTION_WINDOW_S).slice(0, MAX_MARKERS);
    markers.forEach(m => addEvidence(out, { ...provenance, label: m.title, value: m.observation, atSeconds: m.start }));
    markers.forEach(m => out.risks.push(`${m.title}: ${m.hypothesis}`));
    say(out, markers.length
      ? `Around ${clock(at)} the timeline shows ${plural(markers.length, 'marker')} within ±${SECTION_WINDOW_S} s. Markers are observations, not defects: a change in spectral shape can be the arrangement.`
      : `Around ${clock(at)} the timeline shows no marker within ±${SECTION_WINDOW_S} s.`);
  } else {
    const markers = timeline.markers.slice(0, MAX_MARKERS);
    markers.forEach(m => addEvidence(out, { ...provenance, label: m.title, value: m.observation, atSeconds: m.start }));
    say(out, timeline.markers.length
      ? `The timeline analysis found ${plural(timeline.markers.length, 'marker')}${timeline.markers.length > MAX_MARKERS ? `; the first ${MAX_MARKERS} are listed` : ''}. Use “Go to” to listen to each one. Markers are observations, not defects.`
      : 'The timeline analysis found no markers: no large spectral, stereo or loudness changes by its thresholds.');
  }
  say(out, 'MPS cannot yet process one section only; any EQ change affects the whole song.');
  addUnsupported(out, 'section-eq');
  out.limitations.push(`Timeline values are of the original file (${timeline.version}, 2 s spectral windows, ${timeline.hopSeconds} s hop); your current settings are not included.`);
  cite(out, 'MAYAK-308-DIP');
}

const TOPIC_LIST = 'what is measured for this track, loudness and true peak, tonal balance (with EQ suggestions you can preview and apply), stereo width and mono, sample rate and export format, vocal harshness, or a time position such as “What happens at 0:30?”';

function capabilities(out) {
  say(out, `I am the local Co-Producer: I answer from measurements made on this device and from what MPS can actually do. No AI model is connected. Ask about ${TOPIC_LIST}.`);
  ['master-width', 'de-esser', 'dynamic-eq', 'section-eq', 'stem-analysis', 'provider-chat'].forEach(id => addUnsupported(out, id));
}

function unknown(out) {
  say(out, `I can’t answer that in local analysis mode: it is not a topic I can ground in measurements or in what MPS can do, and I will not guess. I can discuss ${TOPIC_LIST}.`);
  addUnsupported(out, 'provider-chat');
}

const ANSWERS = { overview, loudness, tonal, stereo, 'sample-rate': sampleRate, vocal, section, capabilities, unknown };
const NEEDS_TRACK = new Set(['overview', 'loudness', 'tonal', 'stereo', 'vocal', 'section']);

// Pure and deterministic: the same request and measurements give the same answer (proposal ids aside).
// bundle: { intent, chain, measurement: { original, processed, sampleRate } | null, timeline | null,
//           header | null, measurementError | null }
export function respondLocally(request, bundle = {}) {
  const intent = bundle.intent ?? classifyIntent(request.text);
  const out = begin(request, intent);
  const { context } = request;
  const missing = NEEDS_TRACK.has(intent) && context.mediaId === null;
  const unmeasured = needsMeasurement(intent) && intent !== 'vocal' && !bundle.measurement && !bundle.measurementError;
  if (missing) missingTrack(out, context);
  else if (unmeasured && intent !== 'overview') say(out, 'This track has not been measured with your current settings, so I cannot answer that yet.');
  else ANSWERS[intent](out, { request, context, chain: bundle.chain ?? null, measurement: bundle.measurement ?? null, timeline: bundle.timeline ?? null, header: bundle.header ?? null, measurementError: bundle.measurementError ?? null });
  out.limitations.push(LOCAL_LIMITATION);
  return out;
}

// The local mode as a provider: respond(request, { signal, onStage }) → raw response. It measures only
// what the topic needs, only for the track and settings the request names, and every measurement can
// be cancelled through `signal`. deps: { getEnv(): { mediaId, chainRevision, chain }, measureProcessed,
// measureTimeline, readHeader } — each takes { signal, onStage } and resolves with its report.
export function createLocalProvider({ getEnv, measureProcessed, measureTimeline, readHeader }) {
  return async function respond(request, { signal, onStage = () => {} } = {}) {
    const intent = classifyIntent(request.text);
    const env = getEnv() ?? {};
    const { context } = request;
    const current = context.mediaId !== null && env.mediaId === context.mediaId && env.chainRevision === context.chainRevision;
    const bundle = { intent, chain: env.chain ?? null, measurement: null, timeline: null, header: null, measurementError: null };
    const attempt = async (stage, run, key) => {
      onStage(stage);
      try {
        bundle[key] = await run({ signal, onStage });
      } catch (failure) {
        if (failure?.name === 'AbortError') throw failure;
        if (key !== 'header') bundle.measurementError = failure?.message || 'The measurement failed.';
      }
    };
    if (current && needsMeasurement(intent)) await attempt('Measuring this track with your current settings…', measureProcessed, 'measurement');
    if (current && needsTimeline(intent)) await attempt('Measuring the timeline of this track…', measureTimeline, 'timeline');
    if (current && needsHeader(intent)) await attempt('Reading the file format…', readHeader, 'header');
    if (signal?.aborted) {
      const cancelled = new Error('Cancelled.');
      cancelled.name = 'AbortError';
      throw cancelled;
    }
    return respondLocally(request, bundle);
  };
}
