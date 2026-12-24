import React, { useEffect, useState } from 'react';
import { BOUNDS, COMPRESSOR_MODES, DE_ESSER_MODES, SATURATION_CURVES, SPACE_PRESETS } from './dsp/chain-params.js';
import { BassThumbnail, DeEsserThumbnail, DynamicsThumbnail, LimiterThumbnail, MultibandThumbnail, SaturationThumbnail, SpaceThumbnail, ToneThumbnail } from './ProcessorPreviews.jsx';
import { HelpTip } from './HelpTip.jsx';
import { ParamField } from './ParamField.jsx';
import { GainReductionMeter } from './GainReductionMeter.jsx';
import { LiveMeters } from './LiveMeters.jsx';

// Compressor and limiter editors (LAS-28). Every control writes the chain settings the engine
// plays and exports; nothing here is decorative.
const COMPRESSOR_FIELDS = [
  ['threshold', 'Threshold', 'dB', 0.5, 'dynamics.threshold'],
  ['ratio', 'Ratio', ': 1', 0.1, 'dynamics.ratio'],
  ['attack', 'Attack', 'ms', 0.1, 'dynamics.attack'],
  ['release', 'Release', 'ms', 1, 'dynamics.release'],
  ['knee', 'Knee', 'dB', 0.5, 'dynamics.knee'],
  ['makeup', 'Makeup gain', 'dB', 0.5, 'dynamics.makeup'],
  ['sidechainHpHz', 'Detector high-pass', 'Hz', 1, 'dynamics.sidechain'],
];
// What each mode changes, in one line under the controls.
const COMPRESSOR_MODE_NOTES = {
  transparent: ['Transparent', 'Feed-forward, follows the louder channel. Attack and release are the times to reach 63 % of a level change.'],
  opto: ['Opto', 'Half of the reduction follows Attack and Release. The other half builds up over 0.3 s and recovers five times slower than Release, so short peaks are let go quickly and long ones gently.'],
  fet: ['FET', 'Attack gets faster the further the level is over: twice as fast with 6 dB still to go, three times with 12 dB. Release is as set.'],
  bus: ['Bus', 'Follows the average power of left and right, so a sound on one side moves the mix less. After long compression the last half recovers five times slower than Release.'],
};
const LIMITER_FIELDS = [
  ['ceiling', 'Ceiling', 'dBTP', 0.1, BOUNDS.ceiling, 'limiter.ceiling'],
  ['inputGain', 'Input gain', 'dB', 0.5, BOUNDS.inputGain, 'limiter.input'],
  ['release', 'Release', 'ms', 1, BOUNDS.limiterRelease, 'limiter.release'],
];

function setField(module, name, value) {
  return params => ({ ...params, [module]: { ...params[module], [name]: value } });
}

export function CompressorEditor({ params, update, engine, active, hardware = false }) {
  const settings = params.compressor;
  return (
    <div className="module-editor">
      <div className="module-row">
        <label className="toggle"><input type="checkbox" checked={settings.enabled} onChange={e => update(setField('compressor', 'enabled', e.target.checked))} />Compressor on</label><HelpTip id="dynamics.on" className="inline" />
        <label className="select-field">Mode
          <select value={settings.mode} onChange={e => update(setField('compressor', 'mode', e.target.value))}>
            {COMPRESSOR_MODES.map(mode => <option key={mode} value={mode}>{COMPRESSOR_MODE_NOTES[mode][0]}</option>)}
          </select>
        </label><HelpTip id="dynamics.mode" className="inline" />
        <label className="select-field">Detector
          <select value={settings.detector} onChange={e => update(setField('compressor', 'detector', e.target.value))}>
            <option value="peak">Peak</option>
            <option value="rms">RMS (10 ms)</option>
          </select>
        </label><HelpTip id="dynamics.detector" className="inline" />
        <GainReductionMeter engine={engine} which="compressor" label="Compressor gain reduction" active={active} />
      </div>
      <div className="transfer-graph" aria-label="Compressor transfer curve (configured)" role="img"><DynamicsThumbnail compressor={settings} large /></div>
      <div className={hardware ? 'hardware-controls' : 'module-fields'}>
      {COMPRESSOR_FIELDS.map(([name, label, unit, step, help]) => (
        <ParamField key={name} label={label} unit={unit} min={BOUNDS[name][0]} max={BOUNDS[name][1]} step={step} value={settings[name]} help={help} hardware={hardware}
          onChange={value => update(setField('compressor', name, value), `compressor-${name}`)} />
      ))}
      </div>
      <LiveMeters engine={engine} which="compressor" active={active} />
      <p className="fine-print">{COMPRESSOR_MODE_NOTES[settings.mode][1]} Both channels always get the same gain. The mode names describe how the gain moves; they are not models of hardware.{settings.sidechainHpHz > 0 ? ` The detector hears the signal above ${Math.round(settings.sidechainHpHz)} Hz; the sound itself is not filtered.` : ''}</p>
    </div>
  );
}

