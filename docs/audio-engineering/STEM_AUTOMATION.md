# Per-stem Pan and Width automation (LAS-256)

Path unchanged: `source → own chain → trim → WIDTH → pan → gate → meter → bus`. Automation only replaces the constant value of Width and Pan with one that changes over time. The pan law, the protected low band and the master chain are untouched.

## Data

Each stem holds `automation: { pan, width, send, depth }` (`send` feeds the [stem delay](STEM_DELAY.md), `depth` the [stage depth](STEM_STAGE.md)); a lane is `{ enabled, points: [{ time, value, curve }] }`.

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

Project and stem-session files store the lanes and a `trackId` per strip. Both fields are additive (no version bump): older files load with automation off. An older studio ignores the fields and drops them on its next save. With identical WAVs on several strips, recall goes to the strip with the same `trackId` first, then by load order as before. The project file limit is now 32 MiB, which 24 stems with full lanes fit in.

## Evidence and limits

- `tests/unit/stem-automation.test.js`: the LAS-256 move (right 80 % at 35 s, left 80 % at 38 s, right 80 % at 41 s, centre at 44 s) beside a fixed stem; the turning frame at 44.1, 48 and 96 kHz with a processed chain and an offset (±1 frame); neutrality; mono fold-down; protected bass.
- `tests/unit/stem-automation-session.test.js`: which parameter events play, pause, the natural end and an edit schedule.
- `tests/e2e/stem-automation.spec.js`: live against offline at the three rates from the start and from the middle of a ramp, and through seek, pause/resume, an edit while playing and switching a lane off. Largest accepted difference 2·10⁻⁵ of full scale.
- These are signal checks in Chromium on Linux. They say nothing about how a move sounds. Safari/WebKit, Intel and Apple Silicon Macs: **not run**.

## Editor (LAS-257)

Stems dialog, **Automation**, below the strips. It edits the lane of one stem and one parameter; `src/AutomationEditor.jsx` draws, `src/automation-edit.js` holds the edits as pure functions.

| Mode | What it does |
| --- | --- |
| Manual | The slider decides. Points are kept, not played (this is the bypass). |
| Read | Points play. Drag a point to move it; drag the background to select a time range; double-click to add a point. |
| Draw | The drawn stroke replaces the lane where it was drawn. |
| Write | Armed. While the stems play, moving the **Record** control writes its move. |

- **Exact values:** time in ms steps, value in %, and linear or hold for the way to the next point. Everything the pointer does also works from the keyboard or the fields.
- **Range:** copy, paste, clear and Write act inside the selected range. An edit puts a point on each edge with the value the lane had there, so nothing outside changes (tested for ramps, holds and empty lanes).
- **Recording:** while the control moves, it replaces the lane in the sound at once (`session.touch`), but nothing is stored until it is let go. Times come from the session position on the audio clock. A still hand is recorded as a flat line, and points that a straight line already describes to within 1 % are left out. Seeking, stopping, leaving the armed range or switching stem ends the take.
- **Undo:** one step per finished edit or take, separate for every stem and lane and separate from the mixer's Undo. Ctrl/Cmd+Z inside the editor uses it. Switching modes is not a step. The history is not saved.
- **Limits:** only one lane is shown at a time. Up to 300 point handles are drawn; zoom in for more. Recording was tested with synthetic pointer and key input in Chromium, not with a person on a Mac.

## Auto Pan (LAS-258)

A repeated smooth move over one time range: start, seconds per cycle, repeats (halves allowed), depth, middle, first direction and phase. It is stored as `automation.autoPan` (`null` until used) and turned into the same straight segments as points, 32 per cycle, within 0.5 % of a sine.

- **Order:** inside its range Auto Pan replaces the pan points, and the points replace the slider. Nothing is ever added together. Outside the range the points or the slider apply exactly as before.
- **Edges:** the first and last 50 ms move between the outside value and the wave, so a wave that starts at the side does not click.
- **Phase** is a function of session time only: a seek, a pause or a reopened project finds the same place in the wave.
- **Convert to points** writes the same line as points and switches Auto Pan off, as one undo step. The two renders differ by less than 10⁻³ of full scale.
- Right – left – right in one pass: one cycle with phase 90°.
- It moves the sound and never repeats it; for echoes see [STEM_DELAY.md](STEM_DELAY.md).
