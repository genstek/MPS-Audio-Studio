import React, { useState, useSyncExternalStore } from 'react';
import { CAPABILITIES, availableActions, createSession } from './task-session.js';
import { syntheticTasks } from './synthetic-data.js';

// LAS-161: read-only Developer Agents view over synthetic tasks. Only approve / reject / cancel
// requests reach the state machine, and only a human actor may approve. Nothing executes.
const LABEL = { draft: 'Draft', awaiting_approval: 'Awaiting approval', approved: 'Approved (execution disabled)', running: 'Running (simulated)', cancelling: 'Cancelling…', cancelled: 'Cancelled', completed: 'Completed', failed: 'Failed', rejected: 'Rejected' };
const now = () => Date.now();
const BUTTONS = { approve: 'Approve', reject: 'Reject', cancel: 'Cancel' };

export function DevAgentsPanel() {
  const [session] = useState(() => createSession(syntheticTasks()));
  const { tasks } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [error, setError] = useState('');
  const act = (id, event) => {
    try { session.dispatch(id, event, { actor: 'human', at: now() }); setError(''); }
    catch (e) { setError(e.message); }
  };
  return (
    <section aria-label="Developer agents (prototype)" data-testid="dev-agents">
      <p role="status">Prototype · synthetic data · {Object.keys(CAPABILITIES).filter(k => !CAPABILITIES[k]).length} capabilities disabled (execution, repository writes, shell, credentials, network).</p>
      {error && <p role="alert">{error}</p>}
      <ul>
        {tasks.map(task => (
          <li key={task.id} data-state={task.state}>
            <strong>{task.title}</strong> — <span>{LABEL[task.state]}</span>
            <div>{task.summary}</div>
            {availableActions(task).filter(a => BUTTONS[a]).map(a => (
              <button key={a} type="button" onClick={() => act(task.id, a)}>{BUTTONS[a]}</button>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
