# Multiband compressor

Issue #56, item 7. Chain schema v9 (`multiband`), off by default. Code: `src/dsp/multiband.js`, run by `src/dsp/chain.js` live and in every export. Place: de-esser, **multiband**, compressor, saturation. The choice not to split the sound is recorded in [ADR-006](../ADR-006-low-end-and-multiband.md).

Low, mid and high are measured on their own, and each is turned down when it rises above its own threshold.

| Setting | Bounds | Default |
|---|---|---|
| `lowHz`, between low and mid | 60–500 Hz | 120 |
| `highHz`, between mid and high | 1–10 kHz, at most 0.45 × sample rate | 4000 |
| per band `thresholdDb` | −60–0 dBFS | −24, −24, −30 |
| per band `ratio` | 1–10 | 2 |
| per band `attackMs` | 1–200 ms | 30, 15, 5 |
| per band `releaseMs` | 10–2000 ms | 200, 150, 80 |
| per band `gainDb` | −12–12 dB | 0 |

The knee is 6 dB wide. A band is turned down by at most 24 dB. Both channels get the same gain, set by the louder one.

## How it works

The detectors split the signal at 24 dB per octave and take the average level of each band. The sound itself is not split: the gain of the mid band is applied to everything, and a low shelf and a high shelf of 12 dB per octave add the difference of the other two. With no gain anywhere the samples pass as they came. There is no delay.

## Older files

Schema v1 to v8 settings load with the multiband compressor off. A version 8 file renders with the same samples as before (`tests/fixtures/chain-v8.json`).

## Measured (`tests/unit/multiband.test.js`, at 44.1, 48 and 96 kHz)

| Check | Tolerance |
|---|---|
| Set gains against the curve in the editor, 30 Hz to 15 kHz | ±0.05 dB |
| Steady tone in the middle of a band against threshold and ratio, −40 to −6 dBFS | ±0.3 dB |
| An 8 kHz tone keeps its level while a 50 Hz tone is turned down by more than 19 dB | ±0.05 dB |
| Attack (63 % of the change), set to 50 ms | ±6 ms |
| Release, set to 200 ms | 200 to 240 ms, with the fall of the measured level |
| Moving or switching every control on a 100 Hz tone of −12 dBFS | no step above −60 dBFS |

Also checked: with nothing to do the samples are the input's; both channels always get the same gain; any block size gives the same samples; bad input stays finite; live equals offline within 10⁻⁶ in Chromium.

## Limits

- The shelves separate less sharply than the detectors: a band's gain reaches into its neighbours, half of it at the crossover.
- While the gains move, the phase around the crossovers moves too.
- Three bands, no solo of a band, and no separate settings for left and right.
- Attack times shorter than a wave of the band distort it.
- Not judged by listening, not checked on a Mac or in Safari.
