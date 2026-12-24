# Stem delay with an automated send (LAS-259)

An echo send per stem, off by default. The stem's own sound is not changed: `trim → width → pan → gate` stays as it was, and the echoes join at the gate.

`source → own chain → trim → SEND → delay → echo level → gate → meter → bus`

## Settings

| Setting | Range | Meaning |
| --- | --- | --- |
| Echoes | ping-pong, stereo | Ping-pong: the sides are summed to mono and the echo changes side each time. Stereo: each side repeats on its own side. A mono file feeds both. |
| First echo | left, right | Side of the first ping-pong echo. |
| Left, right | 1 to 1,500 ms | Time of each side. In ping-pong the time of the side that sounds next. |
| Feedback | 0 to 80 % | Each repeat against the one before. The bound keeps every setting decaying. |
| Low cut, high cut | 20 to 1,000 Hz, 1 to 20 kHz | Filters on the echoes, once, not on every repeat. |
| Echo level | −40 to 0 dB | Level of the echoes only. |
| Send | 0 to 100 % | How much of the stem feeds the delay: a constant, or the `send` automation lane. |

The `send` lane has the same points, modes, undo and files as Pan and Width ([STEM_AUTOMATION.md](STEM_AUTOMATION.md)). **Send only the time range** opens it for the selected phrase and closes it around it, with 20 ms edges. Echoes that have started ring on after the send closes.

The delay works on the whole file. If a file holds several voices, they all echo; it cannot pick one out.

## Policies

- **Mute and solo** act after the echoes are added, so a muted stem has no echoes either. The stem meter shows them.
- **The stem's pan** places the direct sound only. The echoes have their own sides.
- **Seek, pause, stop and a new start** fade the echoes in 10 ms and clear the delay, so nothing of the old place is heard in the new one. After the natural end they ring out, until Stop or a move of the position.
- **Export** gets longer by the time the echoes need to fall by 60 dB (under 50 s for every allowed setting), counted from the end of each audible stem and of the Space reverb in its chain, which echoes too. All files of one render have the same length. The render report says how much was added. Without a delay the length and every sample stay as before.
- **Changing** a time, a mode, the feedback or a filter while playing fades the delay out and in, 5 ms each. Both the output and what is stored fade, so no seam comes back with the repeats.
- Settings are saved in project and stem-session files as `delay` per stem. Older files load with the delay off. An older studio drops the field on its next save.
- If the delay cannot start in the browser, it stays off and the editor says so.

## Evidence and limits

- `tests/unit/stem-delay.test.js`: impulse timing (±1 frame), side and decay at 44.1, 48 and 96 kHz; the longest and strongest setting below −60 dB inside its tail; finite output for non-finite input; no step on a changed setting; bit-identical when off; echo of the very last frame; mono fold-down of ping-pong.
- `tests/unit/stem-automation-session.test.js`: when the live delay is made and cleared, and its failure.
- `tests/e2e/stem-delay.spec.js`: live against offline at the three rates, past the end of the stems, with a constant and an automated send (largest accepted difference 5·10⁻⁵ of full scale); silence after a seek and a pause; the editor, the saved WAVs and recall.
- In **stereo** mode with different times, and with stereo material, echoes can partly cancel in mono like any stereo signal. Check the mono fold-down of the master.
- Signal checks in Chromium on Linux, not a listening review. Safari/WebKit, Intel and Apple Silicon Macs: **not run**.
