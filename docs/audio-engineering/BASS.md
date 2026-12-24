# Bass enhancement

Issue #56, item 7. Chain schema v8 (`bass`), off by default. Code: `src/dsp/bass.js`, run by `src/dsp/chain.js` live and in every export. Place: saturation, **bass**, Space, limiter. The choice of filters is recorded in [ADR-006](../ADR-006-low-end-and-multiband.md).

It adds the second and third harmonic of low notes. The ear follows a note from its harmonics, so a deep note can be followed on speakers that do not play it. After that the deepest part can be cut to win headroom.

| Setting | Bounds | Default | Effect |
|---|---|---|---|
| `frequency` | 40–160 Hz | 90 | notes below it get harmonics; above it the effect falls by 24 dB per octave |
| `amount` | 0–100 % | 30 | level of the harmonics; at 100 % the two together have the level of the note |
| `balance` | 0–100 % | 50 | 0 only the second harmonic, 100 only the third |
| `lowCutHz` | 0–80 Hz | 0 (off) | takes out the deepest part, 12 dB per octave, after the harmonics are made |

## How it works

The low end of the sum of both channels goes through two rows of all-pass filters whose outputs are a quarter of a wave apart. From these the double and triple angle of the wave follow directly, at a level that follows the note. Unlike a bent curve this gives the same share of harmonics to quiet and loud notes. They are added equally to both channels, on top of the untouched sound, without delay.

## Headroom

The harmonics raise the peaks, at 50 % by a few dB on a single deep note. The limiter holds its ceiling, but works more. In the test a 35 Hz tone with 50 % harmonics has a peak about 4 dB lower with the low cut at 60 Hz.

## Older files

Schema v1 to v7 settings load with the bass enhancement off. A version 7 file renders with the same samples as before (`tests/fixtures/chain-v7.json`).

## Measured (`tests/unit/bass.test.js`, at 44.1, 48 and 96 kHz)

| Check | Tolerance |
|---|---|
| Note, second and third harmonic against the graph in the editor, 30 to 200 Hz, at −6 and −40 dBFS | ±0.1 dB |
| Fourth to 29th harmonic of a 60 Hz tone at 100 % | below −55 dB |
| Harmonics of a 500 Hz tone with the range up to 100 Hz | below −60 dB |
| Moving or switching every control on a 60 Hz tone of −12 dBFS | no step above −60 dBFS |

Also checked: at 0 % without the low cut the samples are the input's; the difference between the channels never changes; any block size gives the same samples; bad input stays finite; live equals offline within 10⁻⁶ in Chromium.

## Limits

- Two notes at once also make tones between their harmonics, like every effect of this kind. Dense bass can sound rougher.
- A low end that is opposite in both channels gets no harmonics, because it cancels in the sum.
- The low cut turns the phase of the low end.
- Not judged by listening, on small speakers or otherwise; not checked on a Mac or in Safari.
