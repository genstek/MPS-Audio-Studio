# Dynamic EQ

Issue #56, item 1. Chain schema v5: every EQ band has `dynamic`, off by default. Code: `src/dsp/dynamic-band.js`, run by the EQ in `src/dsp/chain.js` live and in every export.

## How it works

1. In front of the band's own filter, the part of the signal around its frequency is picked out. For a bell this is a band-pass with the band's Q. For a shelf it is a first-order low-pass or high-pass.
2. The level of that part is averaged and compared with the **Threshold**. A sine of −30 dBFS peak in the band reads −30 dBFS. The averaging time is one period of the band's frequency (two for a low shelf), at least 0.5 ms.
3. Above the threshold that part gets extra gain, as many dB as the level is over the threshold, up to the **Range**. A negative range turns it down, a positive one turns it up.
4. **Attack** and **Release** are the times to 63 %.

The band's own Gain is added after this, so it does not move the threshold. A band hears what the bands with lower numbers have already done. High-pass and low-pass have no gain to move, so `dynamic` has no effect there. There is no look-ahead and no latency. Below the threshold the samples are those of the static band.

| Setting | Bounds | Default |
|---|---|---|
| `thresholdDb` | −60–0 dBFS | −30 |
| `rangeDb` | −18–18 dB | −6 |
| `attackMs` | 0.5–200 ms | 10 |
| `releaseMs` | 10–2000 ms | 150 |
| `stereo` | link, lr, ms | link |

**Stereo.** `link`: the louder channel moves both. `lr`: each channel moves by itself. `ms`: Mid and Side each move by themselves. Only the moving part follows this choice, the band's Gain always applies to left and right alike. With independent channels (not Link) every channel listens to itself.

A change of band type or stereo choice first lets the moving gain return to 0, so it makes no step.

## Curves in the editor

- Solid: the EQ at rest.
- Dotted: every dynamic band at its full range.
- Blue, while audio plays: the EQ at this moment, from the gains the running chain reports about 30 times a second. With `lr` it is the left channel, with `ms` it is Mid.

## Older files

A band without `dynamic` is a static band. Settings files leave `dynamic` out while it has the default values. That covers schema v1 to v4, EQ section presets, and anything that writes plain filters. A version 4 file renders with the same samples as before (`tests/fixtures/chain-v4.json`).

## Measured (`tests/unit/dynamic-eq.test.js`, 44.1, 48 and 96 kHz)

| Check | Tolerance |
|---|---|
| Steady tones at 60 Hz, 1 kHz and 8 kHz: 0, −6 and −12 dB as set | ±0.5 dB |
| Response of bell and shelves at full range against the curve in the editor | ±0.1 dB |
| Attack 40 ms and release 200 ms | ±10 % |
| Stereo choices | ±0.3 dB |
| Moving or switching every control on a 100 Hz tone | no step above −60 dB |

Also checked: any block size gives the same samples, bad and very loud input stays finite with 24 moving bands, live equals offline within 10⁻⁶ in Chromium.

## Limits

- No external detector: a band listens only to itself.
- Moving shelves are gentler (6 dB per octave) than the static ones, and Q does not change them.
- 24 moving bands in stereo at 48 kHz took about 35 % of one core offline in the test container, against 6 % with none.
- Not judged by listening, not checked on a Mac or in Safari.
