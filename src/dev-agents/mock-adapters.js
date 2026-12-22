// LAS-162/163/164: mock contracts for the Codex, Claude Code and Cursor developer agents. PROTOTYPE.
// An adapter turns a vendor's event shape into the one common shape the panel shows. The events below
// are invented examples held in this file: no process is started, no vendor is contacted, and the raw
// shapes are placeholders to be checked against each vendor's documentation before any real adapter.
// Whatever an event asks for beyond text is refused, because every capability is disabled.
import { CAPABILITIES, TaskTransitionError } from './task-session.js';

export const EVENT_TYPES = Object.freeze(['message', 'plan', 'result']);
export class AdapterError extends Error {
  constructor(message, code) { super(message); this.name = 'AdapterError'; this.code = code; }
}

const MAX_TEXT = 2000;
const event = (type, text) => {
  if (!EVENT_TYPES.includes(type) || typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) throw new AdapterError('The agent sent an event this prototype does not understand.', 'invalid-event');
  return Object.freeze({ type, text });
};
const refuse = what => { throw new AdapterError(`The agent asked to ${what}. That capability is disabled in this prototype.`, 'capability-disabled'); };

const adapter = ({ id, label, issue, script, normalize }) => Object.freeze({
  id, label, issue, mock: true, capabilities: CAPABILITIES,
  script: task => script(task.title),
  normalize(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AdapterError('The agent sent an event this prototype does not understand.', 'invalid-event');
    return normalize(raw);
  },
});
const PLAN = title => `Plan for “${title}”: read the task, propose a change, wait for review.`;
const RESULT = 'Synthetic result: nothing was run and no file was changed.';

export const ADAPTERS = Object.freeze([
  adapter({
    id: 'codex', label: 'Codex', issue: 'LAS-162',
    script: title => [{ type: 'item', item: { kind: 'reasoning', text: PLAN(title) } }, { type: 'item', item: { kind: 'message', text: 'Synthetic Codex message.' } }, { type: 'finished', text: RESULT }],
    normalize(raw) {
      if (raw.type === 'finished') return event('result', raw.text);
      if (raw.type !== 'item') return event(null);
      if (raw.item?.kind === 'command') refuse('run a command');
      if (raw.item?.kind === 'patch') refuse('change files');
      return event({ reasoning: 'plan', message: 'message' }[raw.item?.kind], raw.item?.text);
    },
  }),
  adapter({
    id: 'claude-code', label: 'Claude Code', issue: 'LAS-163',
    script: title => [{ role: 'assistant', content: [{ type: 'plan', text: PLAN(title) }] }, { role: 'assistant', content: [{ type: 'text', text: 'Synthetic Claude Code message.' }] }, { role: 'result', content: [{ type: 'text', text: RESULT }] }],
    normalize(raw) {
      if (!['assistant', 'result'].includes(raw.role) || raw.content?.length !== 1) return event(null);
      const [part] = raw.content;
      if (part.type === 'tool') refuse(`use the tool “${String(part.name ?? 'unknown').slice(0, 40)}”`);
      return event(raw.role === 'result' ? 'result' : { plan: 'plan', text: 'message' }[part.type], part.text);
    },
  }),
  adapter({
    id: 'cursor', label: 'Cursor', issue: 'LAS-164',
    script: title => [{ status: 'planning', summary: PLAN(title) }, { status: 'working', summary: 'Synthetic Cursor message.' }, { status: 'done', summary: RESULT }],
    normalize(raw) {
      if (raw.edit || raw.branch) refuse('change the repository');
      if (raw.terminal) refuse('run a command');
      return event({ planning: 'plan', working: 'message', done: 'result' }[raw.status], raw.summary);
    },
  }),
]);
export const adapterById = id => ADAPTERS.find(a => a.id === id) ?? null;

const wait = (ms, signal) => new Promise(resolve => {
  const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', done, { once: true });
});

// Plays an adapter's invented events against one approved task. The state machine still decides: a
// task nobody approved cannot start, and cancelling takes effect before the next event. Aborting the
// signal (the panel closed) stops without any further change. Resolves with how it ended.
export async function simulateRun(session, id, mock, { delayMs = 400, signal, script = null, onEvent = () => {}, now = () => 0 } = {}) {
  if (!ADAPTERS.includes(mock)) throw new AdapterError('Only the mock adapters can be simulated.', 'not-mock');
  const state = () => session.getSnapshot().tasks.find(t => t.id === id)?.state;
  const task = session.dispatch(id, 'start', { actor: 'mock', at: now(), note: `Simulated by ${mock.label}` });
  for (const raw of script ?? mock.script(task)) {
    await wait(delayMs, signal);
    if (signal?.aborted) return 'stopped';
    if (state() === 'cancelling') { session.dispatch(id, 'cancelled', { actor: 'mock', at: now() }); return 'cancelled'; }
    if (state() !== 'running') throw new TaskTransitionError('The simulated task is no longer running.', 'illegal');
    try {
      onEvent(mock.normalize(raw));
    } catch (failure) {
      session.dispatch(id, 'fail', { actor: 'mock', at: now(), note: failure.message });
      onEvent(Object.freeze({ type: 'refused', text: failure.message }));
      return 'failed';
    }
  }
  session.dispatch(id, 'complete', { actor: 'mock', at: now() });
  return 'completed';
}
