# Compressor modes and detector high-pass

Issue #56, item 4. Chain schema v3 (`compressor.mode`, `compressor.sidechainHpHz`). Code: `src/dsp/chain.js`, used by the live worklet and by every export.

The names say how the gain moves. They are not models of any hardware, and nothing here was judged by listening.

## What each mode does

Threshold, ratio, knee, makeup and detector mean the same in every mode. On a steady sound that is equally loud left and right, every mode reaches the same reduction. Both channels always get the same gain.

| Mode | Stereo level | Attack | Release |
|---|---|---|---|
| **Transparent** | The louder channel | 63 % after Attack | 63 % after Release |
| **Opto** | The louder channel | Half of the reduction follows Attack, the other half builds up over 0.3 s | That half recovers 5 × slower than Release |
| **FET** | The louder channel | Faster the further there is to go: speed × (1 + dB to go ÷ 6) | As Transparent |
| **Bus** | Average power of left and right (−3 dB for a sound on one side) | As Transparent | After long compression the last half recovers 5 × slower than Release |

Transparent is the compressor the studio had before. Settings, presets, projects and stem sessions of schema v1 and v2 load with it and with the high-pass off. One version 2 file rendered bit for bit the same before and after the change.

## Detector high-pass

12 dB per octave (Butterworth), 0–500 Hz, 0 is off. Only the detector is filtered: a bass below the threshold after filtering passes unchanged, sample for sample. Its cutoff glides, and switching it on or off fades over 20 ms.

## Measured (`tests/unit/compressor-modes.test.js`, 44.1, 48 and 96 kHz)

Threshold −20 dBFS, 4:1, hard knee, attack 10 ms, release 100 ms.

| Check | Tolerance |
|---|---|
| Steady reduction of 7.5 dB in every mode, peak and RMS | ±0.05 dB |
| Transparent and Bus attack 10 ms to 63 % | ±5 % |
| Opto: reduction after three attack times | ±5 % |
| FET: attack for 15 dB at least 1.8 × faster than for 0.75 dB | |
| Transparent and FET release 100 ms, after 20 ms and after 3 s of compression | ±3 % |
| Opto and Bus, time to give back 80 %: under 200 ms after 20 ms of compression, over 400 ms after 3 s | |
| Detector high-pass against the Butterworth formula at 50, 100, 200 and 1000 Hz | ±0.5 dB |
| Changing the mode or the cutoff on a steady level | no step above −60 dB |

Also checked: any block size gives the same samples, NaN, infinite and very loud input stays finite, off is exact, a section rendered alone matches the whole track, live equals offline within 10⁻⁶ in Chromium (`tests/e2e/chain-parity.spec.js`). `npm run dsp:regression` has a preset for Opto, FET and Bus.

## Limits

- The curve in the editor shows the steady state. It does not show the time behaviour, and for Bus it holds for a centred sound.
- The slow stage needs a longer run-in: a section is rendered from up to 50 s earlier (5 × 5 × Release) in Opto and Bus.
- Not checked on a Mac or in Safari.
