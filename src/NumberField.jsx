import React, { useState } from 'react';

// A number applied on Enter or when the field is left; Escape or something that is no number restores it.
export function NumberField({ label, value, step, min, max, disabled, onCommit }) {
  const [draft, setDraft] = useState(null);
  function commit() {
    if (draft === null) return;
    setDraft(null);
    const number = Number(draft);
    if (draft.trim() !== '' && Number.isFinite(number)) onCommit(Math.min(max, Math.max(min, number)));
  }
  return (
    <label>{label}
      <input type="number" step={step} min={min} max={max} disabled={disabled} value={draft ?? value}
        onChange={event => setDraft(event.target.value)} onBlur={commit}
        onKeyDown={event => { if (event.key === 'Enter') commit(); if (event.key === 'Escape') { event.preventDefault(); setDraft(null); } }} />
    </label>
  );
}
