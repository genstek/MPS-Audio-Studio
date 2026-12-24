# Album: order, pauses, fades and batch export

Issue #56, item 8. Open it with **Album…** in the Project menu. Code: `src/album.js` (list, times, cue sheet, album file, ZIP), `src/dsp/album-render.js` (sound), `src/AlbumDialog.jsx`, mode `album` in `src/dsp/render.worker.js`.

## Order of the work

1. The WAV is decoded and, when needed, converted to the album's sample rate (the highest of its tracks, or the one you choose).
2. The current master chain runs over the whole track. **Use the master chain** off skips it for that track.
3. The track is cut at its start and end. Played to the end of its file, it keeps the reverb tail of Space.
4. Fades are applied. A fade only lowers the sound, so it changes neither what the compressor and limiter did nor breaks the limiter's ceiling. The first sample of a fade in and the last of a fade out are zero.
5. Dither (16-bit only) and writing. Every file is read back and compared as in [EXPORT_FILE.md](EXPORT_FILE.md).

Fade shapes at the position `x` from 0 to 1: smooth `(1 − cos πx) / 2`, straight `x`, round `sin(πx / 2)`.

## Two kinds of files

| | One WAV per track | One continuous WAV + cue sheet |
|---|---|---|
| Pauses | not included | digital silence, without dither |
| Channels | as the source | stereo; a mono track is on both sides |
| Texts | title, artist, album, number, year, copyright | album texts in the WAV, track texts and ISRC in the `.cue` |
| Saving | each, or all in one ZIP without compression | WAV and `.cue` separately |

A cue sheet counts in 1/75 s. Tracks of the continuous file start on that grid, so a pause can be up to 0.013 s longer than typed and the cue sheet is exact.

## Album file

`.mps-album.json` (`mps-album` v1) holds the order, edits, texts and each file's name, size and SHA-256, not the audio and not the master chain. After loading, add the WAVs again: they are recognized by their content, also under another name. An album from a newer version is refused with a reason. The list is not part of a project file.

## Limits

- Tracks do not overlap: no crossfades and no negative pauses.
- Transitions cannot be heard before the export.
- All tracks use the same chain settings, or none.
- At most 99 tracks, pauses up to 30 s, fades up to 60 s, one WAV up to 1 GiB, one ZIP up to 4 GB.
- The ISRC is only in the cue sheet. No CD image (DDP) is made.
- Checked with generated signals in Chromium. Not checked on a Mac or in Safari, and not a listening review.
