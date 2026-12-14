// LAS-161: Developer Agents task/session state machine. PROTOTYPE, pure and local.
// Nothing here executes work: there is no shell, repository write, credential access or network
// dispatch. Transitions only change an in-memory record. Real execution stays disabled until a later,
// separately approved issue (see LAS-162/163/164 mock contracts, coordinated with LAS-165).

export const CAPABILITIES = Object.freeze({ execution: false, repositoryWrite: false, shell: false, credentials: false, network: false });

export const STATES = Object.freeze(['draft', 'awaiting_approval', 'approved', 'running', 'cancelling', 'cancelled', 'completed', 'failed', 'rejected']);
export const TERMINAL = Object.freeze(['cancelled', 'completed', 'failed', 'rejected']);

// event -> { from state -> to state }
const TRANSITIONS = Object.freeze({
  submit: { draft: 'awaiting_approval' },
  approve: { awaiting_approval: 'approved' },
  reject: { awaiting_approval: 'rejected' },
  start: { approved: 'running' },
  complete: { running: 'completed' },
  fail: { running: 'failed', cancelling: 'failed' },
  cancel: { draft: 'cancelled', awaiting_approval: 'cancelled', approved: 'cancelled', running: 'cancelling' },
  cancelled: { cancelling: 'cancelled' },
});

export class TaskTransitionError extends Error {
  constructor(message, code) { super(message); this.name = 'TaskTransitionError'; this.code = code; }
}

export const isTerminal = state => TERMINAL.includes(state);

// Pure: returns a new task record or throws TaskTransitionError. Never mutates the input.
export function transition(task, event, { actor = 'system', at = 0, note = '' } = {}) {
  const table = TRANSITIONS[event];
  if (!table) throw new TaskTransitionError(`Unknown event "${event}".`, 'unknown-event');
  const next = table[task.state];
  if (!next) throw new TaskTransitionError(`"${event}" is not allowed while the task is ${task.state}.`, 'illegal');
  if ((event === 'approve' || event === 'reject') && actor !== 'human') {
    throw new TaskTransitionError('Only a human can approve or reject a task.', 'approval-required');
  }
  if (event === 'start' && !CAPABILITIES.execution) {
    // Prototype: running is only reachable through the mock adapters' simulated clock, flagged simulated.
    if (actor !== 'mock') throw new TaskTransitionError('Execution is disabled in this prototype.', 'execution-disabled');
  }
  return { ...task, state: next, history: [...task.history, { event, from: task.state, to: next, actor, at, note }] };
}

export function createTask({ id, title, summary = '', at = 0 }) {
  if (!id || !title) throw new TaskTransitionError('A task needs an id and a title.', 'invalid');
  return { id, title, summary, state: 'draft', simulated: true, history: [{ event: 'create', from: null, to: 'draft', actor: 'human', at, note: '' }] };
}

// Which actions a read-only UI may offer for a state (all are requests to the state machine only).
export function availableActions(task) {
  return Object.keys(TRANSITIONS).filter(e => e !== 'cancelled' && e !== 'fail' && e !== 'complete' && e !== 'start' && TRANSITIONS[e][task.state]);
}

// Session = ordered list of tasks with a store-style subscription (usable with useSyncExternalStore).
export function createSession(tasks = []) {
  let state = Object.freeze({ tasks: Object.freeze([...tasks]) });
  const listeners = new Set();
  const set = next => { state = Object.freeze({ tasks: Object.freeze(next) }); listeners.forEach(l => l()); };
  return {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    dispatch(id, event, meta) {
      const index = state.tasks.findIndex(t => t.id === id);
      if (index < 0) throw new TaskTransitionError(`No task "${id}".`, 'not-found');
      const updated = transition(state.tasks[index], event, meta);
      set(state.tasks.map((t, i) => (i === index ? updated : t)));
      return updated;
    },
  };
}
