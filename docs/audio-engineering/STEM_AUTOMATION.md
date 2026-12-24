# Per-stem Pan and Width automation (LAS-256)

Path unchanged: `source → own chain → trim → WIDTH → pan → gate → meter → bus`. Automation only replaces the constant value of Width and Pan with one that changes over time. The pan law, the protected low band and the master chain are untouched.

## Data

Each stem holds `automation: { pan, width }`; a lane is `{ enabled, points: [{ time, value, curve }] }`.

- `time` is **session time in seconds**, not time inside the stem. Moving a stem's offset does not move its automation, and a sample-rate conversion cannot shift it.
- `value`: pan −1…+1, width 0…2 (1 = unchanged). `curve`: `linear` or `hold`, up to the next point.
- Points are in time order, at least 5 ms apart, at most 2,000 per lane. Anything else is refused with a reason and the previous automation stays.
- Before the first point the lane has the first value; after the last point, the last value.
- A `hold` moves during the last 5 ms before the next point, so a jump does not click and the next value is reached exactly at its time.

## Precedence

A lane that is on and has points **replaces** the static slider; the two are never added. Off, or empty, the static value applies and the strip is bit-identical to one without automation. **Width off bypasses the whole width stage, its automation included.** Mono files have no side signal, so width automation has no effect on them; pan automation does.

## One definition, two readers

`src/dsp/stem-automation.js` turns a lane into straight segments. Playback schedules those segments as `AudioParam` ramps on the audio clock (`src/stem-session.js`); export evaluates the same segments per frame (`src/dsp/stem-render.js`). The live schedule is late by the stem chain's latency, which the render removes.

Pause, stop, seek, an offset change, a removed stem and every edit cancel what was scheduled; playing again schedules from the current position, also in the middle of a ramp. When playback ends, lanes hold their place while the chain tails ring out instead of jumping to the start value.

## Files

Project and stem-session files store the lanes and a `trackId` per strip. Both fields are additive (no version bump): older files load with automation off. An older studio ignores the fields and drops them on its next save. With identical WAVs on several strips, recall goes to the strip with the same `trackId` first, then by load order as before. The project file limit is now 16 MiB, which 24 stems with full lanes fit in.

## Evidence and limits

- `tests/unit/stem-automation.test.js`: the LAS-256 move (right 80 % at 35 s, left 80 % at 38 s, right 80 % at 41 s, centre at 44 s) beside a fixed stem; the turning frame at 44.1, 48 and 96 kHz with a processed chain and an offset (±1 frame); neutrality; mono fold-down; protected bass.
- `tests/unit/stem-automation-session.test.js`: which parameter events play, pause, the natural end and an edit schedule.
- `tests/e2e/stem-automation.spec.js`: live against offline at the three rates from the start and from the middle of a ramp, and through seek, pause/resume, an edit while playing and switching a lane off. Largest accepted difference 2·10⁻⁵ of full scale.
- These are signal checks in Chromium on Linux. They say nothing about how a move sounds. Safari/WebKit, Intel and Apple Silicon Macs: **not run**.
- There is no editor yet (LAS-257). Automation arrives through a project or session file; the strip shows which lanes it has.
