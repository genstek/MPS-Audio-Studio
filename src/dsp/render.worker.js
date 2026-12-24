import { scanExport } from './channel-stability.mjs';
import { renderChain, spaceTailSeconds } from './chain.js';
import { renderSegment } from './segment-render.js';
import { analyze } from './analysis.js';
import { proposeChain } from '../proposal.js';
import { ComparisonError } from '../reference-comparison.js';
import { renderStemMix, StemRenderError, unifyRates } from './stem-render.js';
import { StemDelayError } from './stem-delay.js';
import { StemDepthError } from './stem-depth.js';
import { StemAutomationError } from './stem-automation.js';
import { measureLoudness } from './loudness.js';
import { truePeak } from './true-peak.js';
import { createWavWriter, encodeWav } from './wav-encode.js';
import { decodeWav, openWav, readWavHeader, WavDecodeError } from './wav-decode.js';
import { AlbumError, crc32 } from '../album.js';
import { cutFrames, placeTracks, renderAlbumTrack } from './album-render.js';
import { MetadataError } from './wav-metadata.js';
import { ExportCheckError, verifyExport } from './verify-export.js';
import { ChainParamsError } from './chain-params.js';
import { resample, checkConversion, ResampleError, SUPPORTED_RATES } from './resample.js';

// Offline rendering off the main thread (LAS-28), from the file's own samples at its own rate:
//   mode 'export': render with the chain, encode PCM WAV, report format and measured levels;
//   mode 'match':  render with the chain and measure the integrated loudness of both versions;
//   mode 'compare': analyse one section of the original and of the processed render (LAS-31);
//   mode 'propose': build a reference-guided proposal for one section (LAS-32);
//   mode 'suggest': analyse the original and the same file rendered through the current chain (LAS-174);
//   mode 'stems':   render the stem master and each audible stem's strip output (LAS-35);
//   mode 'album':   render several tracks, each as a WAV or all as one continuous WAV (#56).
// The page cancels by terminating the worker. The source file is only read.
const db = value => (value > 0 ? 20 * Math.log10(value) : null);
const peakOf = channel => channel.reduce((max, value) => Math.max(max, Math.abs(value)), 0);