export function LimiterEditor({ params, update, engine, active, latency, sampleRate, hardware = false }) {
  const settings = params.limiter;
  return (
    <div className="module-editor">
      <div className="module-row">
        <label className="toggle"><input type="checkbox" checked={settings.enabled} onChange={e => update(setField('limiter', 'enabled', e.target.checked))} />Limiter on</label><HelpTip id="limiter.on" className="inline" />
        <GainReductionMeter engine={engine} which="limiter" label="Limiter gain reduction" active={active} />
      </div>
      <div className="transfer-graph" aria-label="Limiter ceiling curve (configured)" role="img"><LimiterThumbnail limiter={settings} large /></div>
      <div className={hardware ? 'hardware-controls limiter-controls' : 'module-fields'}>
      {LIMITER_FIELDS.map(([name, label, unit, step, bounds, help]) => (
        <ParamField key={name} label={label} unit={unit} min={bounds[0]} max={bounds[1]} step={step} value={settings[name]} help={help} hardware={hardware}
          onChange={value => update(setField('limiter', name, value), `limiter-${name}`)} />
      ))}
      </div>
      <LiveMeters engine={engine} which="limiter" active={active} />
      <p className="fine-print">True-peak limiter (4× oversampled detection, 1.5 ms look-ahead). Latency{latency ? ` ${latency} samples (${((latency / sampleRate) * 1000).toFixed(1)} ms)` : ''}; the original is delayed by the same amount so the comparison lines up.</p>
    </div>
  );
}

// De-esser (#56), between EQ and compressor.
const DE_ESSER_FIELDS = [
  ['detectHz', 'Frequency', 'Hz', 10, true, BOUNDS.detectHz, 'deesser.frequency'],
  ['detectQ', 'Q', '', 0.01, true, BOUNDS.detectQ, 'deesser.q'],
  ['thresholdDb', 'Threshold', 'dB', 0.5, false, BOUNDS.deEsserThreshold, 'deesser.threshold'],
  ['rangeDb', 'Range', 'dB', 0.5, false, BOUNDS.rangeDb, 'deesser.range'],
  ['attackMs', 'Attack', 'ms', 0.1, false, BOUNDS.deEsserAttack, 'deesser.attack'],
  ['releaseMs', 'Release', 'ms', 1, false, BOUNDS.deEsserRelease, 'deesser.release'],
];
const DE_ESSER_MODE_NAMES = { split: 'Split (the band only)', wideband: 'Wideband (everything)' };

export function DeEsserEditor({ params, update, engine, active, sampleRate }) {
  const settings = params.deEsser;
  // Listening to the detector belongs to this open editor, not to the settings: closing the editor ends it.
  const [listen, setListen] = useState(false);
  useEffect(() => {
    const target = engine.current;
    if (!listen) return undefined;
    target?.listenDeEsser(true);
    return () => target?.listenDeEsser(false);
  }, [engine, listen]);
  return (
    <div className="module-editor">
      <div className="module-row">
        <label className="toggle"><input type="checkbox" checked={settings.enabled} onChange={e => update(setField('deEsser', 'enabled', e.target.checked))} />De-esser on</label><HelpTip id="deesser.on" className="inline" />
        <label className="select-field">Mode
          <select value={settings.mode} onChange={e => update(setField('deEsser', 'mode', e.target.value))}>
            {DE_ESSER_MODES.map(mode => <option key={mode} value={mode}>{DE_ESSER_MODE_NAMES[mode]}</option>)}
          </select>
        </label><HelpTip id="deesser.mode" className="inline" />
        <button type="button" className="heading-button" aria-pressed={listen} disabled={!active && !listen} onClick={() => setListen(on => !on)}>Listen to the detector</button><HelpTip id="deesser.listen" className="inline" />
        <GainReductionMeter engine={engine} which="deEsser" label="De-esser gain reduction" active={active} />
      </div>
      {listen && <p className="mixer-note" role="status">You hear only what the detector hears, on Processed. It ends when you switch it off or close this window, and an export never contains it.</p>}
      <div className="transfer-graph" aria-label="De-esser cut at full range (configured)" role="img"><DeEsserThumbnail deEsser={settings} sampleRate={sampleRate} large /></div>
      {DE_ESSER_FIELDS.map(([name, label, unit, step, log, [min, max], help]) => (
        <ParamField key={name} label={label} unit={unit} min={min} max={max} step={step} value={settings[name]} log={log} help={help}
          onChange={value => update(setField('deEsser', name, Math.min(max, Math.max(min, Number((Math.round(value / step) * step).toFixed(2))))), `deesser-${name}`)} />
      ))}
      <p className="fine-print">Placed after the EQ and before the compressor. When the band around the frequency rises above the threshold, it is held there, by no more than the range. Split turns down that band only; Wideband turns down the whole signal while the band is loud. Both channels get the same gain, set by the louder one. No latency. The curve, 1 to 20 kHz, shows the cut while the whole range is taken.</p>
    </div>
  );
}

