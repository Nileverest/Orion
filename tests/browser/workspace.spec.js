import { test, expect } from '@playwright/test';

async function login(page) {
  await page.goto('/');
  await page.getByLabel('Username', { exact: true }).fill('tester');
  await page.getByLabel('Password', { exact: true }).fill('test-password-only');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Workspace overview' })).toBeVisible();
}

test('session choices, two browsers, attachments, settings and cancellation', async ({ page, browser }) => {
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await login(page);
  await page.getByRole('button', { name: 'New session' }).first().click();
  await page.getByLabel('Session name', { exact: true }).fill('Choice workflow');
  await page.getByLabel('Your prompt', { exact: true }).fill('question');
  await page.getByRole('button', { name: 'Create session', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Agent questions' })).toBeVisible();
  const route = page.url();
  const otherContext = await browser.newContext();
  const other = await otherContext.newPage(); await login(other); await other.goto(route);
  await expect(other.getByRole('region', { name: 'Agent questions' })).toBeVisible();
  await page.close(); // The provider remains paused on the server.
  await other.getByRole('radio', { name: 'Green', exact: true }).check();
  await other.getByRole('button', { name: 'Submit answers' }).click();
  await expect(other.locator('.message-assistant')).toContainText('Green');
  await expect(other.locator('.session-header').getByText('Finished', { exact: true })).toBeVisible();
  await other.locator('input[type=file]').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('Browser upload') });
  await expect(other.locator('.attachment-chips')).toContainText('note.txt');
  await other.getByLabel('Message', { exact: true }).fill('attached');
  await other.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(other.locator('.message-assistant').last()).toContainText('received 1 attachments');
  await other.getByRole('button', { name: 'Session settings' }).click();
  await other.getByLabel(/effort/i).selectOption('high');
  await expect(other.locator('.session-subtitle')).toContainText('high effort');
  await other.getByLabel('Message', { exact: true }).fill('wait');
  await other.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(other.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await other.reload();
  await expect(other.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await other.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(other.locator('.session-header').getByText('Cancelled', { exact: true })).toBeVisible();
  await other.screenshot({ path: 'test-results/session-desktop.png', fullPage: true });
  await otherContext.close();
  expect(errors).toEqual([]);
});

test('program job creation, execution, output and pause; real project file preview', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: 'Browser project', exact: true }).click();
  await page.getByRole('button', { name: 'Files', exact: true }).click();
  await page.getByRole('button', { name: 'README.md', exact: true }).click();
  await expect(page.locator('.file-preview')).toContainText('A real file preview.');
  await page.getByRole('link', { name: 'Recurring jobs', exact: true }).click();
  await page.getByRole('button', { name: 'Create job', exact: true }).first().click();
  await page.getByLabel('Job name', { exact: true }).fill('Browser program');
  await page.getByRole('button', { name: /Run a program/ }).click();
  await page.getByLabel('Executable', { exact: true }).fill('/usr/bin/printf');
  await page.getByLabel('Arguments (JSON array)', { exact: true }).fill('["BROWSER_JOB_OK"]');
  await page.getByLabel('Enable this schedule', { exact: true }).uncheck();
  await page.getByRole('dialog').getByRole('button', { name: 'Create job', exact: true }).click();
  const card = page.locator('.job-card').filter({ hasText: 'Browser program' });
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Run now', exact: true }).click();
  await expect(page.locator('.run-output')).toContainText('BROWSER_JOB_OK');
  await page.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await expect(card).toContainText('Paused');
  await page.screenshot({ path: 'test-results/jobs-desktop.png', fullPage: true });
});

test('mobile navigation, dashboard, preferences and no horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await expect(page.getByRole('button', { name: 'Open navigation', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/dashboard-mobile.png', fullPage: true });
  await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Workspace settings', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Light/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
