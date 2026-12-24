import { cleanMetadata, MetadataError } from './dsp/wav-metadata.js';

// An album (#56, item 8): several WAV files in an order, each with its own start, end, fades, pause before it and
// texts. Pure data and arithmetic; src/dsp/album-render.js makes the sound, AlbumDialog.jsx shows it.
// The file it is saved in, `mps-album` v1, holds settings and each file's identity, never audio.
export const ALBUM_SCHEMA = 'mps-album';
export const ALBUM_VERSION = 1;
export const ALBUM_EXTENSION = '.mps-album.json';
export const ALBUM_FILE_LIMIT = 1024 * 1024;
export const MAX_ALBUM_TRACKS = 99; // as many as a cue sheet can count
export const GAP_LIMITS = [0, 30]; // seconds of silence before a track
export const FADE_LIMITS = [0, 60]; // seconds
export const FADE_SHAPES = ['smooth', 'linear', 'equal-power'];
export const DEFAULT_GAP = 2;
// A cue sheet counts in 1/75 s. Tracks of a continuous file start on this grid, so that it says exactly where.
export const CUE_FRAMES = 75;
const MIN_SECONDS = 0.1;
const SHA = /^[0-9a-f]{64}$/;

export class AlbumError extends Error {}

export const defaultEdit = () => ({ start: 0, end: null, fadeIn: 0, fadeOut: 0, shape: 'smooth', gap: DEFAULT_GAP, process: true });
export const defaultAlbum = () => ({ title: '', artist: '', year: '', copyright: '' });

const text = value => String(value ?? '').trim();
export function cleanIsrc(value) {
  const code = text(value).replace(/[\s-]/g, '').toUpperCase();
  if (code && !/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(code)) throw new AlbumError('An ISRC has 12 characters, such as US-ABC-26-00001.');
  return code;
}

// Checks one track's edit against its length in seconds. `end` null is the end of the file.
export function checkEdit(edit, duration, name = 'The track') {
  const number = (value, [min, max], what) => {
    if (typeof value !== 'number' || !(value >= min && value <= max)) throw new AlbumError(`${name}: ${what} must be between ${min} and ${Number(max.toFixed(3))} s.`);
    return value;
  };
  const start = number(edit.start, [0, Math.max(0, duration - MIN_SECONDS)], 'the start');
  const end = edit.end === null ? null : number(edit.end, [start + MIN_SECONDS, duration], 'the end');
  const fadeIn = number(edit.fadeIn, FADE_LIMITS, 'the fade in'), fadeOut = number(edit.fadeOut, FADE_LIMITS, 'the fade out');
  if (fadeIn + fadeOut > (end ?? duration) - start + 1e-9) throw new AlbumError(`${name}: the two fades are longer than the track.`);
  if (!FADE_SHAPES.includes(edit.shape)) throw new AlbumError(`${name}: the fade shape is unknown.`);
  return { start, end, fadeIn, fadeOut, shape: edit.shape, gap: number(edit.gap, GAP_LIMITS, 'the pause'), process: Boolean(edit.process) };
}

export function moveTrack(tracks, index, by) {
  const to = index + by;
  if (to < 0 || to >= tracks.length) return tracks;
  const next = [...tracks];
  next.splice(to, 0, ...next.splice(index, 1));
  return next;
}

// How long a track sounds: up to its end, plus the reverb tail when it plays to the end of its file.
export const trackSeconds = ({ edit, duration }, tail = 0) => (edit.end ?? duration) - edit.start + (edit.end === null && edit.process ? tail : 0);

// Where each track starts on the continuous timeline (seconds, on the cue grid) and where everything ends.
// The pause before the first track is not used.
export function albumTimeline(tracks, tail = 0) {
  let at = 0;
  const entries = tracks.map((track, i) => {
    const start = i === 0 ? 0 : Math.ceil((at + track.edit.gap) * CUE_FRAMES - 1e-6) / CUE_FRAMES;
    const length = trackSeconds(track, tail);
    at = start + length;
    return { start, length };
  });
  return { entries, total: at };
}

const two = value => String(value).padStart(2, '0');
export function cueTime(seconds) {
  const frames = Math.round(seconds * CUE_FRAMES);
  return `${two(Math.floor(frames / (60 * CUE_FRAMES)))}:${two(Math.floor(frames / CUE_FRAMES) % 60)}:${two(frames % CUE_FRAMES)}`;
}

// The texts of one track in the album, as the file information of its WAV.
export function trackMetadata(album, tracks, index) {
  const track = tracks[index];
  return cleanMetadata({
    title: track.title, artist: text(track.artist) || album.artist, album: album.title,
    track: `${index + 1}/${tracks.length}`, year: album.year, copyright: album.copyright,
  });
}

const forFileName = value => text(value).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^\.+|[. ]+$/g, '').slice(0, 120); // eslint-disable-line no-control-regex -- not allowed in file names
export const trackFileName = (track, index) => `${two(index + 1)} ${forFileName(track.title) || 'Track'}.wav`;
export const albumFileName = (album, extension) => `${forFileName(album.title) || 'Album'}${extension}`;