// Tone EQ (#56), between EQ and de-esser.
const TONE_FIELDS = [
  ['lowHz', 'Low frequency', 'Hz', 1, true, BOUNDS.toneLowHz, 'tone.low-frequency'],
  ['lowBoostDb', 'Low boost', 'dB', 0.5, false, BOUNDS.toneLow, 'tone.low-boost'],
  ['lowCutDb', 'Low cut', 'dB', 0.5, false, BOUNDS.toneLow, 'tone.low-cut'],
  ['midHz', 'Mid frequency', 'Hz', 10, true, BOUNDS.toneMidHz, 'tone.mid-frequency'],
  ['midDb', 'Mid', 'dB', 0.5, false, BOUNDS.toneMid, 'tone.mid'],
  ['airHz', 'Air frequency', 'Hz', 100, true, BOUNDS.toneAirHz, 'tone.air-frequency'],
  ['airDb', 'Air', 'dB', 0.5, false, BOUNDS.toneAir, 'tone.air'],
];

export function ToneEqEditor({ params, update, sampleRate }) {
  const settings = params.toneEq;
  return (
    <div className="module-editor">
      <div className="module-row">
        <label className="toggle"><input type="checkbox" checked={settings.enabled} onChange={e => update(setField('toneEq', 'enabled', e.target.checked))} />Tone on</label><HelpTip id="tone.on" className="inline" />
      </div>
      <div className="transfer-graph" aria-label="Tone EQ response (configured)" role="img"><ToneThumbnail toneEq={settings} sampleRate={sampleRate} large /></div>
      {TONE_FIELDS.map(([name, label, unit, step, log, [min, max], help]) => (
        <ParamField key={name} label={label} unit={unit} min={min} max={max} step={step} value={settings[name]} log={log} help={help}
          onChange={value => update(setField('toneEq', name, Math.min(max, Math.max(min, Number((Math.round(value / step) * step).toFixed(2))))), `tone-${name}`)} />
      ))}
      <p className="fine-print">Broad curves after the EQ and before the de-esser, the same for both channels. Low cut reaches higher than Low boost, so using both lifts the lowest notes and clears the range just above them. The curve runs from 20 Hz to 20 kHz, 15 dB up and down. No latency. An original design, not a model of any device.</p>
    </div>
  );
}

// Saturation (#56), after the compressor.
const SATURATION_FIELDS = [
  ['driveDb', 'Drive', 'dB', 0.5, BOUNDS.saturationDrive, 'saturation.drive'],
  ['mix', 'Mix (saturated)', '%', 1, BOUNDS.mix, 'saturation.mix'],
  ['outputDb', 'Output', 'dB', 0.5, BOUNDS.saturationOutput, 'saturation.output'],
];
const SATURATION_CURVE_NAMES = { symmetric: 'Symmetric (odd harmonics)', asymmetric: 'Asymmetric (odd and even)' };

export function SaturationEditor({ params, update }) {
  const settings = params.saturation;
  return (
    <div className="module-editor">
      <div className="module-row">
        <label className="toggle"><input type="checkbox" checked={settings.enabled} onChange={e => update(setField('saturation', 'enabled', e.target.checked))} />Saturation on</label><HelpTip id="saturation.on" className="inline" />
        <label className="select-field">Curve
          <select value={settings.curve} onChange={e => update(setField('saturation', 'curve', e.target.value))}>
            {SATURATION_CURVES.map(curve => <option key={curve} value={curve}>{SATURATION_CURVE_NAMES[curve]}</option>)}
          </select>
        </label><HelpTip id="saturation.curve" className="inline" />
      </div>
      <div className="transfer-graph" aria-label="Saturation curve (configured)" role="img"><SaturationThumbnail saturation={settings} large /></div>
      {SATURATION_FIELDS.map(([name, label, unit, step, [min, max], help]) => (
        <ParamField key={name} label={label} unit={unit} min={min} max={max} step={step} value={settings[name]} help={help}
          onChange={value => update(setField('saturation', name, Math.min(max, Math.max(min, Number((Math.round(value / step) * step).toFixed(2))))), `saturation-${name}`)} />
      ))}
      <p className="fine-print">Placed after the compressor and before Space. The curve rounds off loud sound, which adds harmonics; quiet sound keeps its level, so more drive makes loud parts lower and Output brings them back. The curve shows a sample going in, left to right, and coming out, bottom to top. Computed at 4 times the sample rate. Its delay is the same on or off and is compensated in exports. No wow, flutter or noise, and not a model of any device.</p>
    </div>
  );
}

