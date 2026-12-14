# Per-stem stereo width (LAS-128, slice 1)

Path: `source → own chain → trim → WIDTH → pan → mute/solo gate → meter → bus`. Off by default; one stage per stem; the master chain and the pan law are untouched.

## Maths (`src/dsp/stem-width.js`, shared by preview and export)

`M = (L+R)/2`, `S = (L−R)/2`. The stage adds `D` to L and subtracts it from R, so mid never changes:

| width | D | meaning |
| --- | --- | --- |
| < 1 | `(width−1)·S` | whole band narrows toward mono (0 = mono) |
| ≥ 1 | `(width−1)·HP(S)` | only above the crossover widens; bass gets no extra width |

`HP` is a 2nd-order Linkwitz–Riley highpass (one biquad, Q = 0.5): −6 dB at the crossover, 12 dB/oct below it. Crossover 60–400 Hz, default 150 Hz. Width 0–2, neutral 1.

Measured properties (asserted in `tests/unit/stem-width.test.js`): side gain ≤ `width` everywhere; at width 2 it dips at most ~1.2 dB below 1 in the transition band; at 40 Hz with a 150 Hz crossover widening is < 5 %. A 4th-order slope was tried and rejected: its −180° phase at the crossover cuts the side signal there. Trade-off: 12 dB/oct protects the deep bass well but not the octave just under the crossover, so raise the crossover for bass-heavy material.

Identity: stage off, or width 1, or a mono file → `D = 0` / stage skipped; output is bit-identical to a render without the field (tested). Settings are kept when the stage is switched off (bypass) and **Reset width** restores `off / 100 % / 150 Hz`. Old project and stem-session files without `width` load as off; no schema version bump (additive field, validated, out-of-range refused).

Live graph: `trim → splitter → S → (direct gain, highpass → gain) → delta → L, −delta → R → pan`, summed with the untouched dry path. Off = both gains 0.

## Measurements instead of percentages

Rendered stem files carry measured zero-lag L/R correlation, mono fold-down (level of `(L+R)/2` against the average channel power: 0 dB identical, −3 dB uncorrelated, −∞ dB anti-phase) and the same below the crossover. Warnings appear under the render table only past stated thresholds (correlation < −0.2, fold-down < −6 dB) and quote the measured values. Full multi-band analysis and timeline views are **deferred to LAS-173**; only one low band is measured here.

## Not in this slice

- Loudness compensation for width, per-stem undo/redo, project-level automation of width.
- Early reflections / depth send (return HPF, predelay, bypass, migration): separate slice. No global convolution is added.
- Live (real-time) correlation meters per stem.

## Evidence and limits

Signal tests only: they show the maths, the identity and the live/offline match, not how it sounds. Native Ventura/macOS packaging is unverified (this run is Linux). Ventura QA checklist for the native build: add a stereo and a mono stem; width off sounds identical to before; width 0 collapses a stereo pad to mono; width 200 % with a bass-heavy stem leaves the bass image unchanged; reset; save/reopen the project and recall the stem session; render and check the rendered file with an independent tool (e.g. `ffmpeg -i stem.wav -af astats` or any DAW's correlation meter) against the report.

## Original vs processed, and units (LAS-128 continuation)

- **Original** = the stem file's samples after its own chain and gain, i.e. the strip with width off. **Processed** = the same strip with the width stage on. Rendered `*-stem.wav` files and the report always describe the processed strip as sent to the bus (after pan); the source files are never modified.
- Units: width in % of the original side level (100 % = unchanged, 0 % = mono, 200 % = side doubled above the crossover); crossover in Hz; correlation is a unit-less coefficient (−1…+1); mono fold-down and side-to-mid are in dB. These are signal measurements, not loudness or listening judgements.
- Clipping: width can raise peaks. Nothing is normalised or limited; samples beyond full scale are clipped by the WAV encoder and counted in the report (`clippedSamples`).
- State owner: the audio engine's stem session (published through `src/stem-store.js`, LAS-45 Stage 2). The Stems dialog and project/session files read and write through it; no second copy of width state exists. Width is exposed in the layout A–D channel strip (slice 2, below) through the same store.
- Provenance: the project and stem-session files store `width` per stem; the render report carries per-file `stereo` measurements.

## Verification status

Synthetic signal tests (Vitest, Playwright live-vs-offline) only. No listening approval is claimed. Native Intel Ventura QA: NOT_RUN.

## Slice 2: channel-strip integration (LAS-128, issue #133)

- Each live stem strip in layouts A–D gets a **W** toggle and a **Width** knob (0–200 %, step 5, neutral 100 %). Both call `store.act('setWidth', id, patch)`, i.e. the same `session.setWidth` as the Stems dialog; no second state, no new DSP, so live/render parity, mono safety (stems where width does not apply show neither control), neutral identity and project/session persistence are exactly those of slice 1.
- The knob stays adjustable while the stage is off (its value reads `100% · Off`); turning it switches width on. Crossover and Reset stay in the Stems mixer. Strips without a live session (single loaded track) show no width control.
- Tests: `tests/unit/stem-store.test.js` (edit published as session state, neutral defaults), `tests/e2e/studio-layout.spec.js` (strip ↔ dialog round trip in layouts A–D). These are UI-state tests, not audio-fidelity evidence.

## Dependency boundaries: section-aware analysis (not implemented)

Section-aware width/depth (different settings per song section) depends on, and must not start before:

| Dependency | Needed for | Status |
| --- | --- | --- |
| LAS-173 timeline / multi-band analysis | section boundaries and per-band correlation over time | not in this slice |
| LAS-122 stereo-stage advice | proposing width/depth values (must respect intentional pan) | not in this slice |
| Project-level automation of width | time-varying width during live and render | not built; width is static per stem |

Until those exist, width stays a static per-stem setting and no advice is generated.

## Next DSP milestones (reported separately, not started)

1. **Depth**: early-reflection send per stem (predelay, return HPF, bypass, project/session migration, live/offline parity test, no global convolution).
2. Loudness compensation for width; per-stem undo/redo.
3. Live per-stem correlation meters.
4. Section-aware analysis and automation (blocked on the dependencies above).