self.onmessage = async ({ data: { mode, file, params, bitDepth = 24, segment, reference, stems, includeTail = false, targetSampleRate = null, resampleOnly = false, metadata = null, album } }) => {
  try {
    if (mode === 'stems' || mode === 'stem-mix') {
      await renderStems(stems, params, bitDepth, mode === 'stem-mix', metadata); // awaited, so its errors reach the catch below
      return;
    }
    if (mode === 'album') {
      await renderAlbum(album, params, bitDepth);
      return;
    }
    self.postMessage({ type: 'progress', stage: 'Reading the file…', fraction: 0 });
    const source = decodeWav(await file.arrayBuffer());
    if (source.channels > 2) throw new WavDecodeError(`Processing supports mono and stereo audio. This file has ${source.channels} channels.`);
    const duration = source.frames / source.sampleRate;
    if ((mode === 'compare' || mode === 'propose') && !(segment.start >= 0 && segment.end > segment.start && segment.end <= duration + 1e-9)) {
      throw new WavDecodeError(`Choose a mix section inside the track (0 to ${duration.toFixed(1)} s).`);
    }
    if (mode === 'propose') {
      const original = analyze(source.samples, source.sampleRate, segment);
      const renderSection = sectionParams => {
        const rendered = renderSegment(sectionParams, source.samples, source.sampleRate, segment);
        return { report: analyze(rendered.channels, source.sampleRate), meters: rendered.meters };
      };
      const proposal = proposeChain({
        reference, original, sampleRate: source.sampleRate, renderSection,
        onProgress: (stage, fraction) => self.postMessage({ type: 'progress', stage, fraction }),
      });
      self.postMessage({ type: 'done', report: { ...proposal, original } });
      return;
    }
    if (mode === 'compare') {
      const section = renderSegment(params, source.samples, source.sampleRate, segment, {
        onProgress: fraction => self.postMessage({ type: 'progress', stage: 'Rendering the section…', fraction: 0.05 + 0.6 * fraction }),
      });
      self.postMessage({ type: 'progress', stage: 'Measuring both versions…', fraction: 0.7 });
      const original = analyze(source.samples, source.sampleRate, segment);
      const processed = analyze(section.channels, source.sampleRate);
      processed.input = { ...processed.input, segment: original.input.segment };
      self.postMessage({ type: 'done', report: { original, processed, meters: section.meters, preRollSeconds: section.preRoll, warnings: section.warnings } });
      return;
    }
    if (mode === 'suggest') {
      const rendered = renderChain(params, source.samples, source.sampleRate, {
        onProgress: fraction => self.postMessage({ type: 'progress', stage: 'Rendering with your settings…', fraction: 0.05 + 0.6 * fraction }),
      });
      self.postMessage({ type: 'progress', stage: 'Measuring both versions…', fraction: 0.7 });
      const original = analyze(source.samples, source.sampleRate);
      const processed = analyze(rendered.channels, source.sampleRate);
      self.postMessage({ type: 'done', report: { original, processed, sampleRate: source.sampleRate, warnings: rendered.warnings } });
      return;
    }
    // LAS-127: optional sample-rate conversion (export only). The source is band-limit resampled
    // first, then the chain runs at the destination rate (same chain code as the preview).
    const outRate = mode === 'export' && targetSampleRate ? targetSampleRate : source.sampleRate;
    const converting = outRate !== source.sampleRate;
    if (converting && !SUPPORTED_RATES.includes(outRate)) throw new ResampleError(`${outRate} Hz is not an available export rate.`);
    // LAS-64: with Space on, an export may keep the reverb tail after the source ends.
    const tailFrames = mode === 'export' && includeTail && !resampleOnly ? Math.ceil(spaceTailSeconds(params) * outRate) : 0;
    let input = source.samples;
    if (mode === 'export') {
      checkConversion({ frames: source.frames, channels: source.channels, inRate: source.sampleRate, outRate, bitDepth, extraFrames: tailFrames });
      if (converting) {
        input = resample(source.samples, source.sampleRate, outRate, {
          bitDepth,
          onProgress: fraction => self.postMessage({ type: 'progress', stage: `Converting ${source.sampleRate.toLocaleString('en-US')} Hz → ${outRate.toLocaleString('en-US')} Hz…`, fraction: 0.02 + 0.3 * fraction }),
        });
      }
    }
    const outFrames = input[0].length;
    const rendered = mode === 'export' && resampleOnly
      ? { channels: input, latency: 0, warnings: [] }
      : renderChain(params, input, outRate, {
        tailFrames,
        onProgress: fraction => self.postMessage({ type: 'progress', stage: 'Rendering…', fraction: converting ? 0.33 + 0.57 * fraction : 0.05 + 0.85 * fraction }),
      });
    const conversionWarnings = [];
    if (outRate > source.sampleRate) conversionWarnings.push(`Upsampled from ${source.sampleRate.toLocaleString('en-US')} Hz to ${outRate.toLocaleString('en-US')} Hz: this does not add detail; the source has no content above ${(source.sampleRate / 2).toLocaleString('en-US')} Hz.`);
    if (outRate < source.sampleRate) conversionWarnings.push(`Downsampled to ${outRate.toLocaleString('en-US')} Hz: content above about ${Math.round(outRate * 0.45).toLocaleString('en-US')} Hz is removed by the anti-aliasing filter.`);
    if (mode === 'match') {
      self.postMessage({ type: 'progress', stage: 'Measuring loudness…', fraction: 0.92 });
      const original = measureLoudness(source.samples, source.sampleRate);
      const processed = measureLoudness(rendered.channels, source.sampleRate);
      self.postMessage({ type: 'done', report: { originalLufs: original.integratedLufs, processedLufs: processed.integratedLufs } });
      return;
    }
    self.postMessage({ type: 'progress', stage: 'Writing the WAV file…', fraction: 0.92 });
    const { bytes, clippedSamples } = encodeWav(rendered.channels, outRate, { bitDepth, metadata });
    self.postMessage({ type: 'progress', stage: 'Checking the written file…', fraction: 0.96 });
    const check = verifyExport(bytes, rendered.channels, { sampleRate: outRate, bitDepth, metadata });
    const loudness = measureLoudness(rendered.channels, outRate);
    const report = {
      name: file.name.replace(/\.wav$/i, '') + (resampleOnly ? `-${outRate / 1000}k` : '-master') + '.wav',
      sampleRate: outRate,
      channelStability: scanExport(bytes),
      check,
      ceiling: !resampleOnly && params?.limiter?.enabled === true ? params.limiter.ceiling : null,
      sourceSampleRate: source.sampleRate,
      resampled: converting,
      resampleOnly,
      limiterEnabled: !resampleOnly && params?.limiter?.enabled === true,
      channels: source.channels,
      bitDepth,
      dither: bitDepth === 16 ? 'TPDF ±1 LSB' : 'none (24-bit)',
      frames: outFrames + tailFrames,
      duration: (outFrames + tailFrames) / outRate,
      sourceFrames: source.frames,
      convertedSourceFrames: outFrames,
      tailFrames,
      latencyCompensatedSamples: rendered.latency,
      clippedSamples,
      samplePeakDbfs: db(Math.max(...rendered.channels.map(peakOf))),
      truePeakDbtp: db(Math.max(...rendered.channels.map(channel => truePeak(channel)))),
      integratedLufs: loudness.integratedLufs,
      warnings: [...conversionWarnings, ...rendered.warnings],
      bytes: bytes.byteLength,
    };
    self.postMessage({ type: 'done', report, bytes }, [bytes]);
  } catch (error) {
    const known = error instanceof WavDecodeError || error instanceof AlbumError || error instanceof MetadataError || error instanceof ExportCheckError || error instanceof ChainParamsError || error instanceof ComparisonError || error instanceof StemRenderError || error instanceof ResampleError || error instanceof StemAutomationError || error instanceof StemDelayError || error instanceof StemDepthError;
    if (!known) console.error('Render worker:', error); // the page shows only a general message
    self.postMessage({ type: 'error', message: known ? error.message : 'Rendering failed unexpectedly. Try again.' });
  }
};

