// LAS-161: local synthetic tasks for the read-only prototype. Invented data; no real repository,
// issue, credential or person is referenced.
import { createTask, transition } from './task-session.js';

const run = (task, steps) => steps.reduce((t, [event, actor], i) => transition(t, event, { actor, at: i + 1 }), task);

export function syntheticTasks() {
  const t = (id, title, summary) => createTask({ id, title, summary });
  return [
    t('demo-1', 'Draft task (synthetic)', 'Waiting to be submitted for approval.'),
    run(t('demo-2', 'Needs your approval (synthetic)', 'Would change a file in a sample project.'), [['submit', 'system']]),
    run(t('demo-3', 'Approved, not started (synthetic)', 'Approved by a human; execution is disabled.'), [['submit', 'system'], ['approve', 'human']]),
    run(t('demo-4', 'Running (simulated)', 'Simulated progress only; nothing executes.'), [['submit', 'system'], ['approve', 'human'], ['start', 'mock']]),
    run(t('demo-5', 'Cancelled (synthetic)', 'Cancelled before approval.'), [['submit', 'system'], ['cancel', 'human']]),
  ];
}
