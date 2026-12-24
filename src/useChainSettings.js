import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { defaultChain } from './dsp/chain-params.js';
import { createPreviewCoordinator } from './ai/preview-coordinator.js';

const COALESCE_MS = 600;

// The history is one timeline for the whole chain, so the buttons say which module the next step
// belongs to (LAS-175): the modules whose settings differ between two states of the chain.
const MODULE_NAMES = { eq: 'EQ', toneEq: 'Tone', deEsser: 'De-esser', multiband: 'Multiband', compressor: 'Dynamics', saturation: 'Saturation', bass: 'Bass', limiter: 'Limiter', space: 'Space' };
export function modulesBetween(a, b) {
  if (!a || !b) return [];
  return Object.keys(MODULE_NAMES).filter(key => a[key] !== b[key] && JSON.stringify(a[key]) !== JSON.stringify(b[key])).map(key => MODULE_NAMES[key]);
}

// Chain settings with undo/redo (LAS-28). update(change, key) applies change(params) → params;
// edits with the same key less than COALESCE_MS apart (a drag, a held arrow key) form one undo
// step. Every applied value goes to the engine, which validates it again. A preview (LAS-32) plays
// other settings without changing the settings or their history; setPreview(null) ends it.
export function useChainSettings(engine) {
  const [state, setState] = useState(() => ({ params: defaultChain(), past: [], future: [] }));
  const [warnings, setWarnings] = useState([]);
  const [problem, setProblem] = useState('');
  const [preview, setPreview] = useState(null);
  const last = useRef({ key: null, time: 0 });
  // setPreview is stable, so the coordinator is created once per hook instance (no ref read in render).
  const [coordinator] = useState(() => createPreviewCoordinator(setPreview));
  const previewOwner = useSyncExternalStore(coordinator.subscribe, () => coordinator.holder);
  const live = preview ?? state.params;

  useEffect(() => {
    let current = true;
    engine.current?.setChain(live).then(
      next => current && (setWarnings(next), setProblem('')),
      failure => current && setProblem(failure.message),
    );
    return () => { current = false; };
  }, [engine, live]);

  function update(change, key = null) {
    const now = Date.now();
    const merge = key !== null && last.current.key === key && now - last.current.time < COALESCE_MS;
    last.current = { key, time: now };
    setState(previous => {
      let next;
      try {
        next = change(previous.params);
      } catch (failure) {
        setProblem(failure.message);
        return previous;
      }
      if (next === previous.params) return previous;
      return { params: next, past: merge ? previous.past : [...previous.past, previous.params].slice(-100), future: [] };
    });
  }

  // Replaces all settings as one undo step (loading a file or a snapshot).
  const replace = params => update(() => params);
  // A new or opened project (LAS-60/69): these settings, with an empty undo history.
  const load = params => {
    last.current = { key: null, time: 0 };
    coordinator.reset(); // a preview made for the previous project must not outlive it
    setState({ params, past: [], future: [] });
  };

  function undo() {
    last.current = { key: null, time: 0 };
    setState(({ params, past, future }) => (past.length ? { params: past.at(-1), past: past.slice(0, -1), future: [params, ...future] } : { params, past, future }));
  }

  function redo() {
    last.current = { key: null, time: 0 };
    setState(({ params, past, future }) => (future.length ? { params: future[0], past: [...past, params], future: future.slice(1) } : { params, past, future }));
  }

  const undoModules = useMemo(() => modulesBetween(state.past.at(-1), state.params), [state]);
  const redoModules = useMemo(() => modulesBetween(state.params, state.future[0]), [state]);

  // Legacy unowned setter: null ends any preview and frees its owner, so cleanup always restores
  // the committed audio. Owned previews (MPS-AI-01) go through `previews`; neither changes params.
  const setPreviewLegacy = value => (value === null ? coordinator.reset() : setPreview(value));

  return { params: state.params, update, replace, load, undo, redo, canUndo: state.past.length > 0, canRedo: state.future.length > 0, undoModules, redoModules, warnings, problem, previewing: preview !== null, setPreview: setPreviewLegacy, previews: coordinator, previewOwner };
}
