# LAS-254 — 24 simultaneous stems (12 + 12)

First delivery of LAS-253 (spatial mixer). Capacity only: no automation, no effects.

## What changed
- `MAX_STEMS` is **24** (`src/stem-session.js`), one limit for import, relink and recall. Mono or stereo files only; the per-file size cap is unchanged.
- `session.capacity()` returns `{ count, max, free }`. `engine.addStem` checks it **before** reading, hashing, decoding or creating nodes; the Stems dialog skips files beyond the free capacity without reading them, keeps accepted tracks, lists the skipped names, and shows "N of 24 stems". Remove a stem to add another.
- Follow-up: the dialog checks the capacity for each file, so one that fails to load leaves its place to the next. Selections made while another is loading are queued, and the alert lists every load failure as well as the skipped files.
- Recall (`matchStems`) is one-to-one: identical WAVs (same SHA-256) loaded several times stay separate strips and each saved entry claims one unclaimed loaded stem. Legacy session files (≤16 stems) load unchanged.
- Render worker: per-strip output names are made unique (`name-stem.wav`, then `name-stem-NN.wav`), and `stem-master.wav` is reserved, so repeated names cannot overwrite one another.
- Dialog keys no longer assume unique note text (duplicate-name React warning).

## Tests run (this environment, Linux)
- `npm run lint` — pass
- `npm run test:unit` — pass (new: `tests/unit/stem-capacity.test.js`, matching case in `stem-session-file.test.js`; 16→17, 23→24, 24→25, remove/re-add)
- `npm run build` — pass
- `npx playwright test tests/e2e/stems-24.spec.js tests/e2e/stems.spec.js tests/e2e/stem-render.spec.js tests/e2e/stem-width.spec.js` — pass (12 + 12 import, overflow skipped with report, remove/re-add)

## Not verified here (manual / native) — UNTESTED
UI tests do not prove audio fidelity. Each item below is untested on both Intel and Apple Silicon Macs until someone records a result:
1. 48 kHz stereo 4:10, 24 stems: play, pause, seek, resume; watch CPU (Activity Monitor) and memory during playback; then export the stem master and all strips and compare CPU/memory separately.
2. 96 kHz stress: 24 stems at 96 kHz, same checks; note any resource failure message and confirm the session is intact afterwards.
3. LAS-230 mouse/drag regression with 24 strips (faders, pan, seek, window drag).
4. Strip 24 independence (gain, pan, width, offset, mute, solo, meter) by ear/meter on a real device.
5. Layout accessibility of all 24 strips at each LayoutDock layout (not changed in this PR; not re-audited).

## Limitations
- Channel order/timing/sample-rate of a full 24-track render is covered by the existing render tests with fewer stems; a 24-stem audible render was not run here.
- Allocation reductions were not attempted in this PR.
