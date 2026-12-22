import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CAPABILITIES, availableActions, createSession } from './task-session.js';
import { ADAPTERS, adapterById, simulateRun } from './mock-adapters.js';
import { syntheticTasks } from './synthetic-data.js';

// LAS-161–164: Developer Agents over synthetic tasks. Only approve / reject / cancel requests reach
// the state machine, and only a person may approve. "Simulate" plays invented events of a mock
// adapter. Nothing executes and nothing leaves the page.
const LABEL = { draft: 'Draft', awaiting_approval: 'Awaiting approval', approved: 'Approved (execution disabled)', running: 'Running (simulated)', cancelling: 'Cancelling…', cancelled: 'Cancelled', completed: 'Completed (simulated)', failed: 'Failed (simulated)', rejected: 'Rejected' };
const BUTTONS = { approve: 'Approve', reject: 'Reject', cancel: 'Cancel' };
const now = () => Date.now();

export function DevAgentsPanel() {
  const [session] = useState(() => createSession(syntheticTasks()));
  const { tasks } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [agent, setAgent] = useState(ADAPTERS[0].id);
  const [events, setEvents] = useState({}); // task id → { agent, list }
  const [error, setError] = useState('');
  const runs = useRef(new Map()); // task id → AbortController
  useEffect(() => { const all = runs.current; return () => all.forEach(run => run.abort()); }, []);

  function act(id, event) {
    try {
      const task = session.dispatch(id, event, { actor: 'human', at: now() });
      // The sample task that is shown as already running has no simulation behind it to stop.
      if (task.state === 'cancelling' && !runs.current.has(id)) session.dispatch(id, 'cancelled', { actor: 'mock', at: now() });
      setError('');
    } catch (e) { setError(e.message); }
  }
  async function simulate(id) {
    const mock = adapterById(agent);
    const run = new AbortController();
    runs.current.set(id, run);
    setError('');
    setEvents(all => ({ ...all, [id]: { agent: mock.label, list: [] } }));
    try {
      await simulateRun(session, id, mock, { signal: run.signal, now, onEvent: e => setEvents(all => ({ ...all, [id]: { ...all[id], list: [...all[id].list, e] } })) });
    } catch (e) { setError(e.message); }
    finally { runs.current.delete(id); }
  }

  return (
    <section aria-label="Developer agents (prototype)" data-testid="dev-agents" className="dev-agents">
      <p className="analysis-note">Prototype with invented tasks. {Object.values(CAPABILITIES).every(v => !v) ? 'Execution, repository writes, shell, credentials and network are all disabled.' : ''} No agent is connected.</p>
      <label>Mock agent <select value={agent} onChange={e => setAgent(e.target.value)}>{ADAPTERS.map(a => <option key={a.id} value={a.id}>{a.label} (mock)</option>)}</select></label>
      {error && <p role="alert">{error}</p>}
      <ul>
        {tasks.map(task => (
          <li key={task.id} data-state={task.state} aria-label={task.title}>
            <strong>{task.title}</strong> <span className="tag">{LABEL[task.state]}</span>
            <p className="fine-print">{task.summary}</p>
            {events[task.id]?.list.length > 0 && <ol aria-label={`Simulated events, ${events[task.id].agent}`}>{events[task.id].list.map((e, i) => <li key={i}><span className="tag">{e.type}</span> {e.text}</li>)}</ol>}
            <span className="proposal-buttons">
              {task.state === 'approved' && <button type="button" onClick={() => simulate(task.id)}>Simulate</button>}
              {availableActions(task).filter(a => BUTTONS[a]).map(a => <button key={a} type="button" onClick={() => act(task.id, a)}>{BUTTONS[a]}</button>)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Opened from the page footer; the tasks start afresh each time.
export function DevAgentsDialog() {
  const dialog = useRef(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="link" onClick={() => { setOpen(true); dialog.current.showModal(); }}>Developer agents (prototype)</button>
      <dialog ref={dialog} className="analysis-dialog" aria-labelledby="dev-agents-title" onClose={() => setOpen(false)}>
        <div className="account-heading">
          <h2 id="dev-agents-title">Developer agents</h2>
          <button className="dialog-close" onClick={() => dialog.current.close()} aria-label="Close developer agents">×</button>
        </div>
        {open && <DevAgentsPanel />}
      </dialog>
    </>
  );
}
