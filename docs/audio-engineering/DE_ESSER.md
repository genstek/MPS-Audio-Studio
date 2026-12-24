# De-esser

Issue #56, item 3. Chain schema v4 (`deEsser`), off by default. Code: `src/dsp/de-esser.js`, run by `src/dsp/chain.js` live and in every export. Place: EQ, **de-esser**, compressor, Space, limiter.

## How it works

1. A band-pass (gain 1 and no phase shift at its centre) picks the band around **Frequency** with the width **Q**.
2. Its level is averaged over 0.5 ms and read like the compressor's threshold: a sine of −20 dBFS peak in the band reads −20 dBFS. The louder channel counts.
3. Above the **Threshold** the gain moves to hold the band there, by no more than **Range**. **Attack** and **Release** are the times to 63 %.
4. **Split** subtracts the reduced part of the band from the signal, so it is a bell cut that opens and closes. **Wideband** turns down everything by the same amount.

Both channels get the same gain. There is no look-ahead and no latency. Below the threshold the samples pass unchanged.

| Setting | Bounds | Default |
|---|---|---|
| `mode` | split, wideband | split |
| `detectHz` | 2000–12000 Hz, at most 0.45 × the sample rate | 6500 |
| `detectQ` | 0.5–4 | 1 |
| `thresholdDb` | −60–0 dBFS | −30 |
| `rangeDb` | 0–24 dB | 6 |
| `attackMs` | 0.5–50 ms | 1 |
| `releaseMs` | 10–500 ms | 80 |

## Listen to the detector

It plays the band before the cut, on Processed, through the limiter. It is a switch of the running chain and not a setting. Files, presets, projects and exports have no field for it. Closing the editor ends it.

## Older files

Schema v1 to v3 settings load with the de-esser off. A version 3 file renders with the same levels as before (`tests/fixtures/chain-v3.json`).

## Measured (`tests/unit/de-esser.test.js`, 44.1, 48 and 96 kHz)

| Check | Tolerance |
|---|---|
| Steady tone at the centre: reduction 0, 6, 10 and 12 dB as set | ±0.5 dB |
| Split: a 200 Hz tone during a 12 dB cut at 6.5 kHz | ±0.1 dB |
| Split response from 1 to 15 kHz against the curve in the editor | ±0.05 dB |
| Attack 20 ms and release 100 ms | ±2 ms, ±5 ms |
| Moving or switching every control on a 100 Hz tone | no step above −60 dB |

Also checked: off and below the threshold is sample for sample exact, any block size gives the same samples, bad and very loud input stays finite, live equals offline within 10⁻⁶ in Chromium.

## Limits

- It cannot tell an S from a cymbal: anything loud in the band is turned down.
- The averaging adds about 0.5 ms to very short attacks.
- Not judged by listening, not checked on a Mac or in Safari.
