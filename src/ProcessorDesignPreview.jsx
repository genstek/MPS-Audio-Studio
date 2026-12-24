import React from 'react';
import { SKINS } from './processor-skins.js';

// Skin chooser (LAS-75/76, #56). Skins never touch audio, project parameters or undo history.
export function ProcessorDesignPreview({ skin, onChange }) {
  return (
    <div className="processor-design-toolbar" role="group" aria-label="Processor layout">
      <span><strong title="Skins change presentation only, never sound. The choice is kept in this browser.">Skin</strong><small>Open EQ, Dynamics or Limiter below.</small></span>
      <div className="design-choices">
        {SKINS.map(({ id, label }) => <button key={id} type="button" aria-pressed={skin === id} onClick={() => onChange(id)}>{label}</button>)}
      </div>
      <span className="design-note">Presentation only</span>
    </div>
  );
}