// The cue sheet of the continuous file. Quotes cannot be written in it, so they become apostrophes.
export function cueSheet(album, tracks, starts, wavName) {
  const quoted = value => `"${text(value).replace(/"/g, "'").replace(/[\r\n]+/g, ' ')}"`;
  const lines = [];
  if (text(album.year)) lines.push(`REM DATE ${text(album.year)}`);
  if (text(album.artist)) lines.push(`PERFORMER ${quoted(album.artist)}`);
  if (text(album.title)) lines.push(`TITLE ${quoted(album.title)}`);
  lines.push(`FILE ${quoted(wavName)} WAVE`);
  tracks.forEach((track, i) => {
    lines.push(`  TRACK ${two(i + 1)} AUDIO`, `    TITLE ${quoted(track.title)}`);
    if (text(track.artist) || text(album.artist)) lines.push(`    PERFORMER ${quoted(text(track.artist) || album.artist)}`);
    if (cleanIsrc(track.isrc)) lines.push(`    ISRC ${cleanIsrc(track.isrc)}`);
    lines.push(`    INDEX 01 ${cueTime(starts[i])}`);
  });
  return `\ufeff${lines.join('\r\n')}\r\n`;
}

// ---------- the album file ----------
export function serializeAlbum(album, tracks) {
  return `${JSON.stringify(validateAlbum({
    schema: ALBUM_SCHEMA, version: ALBUM_VERSION, album,
    tracks: tracks.map(({ name, size, sha256, duration, title, artist, isrc, edit }) => ({ name, size, sha256, duration, title, artist, isrc, edit })),
  }), null, 2)}\n`;
}

export function validateAlbum(input) {
  if (input?.schema !== ALBUM_SCHEMA) throw new AlbumError('The file is not an MPS album.');
  if (!Number.isInteger(input.version) || input.version < 1) throw new AlbumError('The album has no valid version.');
  if (input.version > ALBUM_VERSION) throw new AlbumError(`This album was saved by a newer studio (${ALBUM_SCHEMA} v${input.version}); update the studio to open it.`);
  if (!Array.isArray(input.tracks) || input.tracks.length > MAX_ALBUM_TRACKS) throw new AlbumError(`An album has at most ${MAX_ALBUM_TRACKS} tracks.`);
  try {
    const { title = '', artist = '', year = '', copyright = '' } = cleanMetadata(input.album);
    const tracks = input.tracks.map((track, i) => {
      const where = `Track ${i + 1}`;
      if (typeof track?.name !== 'string' || !track.name || typeof track.sha256 !== 'string' || !SHA.test(track.sha256) || !(track.size > 0) || !(track.duration > 0)) throw new AlbumError(`${where} has no valid file identity.`);
      const texts = cleanMetadata({ title: track.title, artist: track.artist });
      return { name: track.name.slice(0, 200), size: track.size, sha256: track.sha256, duration: track.duration, title: texts.title ?? '', artist: texts.artist ?? '', isrc: cleanIsrc(track.isrc), edit: checkEdit(track.edit ?? {}, track.duration, where) };
    });
    return { schema: ALBUM_SCHEMA, version: ALBUM_VERSION, album: { title, artist, year, copyright }, tracks };
  } catch (failure) {
    if (failure instanceof MetadataError) throw new AlbumError(failure.message);
    throw failure;
  }
}

export function parseAlbum(json) {
  let parsed;
  try { parsed = JSON.parse(json); } catch { throw new AlbumError('The file is not valid JSON.'); }
  return validateAlbum(parsed);
}

// ---------- one ZIP for all files, without compression ----------
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; return c >>> 0; });
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
// files: [{ name, blob, crc }]. Returns the parts for one Blob; the audio itself is not copied.
export function zipParts(files) {
  const parts = [], directory = [];
  let at = 0;
  if (files.reduce((sum, file) => sum + file.blob.size + 1000, 0) >= 0xffffffff) throw new AlbumError('Together the files are over 4 GB, too large for one ZIP. Save them one by one.');
  for (const { name, blob, crc } of files) {
    const title = new TextEncoder().encode(name);
    const fields = new DataView(new ArrayBuffer(26)); // the part that both headers share
    fields.setUint16(0, 20, true); fields.setUint16(2, 0x0800, true); // version 2.0; the name is UTF-8
    fields.setUint16(8, 0x21, true); // 1 January 1980: the same files give the same ZIP
    fields.setUint32(10, crc, true); fields.setUint32(14, blob.size, true); fields.setUint32(18, blob.size, true); fields.setUint16(22, title.length, true);
    parts.push(Uint8Array.of(0x50, 0x4b, 3, 4), fields.buffer, title, blob);
    const rest = new DataView(new ArrayBuffer(14));
    rest.setUint32(10, at, true);
    directory.push(Uint8Array.of(0x50, 0x4b, 1, 2, 20, 0), fields.buffer, rest.buffer, title);
    at += 30 + title.length + blob.size;
  }
  const size = directory.reduce((sum, part) => sum + part.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
  return [...parts, ...directory, end.buffer];
}
