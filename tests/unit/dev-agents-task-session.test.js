import { describe, expect, it, vi } from 'vitest';
import { CAPABILITIES, STATES, TaskTransitionError, availableActions, createSession, createTask, isTerminal, transition } from '../../src/dev-agents/task-session.js';
import { syntheticTasks } from '../../src/dev-agents/synthetic-data.js';

const human = { actor: 'human' };

describe('LAS-161 task state machine', () => {
  it('keeps every capability disabled', () => {
    expect(Object.values(CAPABILITIES).every(v => v === false)).toBe(true);
  });

  it('walks draft -> awaiting_approval -> approved -> running -> completed with history, without mutating', () => {
    const t0 = createTask({ id: 'a', title: 'A' });
    const t1 = transition(t0, 'submit');
    expect(t0.state).toBe('draft');
    const t2 = transition(t1, 'approve', human);
    const t3 = transition(t2, 'start', { actor: 'mock' });
    const t4 = transition(t3, 'complete', { actor: 'mock' });
    expect(t4.state).toBe('completed');
    expect(t4.history.map(h => h.to)).toEqual(['draft', 'awaiting_approval', 'approved', 'running', 'completed']);
    expect(t4.simulated).toBe(true);
  });

  it('requires a human for approve/reject', () => {
    const t = transition(createTask({ id: 'a', title: 'A' }), 'submit');
    expect(() => transition(t, 'approve', { actor: 'agent' })).toThrowError(expect.objectContaining({ code: 'approval-required' }));
    expect(() => transition(t, 'reject')).toThrow(TaskTransitionError);
    expect(transition(t, 'reject', human).state).toBe('rejected');
  });

  it('cannot start without approval, nor start for real', () => {
    const draft = createTask({ id: 'a', title: 'A' });
    expect(() => transition(draft, 'start', { actor: 'mock' })).toThrowError(expect.objectContaining({ code: 'illegal' }));
    const approved = transition(transition(draft, 'submit'), 'approve', human);
    expect(() => transition(approved, 'start', human)).toThrowError(expect.objectContaining({ code: 'execution-disabled' }));
  });

  it('cancels immediately before running, and via cancelling while running', () => {
    const approved = transition(transition(createTask({ id: 'a', title: 'A' }), 'submit'), 'approve', human);
    expect(transition(approved, 'cancel', human).state).toBe('cancelled');
    const running = transition(approved, 'start', { actor: 'mock' });
    const cancelling = transition(running, 'cancel', human);
    expect(cancelling.state).toBe('cancelling');
    expect(transition(cancelling, 'cancelled', { actor: 'mock' }).state).toBe('cancelled');
  });

  it('rejects every transition out of terminal states and unknown events', () => {
    const cancelled = transition(createTask({ id: 'a', title: 'A' }), 'cancel', human);
    expect(isTerminal(cancelled.state)).toBe(true);
    for (const e of ['submit', 'approve', 'reject', 'start', 'complete', 'fail', 'cancel', 'cancelled']) {
      expect(() => transition(cancelled, e, human)).toThrow(TaskTransitionError);
    }
    expect(() => transition(cancelled, 'bogus')).toThrowError(expect.objectContaining({ code: 'unknown-event' }));
  });

  it('offers only human-facing actions per state', () => {
    const t = transition(createTask({ id: 'a', title: 'A' }), 'submit');
    expect(availableActions(t).sort()).toEqual(['approve', 'cancel', 'reject']);
  });

  it('session notifies subscribers and rejects unknown ids', () => {
    const session = createSession(syntheticTasks());
    const listener = vi.fn();
    session.subscribe(listener);
    session.dispatch('demo-2', 'approve', human);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().tasks.find(t => t.id === 'demo-2').state).toBe('approved');
    expect(() => session.dispatch('nope', 'cancel', human)).toThrowError(expect.objectContaining({ code: 'not-found' }));
  });

  it('synthetic data covers valid states only', () => {
    const tasks = syntheticTasks();
    expect(tasks.every(t => STATES.includes(t.state))).toBe(true);
    expect(tasks.map(t => t.state)).toEqual(['draft', 'awaiting_approval', 'approved', 'running', 'cancelled']);
  });
});
