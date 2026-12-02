import { comparisonInterrupted, comparisonTrimDb } from './suggestions.js';

// LAS-120: level-matched A/B of one EQ candidate from the AI Co-Producer, without React. It follows the
// rules of the Suggestions panel (LAS-120/174) under its own preview owner, so the two can never sound
// at once: B plays the validated candidate through the single-owner preview coordinator; A frees the
// slot so the committed settings play; nothing is ever boosted (the louder side is turned down once
// both loudness values are measured); another owner taking the slot ends the comparison and drops the
// trim at once. Settings, history and export are never touched: only Apply (proposal-session) commits.
//
// deps: coordinator (preview-coordinator), owner, setTrim(db), measureLevels(aParams, bParams) →
// { result: Promise<{ aLufs, bLufs }>, cancel() }, onError(message).
export function createCandidateAb({ coordinator, owner, setTrim, measureLevels, onError = () => {} }) {
  let state = null; // null | { key, side: 'A' | 'B', level: 'measuring' | 'ready' | 'silent', differenceDb }
  let job = null;
  const listeners = new Set();
  const emit = () => listeners.forEach(listener => listener());
  const cancelJob = () => { job?.cancel(); job = null; };

  // The trim belongs to the side that is really audible; anything else hears no trim.
  function syncTrim() {
    const live = state !== null && !comparisonInterrupted(state.side, coordinator.holder, owner);
    setTrim(live && state.level === 'ready' ? comparisonTrimDb(state.side, state.differenceDb) : 0);
  }

  // Ends this comparison. Without one it changes nothing: the trim and the slot are shared, and another
  // feature's A/B (the Suggestions panel) may be using the trim at that moment.
  function end() {
    if (state === null && job === null) {
      coordinator.release(owner); // only frees the slot if this owner holds it
      return;
    }
    cancelJob();
    state = null;
    setTrim(0);
    coordinator.release(owner);
    emit();
  }

  // Plays B of `key`: session.preview(true) validates the candidate and refuses while another owner
  // holds the slot or the proposal is stale (it throws; nothing changes then). baseParams are the
  // committed settings (A) for the level measurement.
  function preview(key, session, baseParams, file) {
    const params = session.preview(true);
    if (state?.key === key) {
      state = { ...state, side: 'B' };
      syncTrim();
      emit();
      return params;
    }
    cancelJob();
    state = { key, side: 'B', level: 'measuring', differenceDb: null };
    setTrim(0);
    emit();
    const pending = measureLevels(baseParams, params, file);
    job = pending;
    pending.result.then(({ aLufs, bLufs }) => {
      if (job !== pending || state?.key !== key) return;
      job = null;
      const known = typeof aLufs === 'number' && typeof bLufs === 'number' && Number.isFinite(aLufs) && Number.isFinite(bLufs);
      state = { ...state, level: known ? 'ready' : 'silent', differenceDb: known ? bLufs - aLufs : null };
      syncTrim();
      emit();
    }, failure => {
      if (job !== pending) return;
      job = null;
      if (failure?.name === 'AbortError') return;
      end();
      onError(failure?.message || 'The level match failed.');
    });
    return params;
  }

  function showA() {
    if (!state) return;
    state = { ...state, side: 'A' };
    coordinator.release(owner); // the committed settings play again
    syncTrim();
    emit();
  }

  // Call when the coordinator's holder changes: another owner (or a reset) ends this comparison.
  function holderChanged(holder) {
    if (!state || !comparisonInterrupted(state.side, holder, owner)) return false;
    cancelJob();
    state = null;
    setTrim(0);
    emit();
    return true;
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    preview,
    showA,
    end,
    holderChanged,
  };
}