// Stem master (LAS-35): every stem is decoded from its own file, converted to the highest rate among the
// stems when they differ (LAS-126; reported per stem), rendered through its own chain, gain, pan and offset,
// summed and rendered through the master chain. Samples beyond full scale are clipped and counted in the
// report, never normalised. Only one stem is in memory at a time (LAS-262): every file is first opened for its
// length and format, then each audible stem is read, rendered, written to a Blob and let go.
async function renderStems(list, master, bitDepth, masterOnly, metadata) {
  let reached = 0; // reading and converting happen between the rendering steps, so they keep the fraction
  const progress = (stage, fraction = reached) => { reached = fraction; self.postMessage({ type: 'progress', stage, fraction }); };
  const opened = [];
  for (const [i, stem] of list.entries()) {
    progress(`Reading ${stem.name}…`, 0.05 * (i / list.length));
    const { sampleRate, frames, channels: channelCount } = openWav(await stem.file.arrayBuffer());
    const read = () => { progress(`Reading ${stem.name}…`); return decodeWav(new self.FileReaderSync().readAsArrayBuffer(stem.file)).samples; };
    opened.push({ ...stem, sampleRate, frames, channelCount, read });
  }
  const { stems: unified, converted } = unifyRates(opened, { bitDepth, onProgress: stage => progress(stage) });
  const sampleRate = unified[0]?.sampleRate;
  let channelStability = null;
  const describe = (name, channels, stereo = null) => {
    const information = masterOnly ? metadata : null; // the information describes the mix, not a single stem
    const { bytes, clippedSamples } = encodeWav(channels, sampleRate, { bitDepth, metadata: information });
    if (name === 'stem-master.wav') channelStability = scanExport(bytes);
    return {
      check: verifyExport(bytes, channels, { sampleRate, bitDepth, metadata: information }),
      ceiling: masterOnly && master?.limiter?.enabled === true ? master.limiter.ceiling : null,
      name, blob: new Blob([bytes], { type: 'audio/wav' }), bytes: bytes.byteLength, stereo, clippedSamples, frames: channels[0].length, duration: channels[0].length / sampleRate, sampleRate, channels: channels.length, bitDepth,
      samplePeakDbfs: db(Math.max(...channels.map(peakOf))), truePeakDbtp: db(Math.max(...channels.map(channel => truePeak(channel)))),
      integratedLufs: measureLoudness(channels, sampleRate).integratedLufs,
    };
  };
  // Repeated stem names get a strip number so no output overwrites another (LAS-254); the master name is reserved.
  const used = new Set(['stem-master.wav']);
  const uniqueName = (base, index) => {
    let name = `${base}-stem.wav`;
    if (used.has(name.toLowerCase())) name = `${base}-stem-${String(index + 1).padStart(2, '0')}.wav`;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}-stem-${String(index + 1).padStart(2, '0')}-${n}.wav`;
    used.add(name.toLowerCase());
    return name;
  };
  const strips = [];
  const mix = renderStemMix({
    stems: unified, master, masterOnly,
    onStrip: (strip, i) => strips.push(describe(uniqueName(strip.name.replace(/\.wav$/i, ''), i), strip.channels, strip.stereo)),
    onProgress: (stage, fraction) => progress(stage, 0.05 + 0.8 * fraction),
  });
  progress('Writing the WAV files…', 0.9);
  const files = [describe('stem-master.wav', mix.combined), ...strips];
  self.postMessage({ type: 'done', report: { channelStability, files: files.map(file => ({ ...file, blob: undefined })), silent: mix.silent, converted, echoTailSeconds: mix.tailFrames / mix.sampleRate, latencyCompensatedSamples: mix.latency }, bytes: files.map(f => f.blob) });
}

// Album (#56): tracks [{ file, name, edit, metadata }] one after another, so that only one is in memory besides the
// finished files. `rate` null means the highest rate among them. Continuous: one stereo WAV with the
// pauses; otherwise one WAV per track with its own channels. Every file is read back and compared.
async function renderAlbum({ tracks, rate: wantedRate, continuous, name: albumName, metadata }, params, bitDepth) {
  const headers = [];
  for (const { file, name } of tracks) {
    const header = readWavHeader(await file.slice(0, 65536).arrayBuffer(), file.size);
    if (header.channels > 2) throw new WavDecodeError(`Processing supports mono and stereo audio. ${name} has ${header.channels} channels.`);
    headers.push(header);
  }
  const rate = wantedRate ?? Math.max(...headers.map(header => header.sampleRate));
  const lengths = headers.map((header, i) => cutFrames(header, tracks[i].edit, params, rate).frames);
  const place = continuous ? placeTracks(lengths, tracks.map(track => track.edit.gap), rate) : null;
  if (continuous) checkConversion({ frames: place.total, channels: 2, inRate: rate, outRate: rate, bitDepth });
  const writer = continuous ? createWavWriter({ channelCount: 2, sampleRate: rate, frames: place.total, bitDepth, metadata }) : null;
  const files = [], reports = [];
  for (const [i, track] of tracks.entries()) {
    const progress = fraction => self.postMessage({ type: 'progress', stage: `Track ${i + 1} of ${tracks.length}: ${track.name}`, fraction: (i + fraction) / tracks.length });
    progress(0);
    if (!continuous) checkConversion({ frames: lengths[i], channels: headers[i].channels, inRate: rate, outRate: rate, bitDepth });
    const source = decodeWav(await track.file.arrayBuffer());
    const rendered = renderAlbumTrack(source, { edit: track.edit, params, rate, bitDepth, onProgress: fraction => progress(0.05 + 0.8 * fraction) });
    if (rendered.channels[0].length !== lengths[i]) throw new Error('The length of a track is not the planned one.');
    if (continuous && rendered.channels.length === 1) rendered.channels.push(rendered.channels[0]);
    const { channels } = rendered;
    let clippedSamples, check;
    if (continuous) {
      clippedSamples = writer.write(channels, place.starts[i]);
      check = verifyExport(writer.bytes, channels, { sampleRate: rate, bitDepth, metadata, from: place.starts[i], frames: place.total });
    } else {
      const written = encodeWav(channels, rate, { bitDepth, metadata: track.metadata });
      clippedSamples = written.clippedSamples;
      check = verifyExport(written.bytes, channels, { sampleRate: rate, bitDepth, metadata: track.metadata });
      files.push({ name: track.name, blob: new Blob([written.bytes], { type: 'audio/wav' }), crc: crc32(new Uint8Array(written.bytes)) });
    }
    progress(0.9);
    reports.push({
      name: track.name, start: continuous ? place.starts[i] / rate : null, duration: lengths[i] / rate, resampledFrom: source.sampleRate === rate ? null : source.sampleRate,
      integratedLufs: measureLoudness(channels, rate).integratedLufs, truePeakDbtp: db(Math.max(...channels.map(channel => truePeak(channel)))),
      clippedSamples, check, warnings: rendered.warnings,
    });
  }
  if (continuous) files.push({ name: albumName, blob: new Blob([writer.bytes], { type: 'audio/wav' }), crc: crc32(new Uint8Array(writer.bytes)) });
  self.postMessage({ type: 'done', report: { sampleRate: rate, bitDepth, continuous, duration: continuous ? place.total / rate : lengths.reduce((sum, length) => sum + length, 0) / rate, tracks: reports, files } });
}
