import { test, expect } from '@playwright/test';

// #136 (LAS-161–164): the prototype panel over invented tasks. Nothing executes and nothing is sent.
test('a task runs in the mock only after approval, can be cancelled, and starts afresh when reopened', async ({ page }) => {
  await page.goto('/');
  const requests = [];
  const open = page.getByRole('button', { name: 'Developer agents (prototype)' });
  const dialog = page.getByRole('dialog', { name: 'Developer agents' });
  page.on('request', request => requests.push(request.url()));
  await open.click();
  await expect(dialog).toContainText('No agent is connected.');
  await expect(dialog.getByRole('combobox', { name: 'Mock agent' })).toContainText('(mock)');
  const waiting = dialog.locator('li[data-state="awaiting_approval"]').first();
  await expect(waiting.getByRole('button', { name: 'Simulate' })).toHaveCount(0);
  const task = dialog.getByRole('listitem', { name: await waiting.getAttribute('aria-label') });
  await task.getByRole('button', { name: 'Approve' }).click();
  await task.getByRole('button', { name: 'Simulate' }).click();
  await expect(task).toHaveAttribute('data-state', 'completed');
  await expect(task).toContainText('nothing was run and no file was changed');
  const other = dialog.locator('li[data-state="approved"]').first();
  const second = dialog.getByRole('listitem', { name: await other.getAttribute('aria-label') });
  await second.getByRole('button', { name: 'Simulate' }).click();
  await second.getByRole('button', { name: 'Cancel' }).click();
  await expect(second).toHaveAttribute('data-state', 'cancelled');
  await dialog.getByRole('button', { name: 'Close developer agents' }).click();
  await expect(open).toBeFocused();
  await open.click();
  await expect(task).toHaveAttribute('data-state', 'awaiting_approval');
  expect(requests).toEqual([]);
});
