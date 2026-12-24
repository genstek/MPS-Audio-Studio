# Stage and depth (LAS-260)

Stems dialog, **Stage**, between the strips and the Automation editor. The stems are seen from above: left and right is the pan, front and back the depth, the bar the width.

## One state

The stage stores no positions. It reads and writes the pan, width and depth of the strip and its automation lanes, the same values the sliders, the timeline, the files and the export use.

| Action | What it changes |
| --- | --- |
| Drag, arrow keys, number fields | The settings of the selected stem, only in the direction moved. |
| Drag with **Record moves** on, while playing | The Pan and Depth lanes of that stem, from the audio clock, as in the editor's Write mode. After the take the lane goes back to what it was. |
| Drag of a direction that automation plays | Nothing. A message says why. |

- Points follow the automation while it plays (dashed ring), ten times a second.
- **Points on top of each other:** the selected one is dragged; a click without a move selects the next one of the pile. The list selects any stem by number and name, so equal file names stay apart.
- **Keyboard:** arrow keys move by 5 %, with Shift by 1 %. Ctrl/Cmd+Z on a point undoes.
- **Undo:** one step per drag, burst of keys, field or recorded move, for this dialog. A recorded move that was edited in the timeline since is undone there. The history is not saved.
- **Reset position** sets pan, width and depth of one stem to neutral and leaves its automation.

## Depth

Off by default. It adds early reflections beside the unchanged direct sound:

`trim → AMOUNT → pre-delay + 6 reflections per side → low cut, high cut → LEVEL → gate`

| Setting | Range | Default |
| --- | --- | --- |
| Depth (amount) | 0 (front) to 100 % (back) | 0 |
| Pre-delay | 0 to 60 ms | 8 ms |
| Reflection level | −30 to 0 dB | −4 dB |
| Low cut, high cut | 100 to 1,000 Hz, 1 to 16 kHz | 250 Hz, 7 kHz |

- The reflections are fixed taps 5 to 57 ms after the pre-delay, at different times left and right, without feedback. The low cut keeps the bass out of them.
- The direct sound keeps its pan and level, so a centred lead stays centred and the strip gets a little louder as it goes back. **Compare without depth** plays the stem without reflections, raised to the same average level (measured on the loudest 10 s of its file, without its chain). The echoes of its delay keep their level, and a change of the pan or of a Pan or Depth lane ends the comparison. This is for listening only: it is not saved and never exported.
- Depth, delay, pan and width do not feed each other. Mute, solo, seek, pause and the export tail work as for the [delay](STEM_DELAY.md); the tail is under 0.2 s.
- **Depth is not height.** Reflections make a sound seem further away, not higher.  A headphone experiment is described in [HEADPHONE_ELEVATION_STUDY.md](HEADPHONE_ELEVATION_STUDY.md).
- On clicks and single drums a high amount can be heard as separate echoes. Mono fold-down combs the reflections slightly; the render report warns when a rendered stem loses too much in mono.
- Saved per stem as `depth`, with a `depth` automation lane. Older files load with it off.

## Evidence and limits

- `tests/unit/stem-depth.test.js`: times, level, tail and filters at 44.1, 48 and 96 kHz; bass at least 20 dB down; bit-identical when off; centred lead, left guitar and wide backing; mono fold-down; automated depth; the last frame.
- `tests/unit/stem-automation-session.test.js`: the matched comparison.
- `tests/e2e/stem-delay.spec.js`: live against offline at the three rates, alone, with a delay and with a moving depth (largest accepted difference 5·10⁻⁵ of full scale).
- `tests/e2e/stereo-stage.spec.js`: pile, drag, keys, fields, undo, reset, WAV, recording, 24 stems of one name.
- Signal and UI checks in Chromium on Linux, not a listening review: whether the reflections sound like depth on real stems has **not** been judged by ear. Safari/WebKit, touch screens and Macs: **not run**.