// Multiband compressor (#56), before the compressor. The chosen band is only what the controls show.
const MULTIBAND_NAMES = { low: 'Low', mid: 'Mid', high: 'High' };
const CROSSOVER_FIELDS = [
  ['lowHz', 'Low to mid', BOUNDS.multibandLowHz, 'multiband.low-crossover'],
  ['highHz', 'Mid to high', BOUNDS.multibandHighHz, 'multiband.high-crossover'],
];
const MULTIBAND_FIELDS = [
  ['thresholdDb', 'Threshold', 'dBFS', 0.5, false, BOUNDS.multibandThreshold, 'multiband.threshold'],
  ['ratio', 'Ratio', ':1', 0.1, false, BOUNDS.multibandRatio, 'multiband.ratio'],
  ['attackMs', 'Attack', 'ms', 1, true, BOUNDS.multibandAttack, 'multiband.attack'],
  ['releaseMs', 'Release', 'ms', 1, true, BOUNDS.multibandRelease, 'multiband.release'],
  ['gainDb', 'Gain', 'dB', 0.5, false, BOUNDS.multibandGain, 'multiband.gain'],
];

export function MultibandEditor({ params, update, engine, active, sampleRate }) {
  const settings = params.multiband;
  const [band, setBand] = useState('low');
  const stepped = (value, step, [min, max]) => Math.min(max, Math.max(min, Number((Math.round(value / step) * step).toFixed(2))));
  const setBandField = (name, value) => current => ({ ...current, multiband: { ...current.multiband, [band]: { ...current.multiband[band], [name]: value } } });
  return (
    <div className="module-editor">
      <div className="module-row">
        <label className="toggle"><input type="checkbox" checked={settings.enabled} onChange={e => update(setField('multiband', 'enabled', e.target.checked))} />Multiband on</label><HelpTip id="multiband.on" className="inline" />
        {Object.entries(MULTIBAND_NAMES).map(([name, label]) => (
          <span key={name} className="multiband-meter"><span aria-hidden="true">{label}</span><GainReductionMeter engine={engine} which={`multiband${label}`} label={`${label} band gain reduction`} active={active} /></span>
        ))}
      </div>
      <div className="transfer-graph" aria-label="What the bands do to a steady sound at 0 dBFS (configured)" role="img"><MultibandThumbnail multiband={settings} sampleRate={sampleRate} large /></div>
      {CROSSOVER_FIELDS.map(([name, label, bounds, help]) => (
        <ParamField key={name} label={label} unit="Hz" min={bounds[0]} max={bounds[1]} step={1} value={settings[name]} log help={help}
          onChange={value => update(setField('multiband', name, stepped(value, 1, bounds)), `multiband-${name}`)} />
      ))}
      <div className="module-row multiband-bands" role="group" aria-label="Band to edit">
        {Object.entries(MULTIBAND_NAMES).map(([name, label]) => <button key={name} type="button" className="heading-button" aria-pressed={band === name} onClick={() => setBand(name)}>{label}</button>)}<HelpTip id="multiband.band" className="inline" />
      </div>
      {MULTIBAND_FIELDS.map(([name, label, unit, step, log, bounds, help]) => (
        <ParamField key={`${band}-${name}`} label={`${MULTIBAND_NAMES[band]} ${label.toLowerCase()}`} unit={unit} min={bounds[0]} max={bounds[1]} step={step} value={settings[band][name]} log={log} help={help}
          onChange={value => update(setBandField(name, stepped(value, step, bounds)), `multiband-${band}-${name}`)} />
      ))}
      <p className="fine-print">Placed after the de-esser and before the compressor. Each band is measured on its own and turned down above its threshold. The sound is not split: the gains are applied as broad shelves, so with no reduction it passes unchanged and nothing is delayed. Both channels get the same gain, set by the louder one. The graph, 20 Hz to 20 kHz and +12 to −24 dB, shows what happens to a steady sound at 0 dBFS in every band; the meters show what happens now.</p>
    </div>
  );
}

