# Tone EQ

Issue #56, item 2. Chain schema v6 (`toneEq`), off by default. Code: `src/dsp/tone-eq.js`, run by `src/dsp/chain.js` live and in every export. Place: EQ, **tone EQ**, de-esser, compressor, Space, limiter.

It gives broad curves with few controls. It takes one idea from passive programme equalisers: a low boost and a low cut that overlap. It is an original design from the studio's own EQ filters, not a model of any device.

| Setting | Bounds | Default | Filter |
|---|---|---|---|
| `lowHz` | 20–200 Hz | 60 | |
| `lowBoostDb` | 0–12 dB | 0 | low shelf at `lowHz`, Q 0.5 |
| `lowCutDb` | 0–12 dB | 0 | low shelf at 3.2 × `lowHz`, Q 0.5 |
| `midHz` | 300–6000 Hz | 2000 | |
| `midDb` | −10–10 dB | 0 | bell, Q 0.6 |
| `airHz` | 4–16 kHz, at most 0.45 × the sample rate | 10000 | |
| `airDb` | 0–12 dB | 0 | high shelf, Q 0.5 |

With as much low boost as low cut, the lowest frequencies stay as they are and a dip remains above `lowHz`. With more boost than cut the bottom is lifted and the dip stays shallower.

Both channels get the same curve. No latency. Off, or with every gain at 0, the samples pass unchanged. Moves are smoothed over 20 ms, sample by sample.

## Older files

Schema v1 to v5 settings load with the tone EQ off. A version 5 file renders with the same samples as before (`tests/fixtures/chain-v5.json`).

## Measured (`tests/unit/tone-eq.test.js`)

| Check | Tolerance |
|---|---|
| Response at 44.1, 48 and 96 kHz against the curve in the editor, 20 Hz to 18 kHz | ±0.05 dB |
| Moving or switching every control on a 100 Hz tone of −12 dBFS | no step above −60 dBFS |

Also checked: any block size gives the same samples, both channels match, bad and very loud input stays finite, live equals offline within 10⁻⁶ in Chromium.

## Limits

- No saturation or transformer colour: the curves are linear.
- Not judged by listening, not checked on a Mac or in Safari.
