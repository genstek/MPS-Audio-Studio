// Contextual help (LAS-70), maintained in one place. Each entry belongs to one control:
//   id      → stable key used by the ⓘ icon next to the control and by the help view anchor
//   name    → the exact control/function name shown in the popover (and "Help for <name>")
//   short   → one or two plain sentences: what it does and when to use it
//   long    → the detailed help shown in the in-app Help view at #help-<id>
//   section → the Help view chapter
// Texts describe what is implemented now; unavailable functions say so.
export const HELP_SECTIONS = [
  ['project', 'Project'],
  ['transport', 'Transport and player'],
  ['tracks', 'Tracks and import'],
  ['master', 'Master and output'],
  ['mixer', 'Mixer and editor windows'],
  ['eq', 'EQ'],
  ['dynamics', 'Dynamics (compressor)'],
  ['deesser', 'De-esser'],
  ['tone', 'Tone (broad EQ)'],
  ['saturation', 'Saturation'],
  ['bass', 'Bass'],
  ['multiband', 'Multiband'],
  ['limiter', 'Limiter'],
  ['space', 'Space (reverb)'],
  ['presets', 'Presets and settings files'],
  ['export', 'Export'],
  ['dialogs', 'Other dialogs'],
];

const entries = [
  // Project
  ['project.new', 'project', 'New project', 'Starts a new, named project with no audio and default processing. If the session has work in it you are asked to save, discard or cancel first.', 'New project opens a dialog for the project name (required). Creating it removes the track and stems from the session (your files are never changed), resets processing to the defaults, closes the editors and sets Processed listening. Master Level is kept because it is your listening volume. If the current session has a track, stems or unsaved changes, you choose Save, Discard or Cancel first.'],
  ['project.menu', 'project', 'Project menu', 'Open, Save and Save As for the whole project (Ctrl/⌘ O, Ctrl/⌘ S, Shift+Ctrl/⌘ S).', 'A project file (.mps-project.json) keeps every setting — all processors, stems and their strips, Processed/Original and the editor window layout — and the identity of each audio file (name, size, SHA-256), not the audio itself. Opening a project restores the settings and asks you to relink each audio file; a different file is refused. In Chrome the first Save asks where to save and later Saves update that file; Save As writes an independent copy. In browsers without file access (Safari, Firefox) Save downloads a new file. Playback never starts when a project opens.'],
  ['project.album', 'project', 'Album', 'Puts several WAV files in an order with pauses and fades, and exports them all.', 'Open it with Album… in the Project menu. Add WAVs, move them with the arrow buttons, set start, end, fades and the pause before each track, and type titles. Export gives one WAV per track or one continuous WAV with a cue sheet, through the current master chain; a track can also skip the chain. Tracks cannot overlap, and the transitions cannot be heard before the export. Save album keeps the list and recognizes the files later by their content.'],
  ['project.status', 'project', 'Project status', 'Shows whether the project has unsaved changes, is saving, was saved, or failed to save.', '"Unsaved changes" means the session differs from what was last saved or opened. It clears only after a save has been written; changes made while a save runs stay unsaved. "Save failed" keeps your session as it is. "Audio files missing — Relink…" means an opened project still needs its audio files.'],
  // Transport
  ['transport.play', 'Play', 'Starts playback from the current position.', 'Play starts the track from the playhead. Pressing it at the very end starts again from the beginning. While the reference comparison or stems play, single-track playback stops first.'],
  ['transport.pause', 'Pause', 'Pauses and keeps the position; press again to resume.', 'Pause is a toggle: while playing it pauses at the current position, while paused it resumes from there. Reverb tails ring out after pausing.'],
  ['transport.stop', 'Stop', 'Stops playback and returns to the start.', 'Stop ends playback and puts the playhead back at 0:00. A reverb tail rings out naturally.'],
  ['transport.rewind', 'Rewind', 'Moves the playhead back 5 seconds; hold to keep going (25 s per second).', 'A click (or Enter/Space) moves back 5 seconds. Holding the button repeats every 200 ms after 0.4 s. It stops at 0:00. It is navigation, not reverse playback; while playing, audio continues from the new place.'],
  ['transport.forward', 'Fast forward', 'Moves the playhead forward 5 seconds; hold to keep going (25 s per second).', 'A click moves forward 5 seconds; holding repeats every 200 ms after 0.4 s. At the end of the track playback ends as it does naturally.'],
  ['transport.timeline', 'Timeline', 'Shows and sets the playback position; drag it or use the arrow keys.', 'Drag the handle and release to jump there. With the keyboard: ←/→ 1 s, Page Down/Up 10 s, Home start, End end. The ruler shows minutes and seconds. Seeking keeps Playing or Paused as it was.'],
  ['transport.meters', 'Output level meters', 'Left and right level of what you hear (after Master Level), with peak hold and a clip light.', 'Bars show RMS level; the white line is the sample peak, held 1.5 s. Units are dBFS (0 = digital full scale). The meters read the output after the Original/Processed switch, loudness matching and Master Level.'],
  ['transport.clip', 'Clip indicator', 'Lights when a sample at or above 0 dBFS reached the output; click to reset.', 'Clipping at the output usually means the Original path or a high Master Level is too loud for the device. It stays lit until you click it. Exports have their own clipping report.'],
  ['transport.needles', 'Needle meters', 'Left/right RMS level with VU-like movement (about 300 ms), on a dBFS scale.', 'The needles show RMS of the last 46 ms smoothed so a step settles in about 300 ms, like a VU meter. The scale is dBFS (−40 to 0), not calibrated VU units. They measure what you hear.'],
  ['transport.spectrum', 'Output spectrum', 'The frequency content of what you hear, from 20 Hz to 20 kHz.', 'A live spectrum (4096-point FFT) of the output after Master Level. When nothing plays it shows no signal; nothing is simulated.'],
  // Tracks
  ['tracks.import', 'Import or replace WAV', 'Loads a WAV file (up to 250 MiB) from this device; it is not uploaded.', 'Choose a WAV of up to 250 MiB (262,144,000 bytes). The file is decoded in the browser and never changed. A replacement keeps the current track until the new one has loaded; larger files need more memory (about 7 GB of browser memory for 250 MiB while matching and exporting).'],
  ['tracks.remove', 'Remove track', 'Takes the track out of the session; the file on your device is not touched.', 'Removing stops playback, clears the reverb tail and leaves the processing settings as they are.'],
  ['tracks.analyze', 'Analyze', 'Measures loudness, peaks, spectrum and stereo of the imported file.', 'The analysis runs on this device in the background and reads the original file only.'],
  ['tracks.convert', 'Convert / Resample', 'Converts the track to 44.1 / 48 / 88.2 / 96 kHz and 16 or 24-bit as a new WAV; the source is not changed.', 'Shows the file\'s real format and the predicted result first. The conversion is band-limited and anti-aliased, keeps pitch and length, and does not apply the mastering chain. Upsampling adds no detail.'],
  ['tracks.compare', 'Compare with a reference', 'Compares your mix with a reference track and can propose settings.', 'Choose a reference (a saved profile or a WAV on this device) and sections; the studio measures both and can play them level-matched. Proposals are shown before anything is applied.'],
  // Master
  ['master.listen', 'Listen to (Processed / Original)', 'Switches between the processed and the original sound without changing the position.', 'Both versions always run in step; the switch only changes which one you hear (a 20 ms crossfade). With Match loudness on, the louder version is turned down while comparing.'],
  ['master.match', 'Match loudness', 'Plays the louder version quieter so the comparison is fair.', 'The integrated loudness (ITU-R BS.1770) of both versions is measured and the louder one is turned down by the difference while comparing; nothing is turned up.'],
  ['master.level', 'Master level', 'Your listening volume, from mute to 0 dB. It is not part of the exported WAV.', 'Master Level changes what you hear and the output meters for the track and the stems, after the Original/Processed switch. Keyboard: arrows 0.5 dB, Page Up/Down 6 dB, Home mute, End 0 dB; double-click or "0 dB" resets. It is remembered in this browser, not saved in projects or exports.'],
  ['master.export', 'Export WAV', 'Export the track or the current stem mix as one WAV. Save stem session stores settings separately.', 'Choose Stem mix when a track and stems are both loaded. The stereo mix uses the highest stem sample rate and includes the strip settings and master chain. Master Level only affects listening. For a single track you can include or cut the Space tail. Choose 24-bit or 16-bit with dither. Your source files stay unchanged.'],
  // Mixer
  ['mixer.undo', 'Undo / Redo', 'Steps back or forward through processing changes (Ctrl/⌘ Z, Shift+Ctrl/⌘ Z).', 'One history for the whole chain: Undo in any editor undoes the newest change, whichever editor it was made in. A drag or a held key is one step; up to 100 steps. Point at a button to see which module its next step belongs to.'],
  ['mixer.reset-layout', 'Reset window layout', 'Puts every editor window back to its first place.', 'Editors can be moved by their title bar and stay where you put them. Reset window layout returns them to their first places; it changes no settings.'],
  ['mixer.settings', 'Settings', 'Snapshots, whole-chain settings files and your account presets.', 'Settings… keeps session snapshots, downloads and loads whole-chain settings files (mps-chain) and, when signed in, your presets. These change every module; section presets in each editor change one module.'],
  ['mixer.stems', 'Stems', 'Plays several stems together through the master chain, each on its own strip.', 'Add stem WAVs (each up to 250 MiB); set gain, pan, mute, solo, offset and a chain per stem; place stems left to right and front to back on the Stage; draw or record moves under Automation; render a stem master.'],
  ['mixer.eq', 'EQ module', '24-band parametric EQ per channel; opens the EQ editor.', 'The card shows the configured response even when nothing plays; "edited" means it differs from the defaults.'],
  ['mixer.dynamics', 'Dynamics module', 'Compressor; opens the Dynamics editor.', 'The card shows the configured transfer curve and the live gain reduction while playing.'],
  ['mixer.limiter', 'Limiter module', 'True-peak limiter; opens the Limiter editor.', 'The card shows the ceiling curve and the live gain reduction while playing.'],
  ['mixer.space', 'Space module', 'Stereo reverb; opens the Space editor.', 'The card shows the configured decay: pre-delay, the decay line, the faster high-frequency fall and the dry/wet balance.'],
  ['mixer.deesser', 'De-esser module', 'Turns down harsh S sounds; opens the De-esser editor.', 'The card shows the cut at full range from 1 to 20 kHz and the live gain reduction while playing.'],
  ['mixer.tone', 'Tone module', 'Broad lows, mids and air with few controls; opens the Tone editor.', 'The card shows the configured response from 20 Hz to 20 kHz.'],
  ['mixer.saturation', 'Saturation module', 'Adds harmonics to loud sound; opens the Saturation editor.', 'The card shows the configured curve: a sample going in and coming out.'],
  ['mixer.bass', 'Bass module', 'Adds harmonics of the low end; opens the Bass editor.', 'The card shows the level of the harmonics by the frequency of their note, and the low cut.'],
  ['mixer.multiband', 'Multiband module', 'Compresses low, mid and high on their own; opens the Multiband editor.', 'The card shows how far each band turns down a steady sound at 0 dBFS, and the largest gain reduction.'],
  ['mixer.window', 'Move window', 'Drag the title bar to move the editor; with the keyboard use the arrow keys here (Home resets).', 'Arrow keys move 16 px, Shift+arrow 64 px, Home puts the window back. Windows stay inside the browser window and keep their place when closed and reopened.'],
  // EQ
  ['eq.channels', 'EQ edit mode (Link / Left / Right)', 'Link edits both channels together; Left or Right edits one channel.', 'In Link mode every change applies to the same band of both channels. Choosing Left or Right switches to independent channels starting from the linked settings.'],
  ['eq.on', 'EQ on', 'Switches the whole EQ on or off (bypass).', 'Bypass fades over 20 ms; the band settings are kept.'],
  ['eq.curve', 'EQ curve', 'Drag a point to change a band; double-click to add one; the shaded area is the live spectrum.', 'Points show enabled bands. Keyboard on a point: ←/→ frequency, ↑/↓ gain (Shift for bigger steps), Page Up/Down Q, Delete switches the band off.'],
  ['eq.bands', 'Band selector', 'Chooses which of the 24 bands the fields below edit.', 'Bands that are on are outlined in green.'],
  ['eq.band-on', 'Band on', 'Switches the selected band on or off.', 'A band that is off has no effect.'],
  ['eq.type', 'Band type', 'Bell, low/high shelf or low/high-pass for the selected band.', 'Bell and shelves use Gain; pass filters remove frequencies below (high-pass) or above (low-pass) the frequency.'],
  ['eq.frequency', 'Frequency', 'The centre or corner frequency of the band, 20 Hz–20 kHz.', 'The slider is logarithmic. Frequencies above 0.45 × the sample rate run at that limit.'],
  ['eq.gain', 'Gain', 'Boost or cut of the band in dB (±18 dB).', 'Positive values boost, negative values cut. Not used by pass filters.'],
  ['eq.q', 'Q', 'Width of the band: higher Q is narrower.', 'Q from 0.2 (very wide) to 12 (very narrow).'],
  ['eq.dynamic', 'Dynamic', 'Lets the band move with the sound: above the threshold it gets extra gain, up to the range.', 'For bells and shelves. The band listens to its own part of the signal, before its own Gain. Below the threshold it is the same static band. Bells use the band\'s Q; moving shelves are gentle (6 dB per octave).'],
  ['eq.dynamic-stereo', 'Dynamic: stereo', 'Whether both channels move together, each by itself, or Mid and Side each by itself.', 'Only the moving part follows this choice; Gain always applies to left and right alike. With separate Left and Right bands (not Link) each channel always listens to itself.'],
  ['eq.dynamic-threshold', 'Dynamic: threshold', 'The level of the band above which it starts to move.', 'In dBFS, read like the compressor\'s threshold: a steady tone at the band\'s frequency with a peak of −30 dBFS reads −30.'],
  ['eq.dynamic-range', 'Dynamic: range', 'The most the band adds to its gain: negative turns it down, positive turns it up.', 'The gain moves as far as the level is over the threshold, and stops at the range.'],
  ['eq.dynamic-attack', 'Dynamic: attack', 'How fast the band moves once the level is above the threshold.', 'Time to 63 % of the way. Measuring a low frequency takes about one period more (10 ms at 100 Hz).'],
  ['eq.dynamic-release', 'Dynamic: release', 'How fast the band goes back when the level falls.', 'Time to 63 % of the way back.'],
  // Dynamics
  ['dynamics.on', 'Compressor on', 'Switches the compressor on or off (bypass).', 'Bypass crossfades over 20 ms; the detector keeps running so it starts settled.'],
  ['dynamics.mode', 'Mode', 'How the gain reduction moves: Transparent, Opto, FET or Bus.', 'All modes reach the same reduction on a steady centred sound; they differ in attack, release and stereo linking. The names describe behaviour, not models of hardware.'],
  ['dynamics.detector', 'Detector', 'Peak follows every peak; RMS (10 ms) follows the average level.', 'RMS is smoother for program material; Peak reacts to short transients.'],
  ['dynamics.threshold', 'Threshold', 'Level (dBFS) above which the compressor reduces gain.', 'Lower thresholds compress more of the signal. The transfer curve marks it.'],
  ['dynamics.ratio', 'Ratio', 'How strongly levels above the threshold are reduced (e.g. 4:1).', 'At 4:1, 4 dB over the threshold comes out 1 dB over. 1:1 is no compression.'],
  ['dynamics.attack', 'Attack', 'How fast gain reduction starts (ms).', 'Short attacks catch transients; longer attacks let them through.'],
  ['dynamics.release', 'Release', 'How fast gain reduction recovers (ms).', 'Short releases can pump; long releases sound smoother.'],
  ['dynamics.knee', 'Knee', 'Width of the soft transition around the threshold (dB).', '0 dB is a hard knee; wider knees start compressing gently.'],
  ['dynamics.makeup', 'Makeup gain', 'Gain added after compression (dB).', 'Use it to bring the level back up; the limiter still holds the ceiling.'],
  ['dynamics.sidechain', 'Detector high-pass', 'Keeps low frequencies from triggering the compressor (Hz); 0 is off.', 'Only the detector is filtered (12 dB per octave), never the sound. Raise it when the kick or bass makes the whole mix duck.'],
  // De-esser
  ['deesser.on', 'De-esser on', 'Switches the de-esser on or off; off by default.', 'It works after the EQ and before the compressor. Switching fades over 20 ms.'],
  ['deesser.mode', 'Mode', 'Split turns down only the band; Wideband turns down everything while the band is loud.', 'Split leaves the rest of the music alone. Wideband keeps the balance of a single voice.'],
  ['deesser.listen', 'Listen to the detector', 'Plays only the band the de-esser reacts to, to find the frequency.', 'You hear it on Processed only. It is not a setting: closing the window ends it, and exports never contain it.'],
  ['deesser.frequency', 'Frequency', 'Centre of the band it listens to and turns down, 2–12 kHz.', 'S sounds are often between 5 and 9 kHz. Listen to the detector while you move it.'],
  ['deesser.q', 'Q', 'Width of the band: higher Q is narrower.', 'Q from 0.5 (wide) to 4 (narrow).'],
  ['deesser.threshold', 'Threshold', 'Level of the band (dBFS) above which it is turned down.', 'Set it so that the meter moves on S sounds only.'],
  ['deesser.range', 'Range', 'The most it ever takes away (dB).', 'A small range keeps loud S sounds from turning into a lisp.'],
  ['deesser.attack', 'Attack', 'How fast the cut starts (ms).', 'Short attacks catch the start of the S.'],
  ['deesser.release', 'Release', 'How fast the cut lets go (ms).', 'Long releases also dull what follows the S.'],
  // Saturation
  ['saturation.on', 'Saturation on', 'Switches the saturation on or off; off by default.', 'It works after the compressor and before Space. Switching fades over 20 ms.'],
  ['saturation.curve', 'Curve', 'Which harmonics are added.', 'Symmetric adds odd harmonics only. Asymmetric bends one half of the wave more, which adds even ones too.'],
  ['saturation.drive', 'Drive', 'How early the curve bends (dB).', 'Quiet sound keeps its level. More drive reaches further down, adds more harmonics and makes loud parts lower.'],
  ['saturation.mix', 'Mix', 'How much of the added sound is used, 0–100 %.', 'At 0 % the sound passes as it came. The delay is matched, so mixing does not cancel anything.'],
  ['saturation.output', 'Output', 'Level after the saturation (dB).', 'Use it to compare at the same loudness: louder often sounds better only because it is louder.'],
  // Multiband
  ['multiband.on', 'Multiband on', 'Switches the multiband compressor on or off; off by default.', 'It works after the de-esser and before the compressor. Switching fades over 20 ms. It adds no delay.'],
  ['multiband.low-crossover', 'Low to mid', 'Where the low band ends and the mid band begins, 60–500 Hz.', 'The gains pass into each other around it, by 12 dB per octave.'],
  ['multiband.high-crossover', 'Mid to high', 'Where the mid band ends and the high band begins, 1–10 kHz.', 'The gains pass into each other around it, by 12 dB per octave.'],
  ['multiband.band', 'Band', 'Which band the controls below belong to.', 'All three bands work at the same time; this only chooses what you edit.'],
  ['multiband.threshold', 'Threshold', 'Level of the band above which it is turned down (dBFS).', 'It compares the level of this band alone, not of the whole sound. The start is soft, over 6 dB.'],
  ['multiband.ratio', 'Ratio', 'How strongly the band is held above the threshold; 1 is off.', 'At 3:1, 3 dB more in gives 1 dB more out. A band is turned down by at most 24 dB.'],
  ['multiband.attack', 'Attack', 'How fast the band is turned down (ms).', 'The low band needs longer times: a time near the length of one wave distorts it.'],
  ['multiband.release', 'Release', 'How fast the band comes back (ms).', 'Too short a time pumps or distorts, too long a time holds the band down after a peak.'],
  ['multiband.gain', 'Gain', 'Level of the band after compression (dB).', 'It also works while the band is not compressed, like a broad tone control.'],
  // Bass
  ['bass.on', 'Bass on', 'Switches the bass enhancement on or off; off by default.', 'It works after the saturation and before Space. Switching fades over 20 ms. It adds no delay.'],
  ['bass.frequency', 'Up to', 'Notes below this frequency get harmonics, 40–160 Hz.', 'Above it the effect falls by 24 dB per octave. Set it just above the lowest notes that small speakers lose.'],
  ['bass.amount', 'Harmonics', 'How loud the added harmonics are, 0–100 %.', 'At 100 % they are together as loud as the note itself. They follow the level of the note and raise the peaks, so watch the limiter.'],
  ['bass.balance', 'Second to third', 'Which harmonic is added: 0 % only the second, 100 % only the third.', 'The second is an octave above the note. The third lies higher, where small speakers play better.'],
  ['bass.low-cut', 'Low cut', 'Takes out the deepest part after the harmonics are made (Hz); 0 is off.', 'This wins headroom, and the harmonics still tell the note. It falls by 12 dB per octave and shifts the phase of the low end like any such filter.'],
  // Tone EQ
  ['tone.on', 'Tone on', 'Switches the tone EQ on or off; off by default.', 'It works after the EQ and before the de-esser. Switching fades over 20 ms.'],
  ['tone.low-frequency', 'Low frequency', 'Where the low boost and the low cut work, 20–200 Hz.', 'The cut reaches about three times higher than the boost.'],
  ['tone.low-boost', 'Low boost', 'Lifts the lowest notes, broadly (dB).', 'Use it with Low cut to lift the bottom and clear the range just above it.'],
  ['tone.low-cut', 'Low cut', 'Turns down the lows, reaching higher than the boost (dB).', 'With as much boost as cut, the lowest notes stay as they are and a dip remains above them.'],
  ['tone.mid-frequency', 'Mid frequency', 'Centre of the wide mid curve, 300 Hz–6 kHz.', 'Voices and guitars gain presence around 2–4 kHz.'],
  ['tone.mid', 'Mid', 'Boosts or cuts the mids with a wide curve (dB).', 'Positive values bring voices forward, negative values soften them.'],
  ['tone.air-frequency', 'Air frequency', 'Where the high lift starts, 4–16 kHz.', 'At low sample rates it runs at no more than 0.45 × the sample rate.'],
  ['tone.air', 'Air', 'Lifts the highest frequencies, broadly (dB).', 'It also lifts noise and S sounds; the de-esser comes after it.'],
  // Limiter
  ['limiter.on', 'Limiter on', 'Switches the true-peak limiter on or off.', 'With the limiter off, peaks above 0 dBFS can clip in the export.'],
  ['limiter.ceiling', 'Limiter ceiling', 'Limits peaks above the chosen ceiling (dBTP). Excessive limiting can reduce dynamics.', 'The limiter keeps true peaks (between samples, 8× detection) at or below the ceiling. −1.0 dBTP suits most streaming services; a lower ceiling adds headroom. It looks ahead 1.5 ms, so the output is slightly delayed and the original is delayed by the same amount for comparison.'],
  ['limiter.input', 'Input gain', 'Raises the level into the limiter (dB) to make the result louder.', 'More input gain means more limiting. Watch the gain-reduction meter.'],
  ['limiter.release', 'Release', 'How fast the limiter recovers after a peak (ms).', 'Short releases are louder but can distort; longer releases are cleaner.'],
  // Space
  ['space.on', 'Space on', 'Switches the reverb on or off; off by default.', 'Switching on starts from silence; switching off fades the reverb out in 20 ms. Space sits after the compressor and before the limiter.'],
  ['space.preset', 'Space preset', 'Room, Hall or Plate starting points of the same reverb.', 'Presets set mix, pre-delay, decay and damping together. They are not models of real rooms or plates. Editing a value shows "Custom".'],
  ['space.mix', 'Mix (wet)', 'How much reverb is heard (0 % dry … 100 % reverb only).', 'For mastering, small amounts (5–20 %) are usual.'],
  ['space.predelay', 'Pre-delay', 'Gap between the sound and the start of the reverb (ms).', 'Longer pre-delay keeps the dry sound clear in front of the reverb.'],
  ['space.decay', 'Decay (RT60)', 'Time for the reverb to fall by 60 dB at low frequencies (s).', 'Short decays sound like a room, long decays like a hall.'],
  ['space.damping', 'Damping', 'How much faster high frequencies fade than low ones.', 'More damping gives a darker, softer tail.'],
  // Presets
  ['presets.section', 'Section presets', 'Save or load this module\'s settings only; loading is one undo step.', 'A section preset (.mps-module.json) contains one module. Loading it changes only that module; a preset for another module, a whole-chain file or a project is refused. Projects and whole-chain settings are saved elsewhere.'],
  // Export
  ['export.format', 'Export format', '24-bit PCM, or 16-bit PCM with TPDF dither, at the source rate or 44.1 / 48 / 88.2 / 96 kHz.', 'Keep original is the default. A chosen rate is a real band-limited conversion (pitch and length unchanged); upsampling adds no detail. Channels are kept.'],
  ['export.information', 'File information', 'Title, artist, album and more, written into the WAV.', 'They come after the audio, which stays the same, as a WAV INFO list and as an ID3 tag. Players differ in what they show for WAV files.'],
  ['export.album-files', 'Album files', 'One WAV per track, or one long WAV with the pauses and a cue sheet that names the start of each track.', 'Separate files leave the pauses out. In the continuous file tracks start on the 1/75 s grid that cue sheets use. Every file is read back and compared with the render before it can be saved.'],
  ['export.tail', 'Reverb tail', 'With Space on: include the reverb after the source ends, or cut it.', 'Including adds pre-delay + decay seconds; cutting keeps the source length exactly.'],
  // Dialogs (dialog-level help; parameters inside are listed in the coverage inventory)
  ['dialogs.references', 'References', 'Measure and keep reference profiles (signed in) to compare against.', 'Reference profiles store measurements of a reference section, not the audio.'],
  ['dialogs.account', 'Account', 'Sign in for private presets, references and a private library.', 'Local work, projects and exports do not need an account.'],
];

// Entries are [id, section, name, short, long], or [id, name, short, long] with the section taken
// from the id prefix (transport.play → transport).
export const HELP = Object.fromEntries(entries.map(entry => {
  const [id, section, name, short, long] = entry.length === 5 ? entry : [entry[0], entry[0].split('.')[0], ...entry.slice(1)];
  return [id, { id, section, name, short, long }];
}));

export const helpAnchor = id => `help-${id.replace(/\./g, '-')}`;
