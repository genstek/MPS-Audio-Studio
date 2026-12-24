import React, { useEffect, useRef, useState } from 'react';
import {
  ALBUM_EXTENSION, ALBUM_FILE_LIMIT, AlbumError, FADE_LIMITS, FADE_SHAPES, GAP_LIMITS, MAX_ALBUM_TRACKS,
  albumFileName, albumTimeline, checkEdit, cleanIsrc, cueSheet, defaultAlbum, defaultEdit, moveTrack, parseAlbum, serializeAlbum, trackFileName, trackMetadata, zipParts,
} from './album.js';
import { spaceTailSeconds } from './dsp/chain.js';
import { SUPPORTED_RATES } from './dsp/resample.js';
import { readWavHeader } from './dsp/wav-decode.js';
import { METADATA_FIELDS } from './dsp/wav-metadata.js';
import { MAX_AUDIO_FILE_LABEL, audioFileSizeProblem } from './file-limits.js';
import { HelpTip } from './HelpTip.jsx';
import { NumberField } from './NumberField.jsx';
import { useModal } from './ProjectBar.jsx';
import { sha256Hex } from './project.js';
import { startRender } from './render-client.js';
import { downloadBlob } from './stem-mix.js';

const clock = seconds => { const tenths = Math.round(seconds * 10); return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`; };
const level = (value, unit) => (value === null || !Number.isFinite(value) ? '—' : `${value.toFixed(1).replace('-', '−')} ${unit}`);
const round = seconds => Number(seconds.toFixed(3));
const SHAPE_NAMES = { smooth: 'Smooth', linear: 'Straight', 'equal-power': 'Round (equal power)' };
const ALBUM_TEXTS = [['title', 'Album title'], ['artist', 'Album artist'], ['year', 'Year'], ['copyright', 'Copyright']];
const longest = Object.fromEntries(METADATA_FIELDS.map(([name, , , max]) => [name, max]));

let nextId = 1;

async function readTrack(file) {
  const problem = audioFileSizeProblem(file.size);
  if (problem) throw new AlbumError(problem);
  const header = readWavHeader(await file.slice(0, 65536).arrayBuffer(), file.size);
  if (header.channels > 2) throw new AlbumError(`Only mono and stereo files can be in an album; this one has ${header.channels} channels.`);
  return {
    id: nextId++, file, name: file.name, size: file.size, sha256: await sha256Hex(file), duration: header.frames / header.sampleRate, sampleRate: header.sampleRate,
    title: file.name.replace(/\.wav$/i, '').slice(0, longest.title), artist: '', isrc: '', edit: defaultEdit(),
  };
}

// What is wrong with a track, or null.
function trackProblem(track) {
  if (!track.file) return `The file is missing. Add ${track.name} again; it is recognized by its content.`;
  try { checkEdit(track.edit, track.duration); cleanIsrc(track.isrc); return null; } catch (failure) { return failure.message; }
}

// The tracks on one line, as long as they sound, with their fades. The list says the same in words.
function AlbumStrip({ tracks, timeline }) {
  const total = Math.max(timeline.total, 0.001);
  return (
    <svg className="album-strip" viewBox="0 0 1000 40" preserveAspectRatio="none" aria-hidden="true">
      {tracks.map((track, i) => {
        const x = seconds => ((timeline.entries[i].start + seconds) / total) * 1000;
        const { length } = timeline.entries[i];
        return <polygon key={track.id} points={`${x(0)},40 ${x(Math.min(track.edit.fadeIn, length))},4 ${x(Math.max(length - track.edit.fadeOut, 0))},4 ${x(length)},40`} />;
      })}
    </svg>
  );
}

// Album (#56, item 8): several WAV files in an order, each with its start, end, fades, pause and texts,
// exported as one WAV per track or as one continuous WAV with a cue sheet. The files go through the
// current master chain in a worker (src/dsp/album-render.js) and are only read.
export function AlbumDialog({ open, onClose, params }) {
  const dialog = useModal(open);
  const job = useRef(null);
  const [album, setAlbum] = useState(defaultAlbum);
  const [tracks, setTracks] = useState([]);
  const [before, setBefore] = useState(null); // the list before the last removal or loading
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState([]);
  const [bitDepth, setBitDepth] = useState(24);
  const [rate, setRate] = useState(null);
  const [continuous, setContinuous] = useState(false);
  const [state, setState] = useState({ phase: 'idle' });

  // Finished files belong to one list and one set of settings; changing anything discards them.
  useEffect(() => () => {
    job.current?.cancel();
    job.current = null;
    setState(current => (current.phase === 'idle' ? current : { phase: current.phase === 'done' ? 'old' : 'idle' }));
  }, [album, tracks, params, bitDepth, rate, continuous]);

  const running = state.phase === 'running';
  const locked = running || Boolean(busy);
  const report = state.phase === 'done' ? state.report : null;
  const timeline = albumTimeline(tracks, spaceTailSeconds(params));
  const problems = tracks.map(trackProblem);
  const ready = tracks.length > 0 && problems.every(problem => !problem);

  const update = (id, changes) => setTracks(list => list.map(track => (track.id === id ? { ...track, ...changes } : track)));
  const updateEdit = (id, changes) => setTracks(list => list.map(track => (track.id === id ? { ...track, edit: { ...track.edit, ...changes } } : track)));

  async function add(event) {
    const files = [...event.target.files];
    event.target.value = '';
    if (!files.length) return;
    const failures = [];
    let next = tracks, added = 0, linked = 0;
    for (const file of files) {
      setBusy(`Reading ${file.name}…`);
      try {
        const track = await readTrack(file);
        const same = missing => !missing.file && missing.sha256 === track.sha256;
        if (next.some(same)) {
          next = next.map(missing => (same(missing) ? { ...missing, file, sampleRate: track.sampleRate, duration: track.duration } : missing));
          linked++;
        } else if (next.length >= MAX_ALBUM_TRACKS) throw new AlbumError(`An album has at most ${MAX_ALBUM_TRACKS} tracks.`);
        else { next = [...next, track]; added++; }
      } catch (failure) {
        failures.push(`${file.name}: ${failure.message}`);
      }
    }
    setBusy('');
    setErrors(failures);
    if (next !== tracks) setTracks(next);
    setMessage([added && `Added ${added}.`, linked && `Found ${linked} of the missing files.`].filter(Boolean).join(' '));
  }

  function move(index, by) {
    const next = moveTrack(tracks, index, by);
    if (next === tracks) return;
    setTracks(next);
    setMessage(`${tracks[index].title || tracks[index].name} is now track ${index + by + 1}.`);
  }

  function remove(index) {
    setBefore({ album, tracks });
    setTracks(tracks.filter((_, i) => i !== index));
    setMessage(`Removed ${tracks[index].title || tracks[index].name}.`);
  }

  function bringBack() {
    setAlbum(before.album);
    setTracks(before.tracks);
    setBefore(null);
    setMessage('The previous list is back.');
  }

  function save() {
    try {
      downloadBlob(new Blob([serializeAlbum(album, tracks)], { type: 'application/json' }), albumFileName(album, ALBUM_EXTENSION));
      setErrors([]);
      setMessage('Album saved: the settings and which files belong to it, not the audio.');
    } catch (failure) { setErrors([failure.message]); }
  }

  async function load(event) {
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > ALBUM_FILE_LIMIT) throw new AlbumError('The file is too large for an album file.');
      const loaded = parseAlbum(await file.text());
      const known = new Map(tracks.filter(track => track.file).map(track => [track.sha256, track]));
      const next = loaded.tracks.map(track => { const same = known.get(track.sha256); return { ...track, id: nextId++, file: same?.file ?? null, sampleRate: same?.sampleRate ?? null }; });
      if (tracks.length) setBefore({ album, tracks });
      setAlbum(loaded.album);
      setTracks(next);
      setErrors([]);
      const missing = next.filter(track => !track.file).length;
      setMessage(missing ? `Album loaded. Add its ${missing} audio file${missing === 1 ? '' : 's'} to link them.` : 'Album loaded.');
    } catch (failure) { setErrors([`${file.name}: ${failure.message}`]); }
  }

  function run() {
    job.current?.cancel();
    setErrors([]);
    setMessage('');
    let texts;
    try { texts = tracks.map((_, i) => trackMetadata(album, tracks, i)); } catch (failure) { setErrors([failure.message]); return; }
    setState({ phase: 'running', stage: 'Starting…', fraction: 0 });
    const current = startRender(null, {
      mode: 'album', params, bitDepth,
      album: {
        rate, continuous, name: albumFileName(album, '.wav'), metadata: { title: album.title, artist: album.artist, album: album.title, year: album.year, copyright: album.copyright },
        tracks: tracks.map((track, i) => ({ file: track.file, name: trackFileName(track, i), edit: track.edit, metadata: texts[i] })),
      },
    }, ({ stage, fraction }) => { if (job.current === current) setState({ phase: 'running', stage, fraction }); });
    job.current = current;
    current.result.then(({ report: finished }) => {
      if (job.current !== current) return;
      job.current = null;
      if (finished.continuous) finished.files.push(cueFile(finished));
      setState({ phase: 'done', report: finished });
    }, failure => {
      if (job.current !== current) return;
      job.current = null;
      if (failure.name === 'AbortError') setState({ phase: 'cancelled' });
      else setState({ phase: 'error', message: failure.message });
    });
  }

  const cueFile = finished => ({
    name: albumFileName(album, '.cue'),
    blob: new Blob([cueSheet(album, tracks, finished.tracks.map(track => track.start), albumFileName(album, '.wav'))], { type: 'application/x-cue' }),
  });

  function saveAll() {
    try { downloadBlob(new Blob(zipParts(report.files), { type: 'application/zip' }), albumFileName(album, '.zip')); } catch (failure) { setErrors([failure.message]); }
  }

  function close() {
    if (running) job.current?.cancel();
    onClose();
  }

  const status = busy || (running ? state.stage : state.phase === 'cancelled' ? 'Export cancelled.' : report ? 'Album ready.' : message || (state.phase === 'old' ? 'The album changed since the export; export again.' : ''));
  return (
    <dialog ref={dialog} className="analysis-dialog stems-dialog album-dialog" aria-labelledby="album-dialog-title" onClose={close}>
      <div className="account-heading">
        <h2 id="album-dialog-title">Album</h2><HelpTip id="project.album" className="inline" />
        <button className="dialog-close" onClick={() => dialog.current.close()} aria-label="Close album">×</button>
      </div>
      <p className="fine-print">Several WAV files (mono or stereo, each up to {MAX_AUDIO_FILE_LABEL}) in an order, through the current master chain. The files are only read. This list is not part of the project: save it as an album file.</p>
      <div className="library-actions">
        <label className="file-picker small">Add WAVs<input type="file" accept=".wav,audio/wav" multiple aria-label="Add album WAVs" disabled={locked} onChange={add} /></label>
        <label className="file-picker small">Load album…<input type="file" accept=".json,application/json" aria-label="Load album file" disabled={locked} onChange={load} /></label>
        <button type="button" onClick={save} disabled={locked || !tracks.length}>Save album</button>
        {before && <button type="button" onClick={bringBack} disabled={locked}>Bring back the previous list</button>}
      </div>
      <fieldset className="album-fields" disabled={locked}>
        <legend className="visually-hidden">Album information</legend>
        {ALBUM_TEXTS.map(([name, label]) => <label key={name}>{label}<input type="text" maxLength={longest[name]} value={album[name]} onChange={event => { const { value } = event.target; setAlbum(current => ({ ...current, [name]: value })); }} /></label>)}
      </fieldset>
      {tracks.length > 0 && <>
        <AlbumStrip tracks={tracks} timeline={timeline} />
        <p className="fine-print">{tracks.length} track{tracks.length === 1 ? '' : 's'}, {clock(timeline.total)} with pauses</p>
        <ol className="album-tracks" aria-label="Album tracks">
          {tracks.map((track, i) => {
            const { edit } = track, label = track.title || track.name;
            return (
              <li key={track.id} aria-label={`Track ${i + 1}: ${label}`}>
                <div className="album-track-head">
                  <strong>{i + 1}</strong>
                  <span className="album-file" title={track.name}>{track.name}</span>
                  <span className="fine-print">{clock(timeline.entries[i].start)} to {clock(timeline.entries[i].start + timeline.entries[i].length)}</span>
                  <span className="library-actions">
                    {/* aria-disabled keeps the keyboard focus on the button at the end of the list */}
                    <button type="button" aria-label={`Move ${label} up`} aria-disabled={i === 0} disabled={locked} onClick={() => move(i, -1)}>↑</button>
                    <button type="button" aria-label={`Move ${label} down`} aria-disabled={i === tracks.length - 1} disabled={locked} onClick={() => move(i, 1)}>↓</button>
                    <button type="button" aria-label={`Remove ${label}`} disabled={locked} onClick={() => remove(i)}>Remove</button>
                  </span>
                </div>
                <fieldset className="album-fields" disabled={locked}>
                  <legend className="visually-hidden">{`Settings of track ${i + 1}`}</legend>
                  <label>Title<input type="text" maxLength={longest.title} value={track.title} onChange={event => update(track.id, { title: event.target.value })} /></label>
                  <label>Artist (if different)<input type="text" maxLength={longest.artist} value={track.artist} onChange={event => update(track.id, { artist: event.target.value })} /></label>
                  <label>ISRC (cue sheet only)<input type="text" maxLength={20} value={track.isrc} onChange={event => update(track.id, { isrc: event.target.value })} /></label>
                  {i > 0 && <NumberField label="Pause before (s)" value={edit.gap} step={0.1} min={GAP_LIMITS[0]} max={GAP_LIMITS[1]} onCommit={gap => updateEdit(track.id, { gap })} />}
                  <NumberField label="Start (s)" value={edit.start} step={0.01} min={0} max={round(track.duration)} onCommit={start => updateEdit(track.id, { start })} />
                  <NumberField label="End (s)" value={round(edit.end ?? track.duration)} step={0.01} min={0} max={round(track.duration)} onCommit={end => updateEdit(track.id, { end: end >= round(track.duration) ? null : end })} />
                  <NumberField label="Fade in (s)" value={edit.fadeIn} step={0.1} min={FADE_LIMITS[0]} max={FADE_LIMITS[1]} onCommit={fadeIn => updateEdit(track.id, { fadeIn })} />
                  <NumberField label="Fade out (s)" value={edit.fadeOut} step={0.1} min={FADE_LIMITS[0]} max={FADE_LIMITS[1]} onCommit={fadeOut => updateEdit(track.id, { fadeOut })} />
                  <label>Fade shape<select value={edit.shape} onChange={event => updateEdit(track.id, { shape: event.target.value })}>{FADE_SHAPES.map(shape => <option key={shape} value={shape}>{SHAPE_NAMES[shape]}</option>)}</select></label>
                  <label className="album-check"><input type="checkbox" checked={edit.process} onChange={event => updateEdit(track.id, { process: event.target.checked })} />Use the master chain</label>
                </fieldset>
                {problems[i] && <p className="album-problem">{problems[i]}</p>}
              </li>
            );
          })}
        </ol>
      </>}
      <div className="album-output">
        <fieldset className="segmented" disabled={locked}>
          <legend>Files <HelpTip id="export.album-files" className="inline" /></legend>
          <label><input type="radio" name="album-files" checked={!continuous} onChange={() => setContinuous(false)} />One WAV per track</label>
          <label><input type="radio" name="album-files" checked={continuous} onChange={() => setContinuous(true)} />One continuous WAV + cue sheet</label>
        </fieldset>
        <fieldset className="segmented" disabled={locked}>
          <legend>Sample rate</legend>
          <label><input type="radio" name="album-rate" checked={rate === null} onChange={() => setRate(null)} />Highest of the tracks</label>
          {SUPPORTED_RATES.map(value => <label key={value}><input type="radio" name="album-rate" checked={rate === value} onChange={() => setRate(value)} />{value / 1000} kHz</label>)}
        </fieldset>
        <fieldset className="segmented" disabled={locked}>
          <legend>Format</legend>
          <label><input type="radio" name="album-depth" checked={bitDepth === 24} onChange={() => setBitDepth(24)} />24-bit PCM</label>
          <label><input type="radio" name="album-depth" checked={bitDepth === 16} onChange={() => setBitDepth(16)} />16-bit PCM + TPDF dither</label>
        </fieldset>
      </div>
      <p className="fine-print">{continuous ? 'Pauses are digital silence. Tracks start on the 1/75 s grid of the cue sheet, so a pause can be up to 0.013 s longer. Mono tracks become stereo.' : 'Pauses are not part of separate files. Each file holds the title, artist, album, number, year and copyright.'} Fades come after the chain, dither comes last. Tracks do not overlap. Master Level is not applied.</p>
      <p className="account-status" role="status">{status}</p>
      {running && <progress max={1} value={state.fraction} aria-label="Album export progress" />}
      {(errors.length > 0 || state.phase === 'error') && <div className="account-error" role="alert">{[...errors, ...(state.phase === 'error' ? [state.message] : [])].map(text => <p key={text}>{text}</p>)}</div>}
      {report && (
        <div className="album-report" role="region" aria-label="Album export report" tabIndex={0}>
          <table className="analysis-table">
            <caption>{report.bitDepth}-bit, {report.sampleRate.toLocaleString('en-US')} Hz. Every file was read back and matches the render.</caption>
            <thead><tr><th scope="col">Track</th>{report.continuous && <th scope="col">Start</th>}<th scope="col">Length</th><th scope="col">Loudness</th><th scope="col">True peak</th><th scope="col">Clipped</th></tr></thead>
            <tbody>{report.tracks.map(track => (
              <tr key={track.name}><th scope="row">{track.name.replace(/\.wav$/, '')}</th>{report.continuous && <td>{clock(track.start)}</td>}<td>{track.duration.toFixed(3)} s</td><td>{level(track.integratedLufs, 'LUFS')}</td><td>{level(track.truePeakDbtp, 'dBTP')}</td><td>{track.clippedSamples || 'None'}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {report && [...new Set(report.tracks.flatMap(track => track.warnings))].map(text => <p key={text} className="fine-print">{text}</p>)}
      <div className="library-actions">
        {running
          ? <button type="button" onClick={() => job.current?.cancel()}>Cancel export</button>
          : <button type="button" className="primary" onClick={run} disabled={locked || !ready}>{report ? 'Export album again' : 'Export album'}</button>}
        {report && !report.continuous && report.files.length > 1 && <button type="button" onClick={saveAll}>Save all (.zip)</button>}
        {report && report.files.map(file => <button key={file.name} type="button" onClick={() => downloadBlob(file.blob, file.name)}>Save {file.name}</button>)}
      </div>
    </dialog>
  );
}
