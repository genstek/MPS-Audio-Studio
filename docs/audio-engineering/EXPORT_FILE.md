# The exported file: information and check

Issue #56, item 8. Code: `src/dsp/wav-metadata.js`, `src/dsp/verify-export.js`, both used in `src/dsp/render.worker.js`.

## File information

Title, artist, album, track number, year, copyright and comment. They are written after the audio, twice: as a WAV `INFO` list in UTF-8 and as an ID3v2.3 tag in UTF-16. Empty fields are left out; with all fields empty the file is the same as before, byte for byte. A stem mix gets the information too, single stem files do not.

Not written: ISRC (a WAV has no common place for it), cover pictures, broadcast (`bext`) data.

## Check

Every exported WAV is read back before it is offered for saving, with the decoder that also reads imported files. Compared with the render:

| | Allowed |
|---|---|
| Format, sample rate, channels, length | equal |
| Each sample, 24-bit | half a step (rounding) |
| Each sample, 16-bit | one and a half steps (dither of up to one step, then rounding) |
| File information | equal |

Anything else ends in an error instead of a file. With the limiter on, the dialog also says whether the measured true peak held the ceiling, with the tolerance of 0.2 dB from [DSP_SPEC.md](../DSP_SPEC.md).

The check takes about 0.2 s for a stereo track of four minutes. It proves that the file holds the render, not that the render sounds good.
