import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorDialog } from './EditorDialog.jsx';
import { hasDials } from './processor-skins.js';
import { ProcessorDesignPreview } from './ProcessorDesignPreview.jsx';
import { EqEditor, EqThumbnail } from './EqEditor.jsx';
import { BassEditor, CompressorEditor, DeEsserEditor, LimiterEditor, MultibandEditor, SaturationEditor, SpaceEditor, ToneEqEditor, spacePresetName } from './ModuleEditors.jsx';
import { BassThumbnail, DeEsserThumbnail, DynamicsThumbnail, LimiterThumbnail, MultibandThumbnail, SaturationThumbnail, SpaceThumbnail, ToneThumbnail } from './ProcessorPreviews.jsx';
import { changedModules } from './previews.js';
import { ModulePresets } from './ProjectBar.jsx';
import { HelpTip, WithHelp } from './HelpTip.jsx';
import { GainReductionMeter } from './GainReductionMeter.jsx';
import { ListenSwitch } from './ListeningControls.jsx';
import { SettingsDialog } from './SettingsDialog.jsx';
import { CompCurve, Knob } from './studio-kit.jsx';
import { BOUNDS } from './dsp/chain-params.js';

function eqCaption(eq) {
  if (!eq.enabled) return 'Bypassed';
  const count = bands => bands.filter(band => band.enabled).length;
  if (eq.mode === 'link') return count(eq.left) ? `${count(eq.left)} band${count(eq.left) === 1 ? '' : 's'} · Link` : 'Flat · Link';
  return `L ${count(eq.left)} · R ${count(eq.right)} bands`;
}

function toneCaption({ lowBoostDb, lowCutDb, midDb, airDb }) {
  const parts = [['Low', lowBoostDb - lowCutDb, lowBoostDb || lowCutDb], ['Mid', midDb, midDb], ['Air', airDb, airDb]].filter(([, , used]) => used);
  return parts.length ? parts.map(([name, value]) => `${name} ${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value)}`).join(' · ') : 'Flat';
}

// Editor windows (LAS-61/62): each module's editor opens on its own, cascaded from the right-hand
// side of the viewport on first opening; afterwards it keeps the position it was given for the
// session. Positions and stacking are view state only: they never reach the audio engine.
const WINDOW_ORDER = ['eq', 'dynamics', 'limiter', 'space', 'deesser', 'tone', 'saturation', 'bass', 'multiband'];
// Windows open below the transport, so Play/Pause/Stop stay uncovered.
function defaultPosition(name) {
  const index = WINDOW_ORDER.indexOf(name);
  const width = Math.min(680, window.innerWidth - 32);
  const transport = document.querySelector('.transport')?.getBoundingClientRect();
  const below = transport && transport.bottom > 0 && transport.bottom < window.innerHeight / 2 ? transport.bottom + 8 : 72;
  return { x: Math.max(8, window.innerWidth - width - 16 - 36 * index), y: Math.round(Math.max(8, below + 36 * index)) };
}

