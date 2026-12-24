# Headphone height: prototype, measurements and recommendation (LAS-261)

**Recommendation: no-go for a product feature now.** Keep the prototype as an experiment that is off by default and stays out of files and exports. Decide again after the listening test below, which **nobody has done yet**. If it passes, build it with our own HRTF set and code, not with the browser's panner.

## Why

1. **A matching export is not possible with the browser's panner.** The Web Audio standard asks for a set of head measurements but does not say which. Measured here, Chromium 156 and Firefox 157 differ for the same input: 128 frames in latency, and up to 5.5 dB in a third-octave band at 48 kHz (table below). One browser gives the same samples every time, so an export could only match the browser that made it.
2. **Height comes as a change of tone.** From 0° to 45° the panner changes third-octave bands by up to 14 dB relative to each other. In the normal stereo master this would be colouring.
3. **Listeners differ.** In [Wenzel et al. 1993](https://ntrs.nasa.gov/citations/19930067961), with heads other than the listener's own, front–back and up–down confusions were frequent and more so over headphones than from real sources. After resolving them, 12 of 16 listeners were about as accurate as with real sources. Those were noise bursts, not guitars or voices in a mix.
4. **Speakers cannot do it this way.** Nothing here gives height on ordinary speakers.

## The prototype

Stems dialog, Stage, **Headphone height (experiment)**. One stem at a time; its direct sound goes through a `PannerNode` with `panningModel: 'HRTF'` in place of its pan.

- Height −40° to 60°, separate from pan and depth. 100 % pan is placed 60° to the side.
- **Hear height / Hear stereo** switch between it and the untouched stereo path, matched in average level on the loudest 10 s of the file.
- Not saved, not exported, off after closing the dialog. Tests compare the session file and the rendered WAV byte for byte with it on and off.
- Known gaps: the stem plays about 6 ms late against the others, pan automation and width do not act on it, and the master meters show the experiment.

## Measured

Impulse responses in this container (Linux, 4 cores), `tests/e2e/headphone-height.spec.js`, Chromium 156:

| | 44.1 kHz | 48 kHz | 96 kHz |
| --- | --- | --- | --- |
| Latency (peak, straight ahead) | 6.8 ms | 6.4 ms | 6.3 ms |
| Time between the ears, 60° to the side | 0.50 ms | 0.50 ms | 0.51 ms |
| Tone spread straight ahead, 0°, 250 Hz to 16 kHz | 15.5 dB | 15.5 dB | 14.3 dB |
| Tone change 0° to 45° (spread) | 14.2 dB | 13.6 dB | 14.6 dB |
| Extra tone change in mono, 42° to the side, 45° up | 8.7 dB | 8.7 dB | 8.2 dB |
| Same samples on a second run | yes | yes | yes |

- **CPU:** 12 stereo stems of 4 s rendered in about 42 ms with HRTF and 20 ms with the normal pan. One run on this computer; it says nothing about a Mac.
- **Sample rate:** Chromium's set is recorded at 44.1 kHz with 256 samples per response and resampled to the playback rate ([source](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/platform/audio/hrtf_elevation.cc)). Its highest measured height depends on the direction, 45° to 90°.
- **Chromium 156 against Firefox 157**, largest third-octave difference after matching the level: 2.0 dB at 44.1 kHz and 5.5 dB at 48 kHz, Firefox 128 frames earlier. This was a one-off comparison outside the test suite. Safari/WebKit could not be started here: **not measured**.

## If it is built later

- One convolver of our own for playback and export, like the delay and the depth, with the latency removed. Then export matches at every rate.
- A set we may ship: [SADIE II](https://zenodo.org/records/12092466) (University of York) is under the Apache License 2.0 and comes as WAV at 44.1, 48 and 96 kHz and as SOFA. Its notice must ship with it; check the licence again at that time.
- A separate, clearly named headphone export. The normal stereo master stays free of it.

## Listening protocol

Needed: at least 8 listeners, closed or open headphones that are written down, no speakers, no equaliser or "spatial audio" in the system, a normal comfortable level that stays the same.

Material: one mono guitar and one backing vocal, 10 to 20 s each, dry, alone and within a mix.

1. Load the stem, pan it to 0 %, switch the experiment on. A helper operates; the listener does not see the screen.
2. For each stem, alone: 12 trials in an order drawn beforehand (dice or list): 4 × height 0°, 4 × 45°, 4 × −30°. Ask: "above, level or below?", "in front, behind or inside the head?", and "did the tone change?".
3. In the mix: 10 trials **Hear height** (45°) or **Hear stereo**, drawn beforehand. Ask: "is the stem higher than the rest?" and "which would you keep?" after hearing both.
4. Repeat step 2 with a second pair of headphones for at least 3 listeners.
5. Note any difference in loudness. If one version is named louder most of the time, the matching failed and the run does not count.

| Listener | Headphones | Browser, OS, rate | Stem | Trial | Set height | Heard height | Front / behind / inside | Tone changed | Kept |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| | | | | | | | | | |

**Go only if** at least 6 of 8 listeners name 8 or more of the 12 heights correctly for both stems (guessing gives 4; 8 or more happens by chance in about 2 % of runs), and at least 6 of 8 keep the height version in the mix. Otherwise no-go. Report every listener, not only the average.