// Bass enhancement (#56), after the saturation.
const BASS_FIELDS = [
  ['frequency', 'Up to', 'Hz', 1, BOUNDS.bassHz, 'bass.frequency'],
  ['amount', 'Harmonics', '%', 1, BOUNDS.bassAmount, 'bass.amount'],
  ['balance', 'Second to third', '%', 1, BOUNDS.bassBalance, 'bass.balance'],
  ['lowCutHz', 'Low cut (0 is off)', 'Hz', 1, BOUNDS.bassLowCut, 'bass.low-cut'],
];

export function BassEditor({ params, update }) {
  const settings = params.bass;
  return (
    <div className="module-editor">
      <div className="module-row">
        <label className="toggle"><input type="checkbox" checked={settings.enabled} onChange={e => update(setField('bass', 'enabled', e.target.checked))} />Bass on</label><HelpTip id="bass.on" className="inline" />
      </div>
      <div className="transfer-graph" aria-label="Level of low notes and of their added harmonics (configured)" role="img"><BassThumbnail bass={settings} large /></div>
      {BASS_FIELDS.map(([name, label, unit, step, [min, max], help]) => (
        <ParamField key={name} label={label} unit={unit} min={min} max={max} step={step} value={settings[name]} help={help}
          onChange={value => update(setField('bass', name, Math.min(max, Math.max(min, Math.round(value)))), `bass-${name}`)} />
      ))}
      <p className="fine-print">Placed after the saturation and before Space. It adds the second and third harmonic of the low notes, so that they can be followed on speakers that do not play them. The graph shows notes from 20 to 300 Hz, left to right: blue is the note itself, yellow its second harmonic, dashed its third, from 0 down to −36 dB. The harmonics are the same in both channels. They raise the peaks; the low cut wins headroom back. No delay.</p>
    </div>
  );
}

// Space (LAS-64): a stereo reverb between the compressor and the limiter.
const SPACE_FIELDS = [
  ['mix', 'Mix (wet)', '%', 1, false, 'space.mix'],
  ['preDelay', 'Pre-delay', 'ms', 1, false, 'space.predelay'],
  ['decay', 'Decay (RT60)', 's', 0.01, true, 'space.decay'],
  ['damping', 'Damping', '%', 1, false, 'space.damping'],
];

// The preset whose values the settings match, or 'custom'.
export function spacePresetName(space) {
  return Object.entries(SPACE_PRESETS).find(([, values]) => Object.entries(values).every(([key, value]) => space[key] === value))?.[0] ?? 'custom';
}

export function SpaceEditor({ params, update }) {
  const settings = params.space;
  const preset = spacePresetName(settings);
  return (
    <div className="module-editor">
      <div className="module-row">
        <label className="toggle"><input type="checkbox" checked={settings.enabled} onChange={e => update(setField('space', 'enabled', e.target.checked))} />Space on</label><HelpTip id="space.on" className="inline" />
        <label className="select-field">Preset
          <select aria-label="Space preset" value={preset} onChange={e => update(p => ({ ...p, space: { ...p.space, ...SPACE_PRESETS[e.target.value] } }))}>
            {Object.keys(SPACE_PRESETS).map(name => <option key={name} value={name}>{name}</option>)}
            <option value="custom" disabled>Custom</option>
          </select>
        </label><HelpTip id="space.preset" className="inline" />
      </div>
      <div className="space-graph"><SpaceThumbnail space={settings} large /></div>
      {SPACE_FIELDS.map(([name, label, unit, step, log, help]) => (
        <ParamField key={name} label={label} unit={unit} min={BOUNDS[name][0]} max={BOUNDS[name][1]} step={step} value={settings[name]} log={log} help={help}
          onChange={value => update(setField('space', name, Number((Math.round(value / step) * step).toFixed(step < 1 ? 2 : 0))), `space-${name}`)} />
      ))}
      <p className="fine-print">Stereo reverb (an 8-line feedback delay network) placed after the compressor and before the limiter, so the limiter's ceiling also holds the reverb. The left and right inputs are summed; the reverb comes back as decorrelated stereo (a mono track gets mono reverb). Decay is the time for low frequencies to fall by 60 dB; damping makes high frequencies fall faster. Changes glide over about 20 ms; switching Space off fades the reverb out over 20 ms. Pause and Stop let the tail ring out; removing or replacing the track clears it. Room, Hall and Plate are starting points of this one algorithm, not models of real rooms or plates. Export can include or cut the tail.</p>
    </div>
  );
}