// The mixer (LAS-28): the mastering chain's modules, each with a real indicator
// and an editor, plus undo/redo and saved settings. Space is the LAS-64 reverb.
// windows / setWindows: name → { open, position, z, focusRequest }, held by the app so a project can
// save and restore the layout (LAS-69); the highest z is the front (active) window.
export function MixerPanel({ chain, engine, track, sampleRate, listening, onListen, tools, windows, setWindows, skin = 'rack', onSkin = () => {}, layout = 'classic' }) {
  const [selected, setSelected] = useState('eq');
  const top = useRef(0);
  top.current = Math.max(top.current, ...Object.values(windows).map(w => w.z ?? 0)); // eslint-disable-line react-hooks/refs -- keeps new z values above restored ones
  const { params, update, undo, redo, canUndo, canRedo, undoModules, redoModules, replace, warnings, problem } = chain;
  const active = Boolean(track);

  const openEditor = useCallback(name => setWindows(all => {
    const current = all[name];
    const z = current?.open && current.z === top.current ? current.z : ++top.current;
    return { ...all, [name]: { position: current?.position ?? defaultPosition(name), open: true, z, focusRequest: (current?.focusRequest ?? 0) + 1 } };
  }), [setWindows]);
  const closeEditor = useCallback(name => setWindows(all => ({ ...all, [name]: { ...all[name], open: false } })), [setWindows]);
  // One stable set of handlers per editor, so the windows do not re-subscribe on every render.
  const handlers = useMemo(() => Object.fromEntries(WINDOW_ORDER.map(name => [name, {
    close: () => closeEditor(name),
    move: position => setWindows(all => ({ ...all, [name]: { ...all[name], position } })),
    front: () => setWindows(all => (all[name]?.z === top.current ? all : { ...all, [name]: { ...all[name], z: ++top.current } })),
    resetPosition: () => setWindows(all => ({ ...all, [name]: { ...all[name], position: defaultPosition(name) } })),
  }])), [closeEditor, setWindows]);
  const openWindows = WINDOW_ORDER.filter(name => windows[name]?.open);
  const front = openWindows.reduce((best, name) => (best && windows[best].z > windows[name].z ? best : name), null);
  const resetLayout = () => setWindows(all => Object.fromEntries(Object.entries(all).map(([name, w]) => [name, { ...w, position: defaultPosition(name) }])));

  // Escape with focus on the page (not in a window) closes the front window only.
  useEffect(() => {
    if (!front) return undefined;
    function onKey(event) {
      if (event.key === 'Escape' && document.activeElement === document.body) {
        event.preventDefault();
        closeEditor(front);
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [front, closeEditor]);
  const windowProps = name => ({
    open: Boolean(windows[name]?.open), position: windows[name]?.position ?? null, z: windows[name]?.z ?? 0, active: front === name,
    focusRequest: windows[name]?.focusRequest ?? 0, onClose: handlers[name].close, onMove: handlers[name].move, onFront: handlers[name].front,
    onResetPosition: handlers[name].resetPosition,
  });

  // Ctrl/Cmd+Z undoes and Shift+Ctrl/Cmd+Z (or Ctrl+Y) redoes, except while typing in a field.
  useEffect(() => {
    function onKey(event) {
      if (!(event.ctrlKey || event.metaKey) || (event.target instanceof Element && event.target.closest('input, select, textarea'))) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) { event.preventDefault(); undo(); }
      if ((key === 'z' && event.shiftKey) || key === 'y') { event.preventDefault(); redo(); }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  // Editors cover part of the page, so they carry their own Undo/Redo and Original/Processed switch.
  const history = (
    <span className="history-buttons with-help">
      <button className="heading-button" onClick={undo} disabled={!canUndo} title={canUndo ? `Undo the last change (${undoModules.join(', ') || 'settings'})` : undefined}>Undo</button>
      <button className="heading-button" onClick={redo} disabled={!canRedo} title={canRedo ? `Redo the next change (${redoModules.join(', ') || 'settings'})` : undefined}>Redo</button>
      <HelpTip id="mixer.undo" />
    </span>
  );
  const layoutChooser = <ProcessorDesignPreview skin={skin} onChange={onSkin} />;
  const editorTools = <>{history}<ListenSwitch value={listening} onChange={onListen} disabled={!active} /></>;
  const changed = changedModules(params);
  const strips = [
    { name: 'EQ', module: 'eq', visual: <EqThumbnail params={params} sampleRate={sampleRate} />, caption: eqCaption(params.eq), edit: 'Edit EQ', editor: 'eq' },
    { name: 'Dynamics', module: 'compressor', visual: <><DynamicsThumbnail compressor={params.compressor} /><GainReductionMeter engine={engine} which="compressor" label="Compressor gain reduction" active={active} compact /></>, caption: params.compressor.enabled ? `${params.compressor.threshold} dB · ${params.compressor.ratio}:1` : 'Off', edit: 'Edit dynamics', editor: 'dynamics' },
    { name: 'Limiter', module: 'limiter', visual: <><LimiterThumbnail limiter={params.limiter} /><GainReductionMeter engine={engine} which="limiter" label="Limiter gain reduction" active={active} compact /></>, caption: params.limiter.enabled ? `Ceiling ${params.limiter.ceiling.toFixed(1)} dBTP` : 'Off', edit: 'Edit limiter', editor: 'limiter' },
    { name: 'Space', module: 'space', visual: <SpaceThumbnail space={params.space} />, caption: params.space.enabled ? `${spacePresetName(params.space) === 'custom' ? 'Custom' : spacePresetName(params.space)} · ${params.space.mix} % · ${params.space.decay} s` : 'Off', edit: 'Edit space', editor: 'space' },
    { name: 'De-esser', module: 'deEsser', visual: <><DeEsserThumbnail deEsser={params.deEsser} sampleRate={sampleRate} /><GainReductionMeter engine={engine} which="deEsser" label="De-esser gain reduction" active={active} compact /></>, caption: params.deEsser.enabled ? `${(params.deEsser.detectHz / 1000).toFixed(1)} kHz · up to ${params.deEsser.rangeDb} dB` : 'Off', edit: 'Edit de-esser', editor: 'deesser' },
    { name: 'Tone', module: 'toneEq', visual: <ToneThumbnail toneEq={params.toneEq} sampleRate={sampleRate} />, caption: params.toneEq.enabled ? toneCaption(params.toneEq) : 'Off', edit: 'Edit tone', editor: 'tone' },
    { name: 'Saturation', module: 'saturation', visual: <SaturationThumbnail saturation={params.saturation} />, caption: params.saturation.enabled ? `Drive ${params.saturation.driveDb} dB · ${params.saturation.mix} %` : 'Off', edit: 'Edit saturation', editor: 'saturation' },
    { name: 'Bass', module: 'bass', visual: <BassThumbnail bass={params.bass} />, caption: params.bass.enabled ? `Up to ${Math.round(params.bass.frequency)} Hz · ${params.bass.amount} %` : 'Off', edit: 'Edit bass', editor: 'bass' },
    { name: 'Multiband', module: 'multiband', visual: <><MultibandThumbnail multiband={params.multiband} sampleRate={sampleRate} /><GainReductionMeter engine={engine} which="multiband" label="Multiband gain reduction" active={active} compact /></>, caption: params.multiband.enabled ? `${Math.round(params.multiband.lowHz)} Hz · ${(params.multiband.highHz / 1000).toFixed(1)} kHz` : 'Off', edit: 'Edit multiband', editor: 'multiband' },
  ];
  const selectedStrip = strips.find(strip => strip.editor === selected) ?? strips[0];
  const bands = params.eq.left.filter(b => b.enabled).slice(0, 4);
  const setCompressor = (key, value) => update(p => ({ ...p, compressor: { ...p.compressor, [key]: value } }), `compressor-${key}`);
  return (
    <>
    <section id="mixer-region" tabIndex={-1} className="mixer panel" aria-labelledby="mixer-title">
      <div className="panel-heading">
        <h2 id="mixer-title">Mixer</h2>
        <div className="heading-tools">
          {history}
          <WithHelp id="mixer.reset-layout"><button className="heading-button" onClick={resetLayout} disabled={!Object.keys(windows).length}>Reset window layout</button></WithHelp>
          <WithHelp id="mixer.settings"><SettingsDialog params={params} replace={replace} /></WithHelp>
          {tools}
        </div>
      </div>
      {(problem || warnings.length > 0) && <p className="mixer-note" aria-live="polite">{problem || warnings.join(' ')}</p>}
      <div className="strips" role="group" aria-label="Processing modules" tabIndex={0}>
        {strips.map((strip, index) => (
          <section className={`strip${params[strip.module].enabled ? '' : ' is-bypassed'}`} key={strip.name} aria-label={`${strip.name} channel strip`} data-state={params[strip.module].enabled ? 'on' : 'bypassed'}>
            <div className="strip-title">
              <span className="strip-number">0{index + 1}</span><h3>{strip.name}</h3>
              {/* LAS-63: state shown without playback: on/bypassed LED and "edited" when not at defaults. */}
              <span className={`strip-led${params[strip.module].enabled ? ' on' : ''}`} role="img" aria-label={params[strip.module].enabled ? `${strip.name} on` : `${strip.name} bypassed`} />
              {changed[strip.module] && <span className="strip-edited" title="Changed from the default settings">edited</span>}
            </div>
            <div className="strip-visual">{strip.visual}</div>
            {layout !== 'classic' && <button type="button" className="strip-select" aria-pressed={selectedStrip.editor === strip.editor} onClick={() => setSelected(strip.editor)} aria-label={`Inspect ${strip.name}`}>{selectedStrip.editor === strip.editor ? 'Inspecting' : 'Inspect'}</button>}
            <p>{strip.caption}</p>
            {/* Visible "Edit" (the strip title names the module); the accessible name says which. */}
            <WithHelp id={`mixer.${strip.editor}`} className="strip-edit"><button className={windows[strip.editor]?.open ? 'is-open' : undefined} onClick={() => openEditor(strip.editor)} aria-label={strip.edit}>Edit</button></WithHelp>
          </section>
        ))}
      </div>
      <EditorDialog title="EQ" {...windowProps('eq')} headerExtra={editorTools} toolbar={layoutChooser}>
        <ModulePresets module="eq" params={params} update={update} />
        <EqEditor params={params} update={update} sampleRate={sampleRate} engine={engine} active={active} />
      </EditorDialog>
      <EditorDialog title="Dynamics" {...windowProps('dynamics')} headerExtra={editorTools} toolbar={layoutChooser}>
        <ModulePresets module="compressor" params={params} update={update} />
        <CompressorEditor params={params} update={update} engine={engine} active={active} hardware={hasDials(skin)} />
      </EditorDialog>
      <EditorDialog title="Limiter" {...windowProps('limiter')} headerExtra={editorTools} toolbar={layoutChooser}>
        <ModulePresets module="limiter" params={params} update={update} />
        <LimiterEditor params={params} update={update} engine={engine} active={active} latency={track ? engine.current?.latency() : 0} sampleRate={sampleRate} hardware={hasDials(skin)} />
      </EditorDialog>
      <EditorDialog title="Space" {...windowProps('space')} headerExtra={editorTools} toolbar={layoutChooser}>
        <ModulePresets module="space" params={params} update={update} />
        <SpaceEditor params={params} update={update} />
      </EditorDialog>
      <EditorDialog title="De-esser" {...windowProps('deesser')} headerExtra={editorTools} toolbar={layoutChooser}>
        <ModulePresets module="deEsser" params={params} update={update} />
        <DeEsserEditor params={params} update={update} engine={engine} active={active} sampleRate={sampleRate} />
      </EditorDialog>
      <EditorDialog title="Tone" {...windowProps('tone')} headerExtra={editorTools} toolbar={layoutChooser}>
        <ModulePresets module="toneEq" params={params} update={update} />
        <ToneEqEditor params={params} update={update} sampleRate={sampleRate} />
      </EditorDialog>
      <EditorDialog title="Saturation" {...windowProps('saturation')} headerExtra={editorTools} toolbar={layoutChooser}>
        <ModulePresets module="saturation" params={params} update={update} />
        <SaturationEditor params={params} update={update} />
      </EditorDialog>
      <EditorDialog title="Bass" {...windowProps('bass')} headerExtra={editorTools} toolbar={layoutChooser}>
        <ModulePresets module="bass" params={params} update={update} />
        <BassEditor params={params} update={update} />
      </EditorDialog>
      <EditorDialog title="Multiband" {...windowProps('multiband')} headerExtra={editorTools} toolbar={layoutChooser}>
        <ModulePresets module="multiband" params={params} update={update} />
        <MultibandEditor params={params} update={update} engine={engine} active={active} sampleRate={sampleRate} />
      </EditorDialog>
    </section>
    {layout !== 'classic' && (
      <aside id="inspector-region" tabIndex={-1} className="part inspector panel" aria-label="Selected processor inspector" data-testid="inspector">
        <h2 className="dock-title">Inspector · {selectedStrip.name}</h2>
        <p className="inspector-caption">{selectedStrip.caption}</p>
        <label className="toggle"><input type="checkbox" checked={params[selectedStrip.module].enabled}
          onChange={event => update(p => ({ ...p, [selectedStrip.module]: { ...p[selectedStrip.module], enabled: event.target.checked } }))} />{selectedStrip.name} on</label>
        <button type="button" onClick={() => openEditor(selectedStrip.editor)} aria-label={`Open ${selectedStrip.name} editor`}>Open editor</button>
        <div className="inspector-knobs" data-testid="inspector-knobs">
          <section aria-label="EQ bands (read-only)"><h3 className="dock-title">EQ · enabled bands</h3>
            <div className="insp-curve" data-testid="inspector-eq-curve"><EqThumbnail params={params} sampleRate={sampleRate} /></div>
            <div className="knob-row">{bands.length ? bands.map((b, i) => <Knob key={i} label={`${b.frequency >= 1000 ? `${(b.frequency / 1000).toFixed(1)}k` : Math.round(b.frequency)} Hz`} value={b.gain} min={-18} max={18} size={36} format={v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)} dB`} />) : <span className="dock-na">No bands enabled</span>}</div>
            <p className="fine-print">Shown from the real EQ. Edit bands in the EQ editor.</p></section>
          <section aria-label="Dynamics"><h3 className="dock-title">Dynamics</h3>
            <div className="insp-dyn"><div className="insp-curve"><CompCurve compressor={params.compressor} /></div>
              <GainReductionMeter engine={engine} which="compressor" label="Inspector compressor gain reduction" active={active} /></div>
            <div className="knob-row">
              {[['Threshold', 'threshold', 1, 'dB'], ['Ratio', 'ratio', 0.1, ':1'], ['Attack', 'attack', 1, 'ms'], ['Release', 'release', 5, 'ms'], ['Makeup', 'makeup', 0.5, 'dB']].map(([label, key, step, unit]) => (
                <Knob key={key} label={label} value={params.compressor[key]} min={BOUNDS[key][0]} max={BOUNDS[key][1]} step={step} unit={unit} digits={step < 1 ? 1 : 0} size={36}
                  onChange={value => setCompressor(key, value)} />))}
            </div></section>
          <section aria-label="Limiter"><h3 className="dock-title">Limiter</h3>
            <div className="knob-row"><Knob label="Ceiling" value={params.limiter.ceiling} min={BOUNDS.ceiling[0]} max={BOUNDS.ceiling[1]} step={0.1} unit="dBTP" digits={1} size={36}
              onChange={value => update(p => ({ ...p, limiter: { ...p.limiter, ceiling: value } }), 'limiter-ceiling')} /></div></section>
          <section aria-label="Processing chain"><h3 className="dock-title">Processing</h3>
            <ol className="chain-flow">{strips.map(strip => (
              <li key={strip.module}><button type="button" aria-pressed={params[strip.module].enabled} onClick={() => update(p => ({ ...p, [strip.module]: { ...p[strip.module], enabled: !p[strip.module].enabled } }))}>{strip.name}</button></li>))}</ol>
            <p className="fine-print">Same switches as the strips and editors (one undo history). Tape, exciter: planned, not present.</p></section>
        </div>
        <p className="fine-print">Same settings and undo history as the strip and the editor window.</p>
      </aside>
    )}
    </>
  );
}
