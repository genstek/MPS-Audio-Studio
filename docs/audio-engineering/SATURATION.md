# Saturation

Issue #56, item 6. Chain schema v7 (`saturation`), off by default. Code: `src/dsp/saturation.js`, run by `src/dsp/chain.js` live and in every export. Place: compressor, **saturation**, Space, limiter.

It rounds off loud sound with a smooth curve (tanh), which adds harmonics. Quiet sound keeps its level. It is a plain mathematical curve, not a model of any tape machine or device.

| Setting | Bounds | Default | Effect |
|---|---|---|---|
| `curve` | `symmetric`, `asymmetric` | symmetric | odd harmonics only, or odd and even |
| `driveDb` | 0–18 dB | 6 | how early the curve bends |
| `mix` | 0–100 % | 100 | how much of the added sound is used |
| `outputDb` | −12–18 dB | 0 | level afterwards |

More drive makes loud parts lower, not louder: the slope at rest is 1. `outputDb` brings them back.

## How it works

Only the difference between the curve and a straight line is computed at 4 × the sample rate, filtered with a linear-phase low-pass and brought back. The sound itself is only delayed to match. So 0 % mix gives the input exactly, mixing does not cancel anything, and the filters cannot colour quiet sound. A 5 Hz filter on the added part takes out the shift of the middle line that the asymmetric curve would make.

## Delay

54 samples at every sample rate, **the same on or off**. The chain's delay is therefore 131, 137 and 209 samples at 44.1, 48 and 96 kHz instead of 77, 83 and 155. Exports and stem renders take it out. Live playback starts about 1 ms later.

Because of this the oversampling is fixed. A choice would change the delay while playing.

## Older files

Schema v1 to v6 settings load with the saturation off. A version 6 file renders with the same samples as before (`tests/fixtures/chain-v6.json`).

## Measured (`tests/unit/saturation.test.js`, at 44.1, 48 and 96 kHz)

| Check | Tolerance |
|---|---|
| Harmonics 1 to 5 of a 1 kHz tone against the curve in the editor | ±0.05 dB |
| Moving or switching every control on a 100 Hz tone of −12 dBFS | no step above −60 dBFS |

Tones that were never played (aliases), up to 20 kHz, below a tone of −1 dBFS:

| Tone | Drive | Limit |
|---|---|---|
| 997 Hz | 18 dB | −65 dB |
| 5 kHz | 18 dB | −60 dB |
| 9 kHz | 12 dB | −60 dB |
| 15 kHz | 6 dB | −70 dB |

Also checked: any block size gives the same samples, both channels match, bad and very loud input stays finite, live equals offline within 10⁻⁶ in Chromium.

## Limits

- Loud high tones with high drive alias more: at 44.1 kHz a 9 kHz tone of −1 dBFS with 18 dB of drive leaves aliases at −41 dB, a 15 kHz tone −27 dB. At −12 dBFS the 9 kHz tone stays below −100 dB.
- Between 20 kHz and half the sample rate aliases are weaker only by the slope of the filter, and can reach −36 dB.
- Switched on, it took about 7 % of one core for a stereo track in the test container.
- No wow, flutter, noise, head bump or tape speed.
- Not judged by listening, not checked on a Mac or in Safari.
