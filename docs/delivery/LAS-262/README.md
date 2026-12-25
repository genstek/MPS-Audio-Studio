# LAS-262: release validation of the spatial mixer and automation (LAS-253)

**Result: not ready to release.** The browser measurements passed on an Apple Silicon Mac after one fix (see [Apple Silicon](#apple-silicon-2026-12-24)). The Mac app, an Intel iMac and listening are still open.

- **Application code tested:** `ee6ffc2c2aca0d5cf18be7046927e532f294b7cd` (LAS-261, the end of the stack #159 to #164). This change adds tests, a script and this folder, and no application code.
- **Environment:** Linux 6.18 x64 cloud container, Intel Xeon 2.10 GHz, 4 cores, 15.7 GiB, headless Chromium 156.0.8078.4. **Audio device: none.** All audio is synthetic.

## Passed

| Check | Evidence |
| --- | --- |
| 1, 16, 17, 23, 24 and 25 files, equal names, pairs of identical audio: load, recall of spatial settings, every export. Of 25 files, 24 load and the page says that one was skipped | `tests/e2e/release-validation.spec.js` |
| A session saved before automation, delay and depth opens neutral and renders the same | same file |
| 44.1, 48 and 96 kHz stems on one time line; cancel, render again; a bad file changes nothing | same file |
| Changing one of 24 stems leaves the other 23 bit-identical; putting it back gives the same master; sources are not written to | `tests/unit/release-validation.test.js` |
| The master is the sum of its strips; measurements are finite; automation, delay and depth keep their times after conversion to 96 kHz | same file |
| Mouse movement with 24 stems (LAS-230): a released control does not follow the mouse, playback goes on | same e2e file, Chromium only |

The unit file has 3 tests and the browser file 9; all passed. Automation timing, offsets, width, delay tails and preview/export parity are checked by the tests of LAS-256 to LAS-260.

**Full browser suite** on the tested commit, with other work running on the machine: 282 passed, 20 skipped, **8 failed**. The failures were time-dependent tests (one automation take, one headphone height test, five undo tests, one seek drag). Run again without the other work, all of them passed. The suite was not run a second time as a whole.

## Measured: 24 stereo stems, automation, delay and depth

`scripts/stem-session-check.js`; raw reports beside this file. Memory is the sum over all browser processes, so shared pages count more than once. 100 % processor is one core.

| Step | 48 kHz, 4:10: time | peak memory | processor | 96 kHz, 1:00: time | peak memory | processor |
| --- | --- | --- | --- | --- | --- | --- |
| Load | 19.0 s | 3185 MiB | 147 % | 6.5 s | 2166 MiB | 139 % |
| Recall | 0.5 s | 3183 MiB | 185 % | 0.3 s | 2205 MiB | 321 % |
| Play 10 s, mouse still | **8 underruns, 0.186 s** | 3320 MiB | 177 % | 0 underruns | 1797 MiB | 150 % |
| Play 10 s, mouse moving | 0 underruns | 3330 MiB | 168 % | 0 underruns | 1810 MiB | 125 % |
| 20 seeks | 1.9 s | 3333 MiB | 207 % | 1.1 s | 1804 MiB | 274 % |
| Cancel a render | 3.2 s | 4999 MiB | 220 % | 3.2 s | 3131 MiB | 222 % |
| Export the master alone | 228.4 s | 7270 MiB | 172 % | 100.6 s | 4218 MiB | 169 % |
| Export the master and every stem | 339.7 s | **11018 MiB** | 169 % | 152.5 s | 5737 MiB | 162 % |
| Reopen the saved session | 19.5 s | 8066 MiB | 144 % | 6.8 s | 4576 MiB | 147 % |

- Other work ran on the machine during parts of both runs, so times, processor use and underruns are upper estimates, not clean values. The underruns were not reproduced or explained.
- **96 kHz was measured for 1 minute, not 4:10.** The full length at 96 kHz is untested, and memory would be higher.
- "Reopen" ran in the same browser right after the exports, so its memory includes what they had not yet given back.

## Release risks

**R1. Memory of a long export: fixed after this measurement.** The worker held all decoded stems, all rendered strips and all finished files at once. On the Mac below this made the 96 kHz export of every stem fail, twice out of two runs, with `RangeError: Array buffer allocation failed`, while macOS itself had memory left. Now one stem at a time is read, rendered, checked and written. Same container and session as the table above, 48 kHz: 6136 MiB instead of 11018 for every stem, 4373 instead of 7270 for the master alone. A Mac with 8 GB is still untested.

**R2. Underruns while playing 24 stems.** Seen once in four playback steps, on a shared container without an audio device. Decide after the Mac runs.

## Untested

| Check | Status |
| --- | --- |
| Intel iMac, 24 stereo stems of 4:10 at 48 kHz | **UNTESTED** |
| Apple Silicon, the same | Browser measurement **passed**, see below. Steps 3 to 8 **UNTESTED** |
| 96 kHz at full length | **Passed** on Apple Silicon in Chromium, with the fix of R1. Intel **UNTESTED** |
| LAS-230 (#145), sound distortion on mouse movement in the Mac app | **UNTESTED natively.** The Chromium test does not close it. |
| Safari, the Mac app (WebKit), Firefox | **UNTESTED** for this list |
| Listening | **NOT DONE** |
| Headphone height | Recorded separately in `docs/audio-engineering/HEADPHONE_ELEVATION_STUDY.md`; no listening test yet |

## Apple Silicon, 2026-12-24

MacBook Pro (Mac15,7), M3 Pro, 12 cores, 36 GB, macOS 27.4, visible Chromium 156. 24 generated stereo stems of 4:10, 30 s of playback per step, one run each. "Before" is commit `6115054`, "after" is `07d91c0`. Peak memory in MiB over all browser processes, time in seconds.

| Step | 48 kHz before | 48 kHz after | 96 kHz before | 96 kHz after |
| --- | --- | --- | --- | --- |
| Playback, mouse still and moving | 0 underruns | 0 underruns | 0 underruns | 0 underruns |
| Export the master alone | 7534, 125 s | 5534, 125 s | 11684, 247 s | 7140, 246 s |
| Export the master and every stem | 9570, 177 s | 7471, 172 s | **failed** at 15618 | 8987, 341 s |
| Reopen | 7618, 3 s | 4630, 3 s | not reached | 4187, 9 s |

- The 96 kHz failure was repeated once on the old code to find its cause; the numbers of that run were nearly the same.
- In that repeated run the position advanced 28.27 s in 30.02 s of playback with the mouse moving, with 0 underruns reported. It was not seen in the other playback steps and is **not explained**.
- Unit tests on `6115054`: 967 passed, 3 skipped.
- The Mac app was not built: the machine has only the Command Line Tools, not Xcode.

## Steps for each Mac (Intel iMac, then Apple Silicon)

1. Note the macOS version, model, processor, memory, `git rev-parse HEAD`, output device and its sample rate.
2. Chrome measurement: `npm ci`, `npx playwright install chromium`, `npm run dev`. In a second terminal: `node scripts/stem-session-check.js --headed --play 60 --out mac-48k.json`. Repeat with `--rate 96000 --out mac-96k.json`. Close other programs first.
3. Mac app: build it with `bash scripts/apple/package-dev-macos.sh` and load 24 real stereo stems of about 4:10 at 48 kHz.
4. Play for a minute with the mouse still, then a minute while moving it over strips, Stage and timeline. **Listen for crackles or distortion (LAS-230)** and check that every control still reacts.
5. Drag pan, width, send and depth while playing; record one automation take; pause, seek, undo.
6. Export the master alone, then with every stem. Note time, peak memory in Activity Monitor and any warning. Cancel one export and start it again.
7. Save the session, quit, reopen, load the stems and the session; compare settings and a new export with the first one.
8. Load the exported master in another program: length, sample rate, clicks at automation points, delay tail at the end, mono fold-down.

### Results

| Machine, macOS, memory | Build | Device, rate | Step | Result |
| --- | --- | --- | --- | --- |
| MacBook Pro M3 Pro, macOS 27.4, 36 GB | `07d91c0` | not noted, 48 and 96 kHz | 1, 2 | Passed, table above |

### Listening notes

None yet.
