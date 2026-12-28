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

test('response details stay between the right messages through approval, follow-up and reload', async ({ page }) => {
  await login(page);
  await page.getByRole('button', { name: 'New session' }).first().click();
  await page.getByLabel('Your prompt', { exact: true }).fill('Run a search and ask permission');
  await page.getByRole('button', { name: 'Create session', exact: true }).click();

  const approval = page.getByRole('region', { name: 'Approval request' });
  const rows = page.locator('.transcript > :is(.message, .event-details)');
  const bars = page.locator('.event-details > summary');
  const searchBar = bars.nth(1);
  const search = page.getByText('Web search', { exact: true });
  await expect(approval).toBeVisible();
  await expect(rows).toContainText([
    'Run a search and ask permission', 'Response details', 'I’ll check the documentation.', 'Response details',
  ]);
  await expect(bars).toHaveCount(2);
  await expect(search).toBeHidden();
  await bars.first().press('Enter');
  await expect(page.getByText('Background worker')).toBeVisible();
  await expect(search).toBeHidden();
  await searchBar.click();
  await expect(page.getByText('Raw provider event')).toBeVisible();
  await expect(page.getByText('Guide found')).toBeHidden();
  await search.click();
  await bars.first().click();
  await expect(page.getByText('Guide found')).toBeVisible();

  await approval.getByRole('button', { name: 'Allow' }).click();
  const firstTurn = [
    'Run a search and ask permission', 'Response details', 'I’ll check the documentation.',
    'Response details', 'Reply:', 'Response details',
  ];
  await expect(rows).toContainText(firstTurn);
  await expect(bars).toHaveCount(3);
  await expect(page.getByText('Guide found')).toBeVisible();
  await expect(page.getByText('Read', { exact: true })).toBeVisible();
  await expect(page.getByText('Turn usage')).toBeHidden();
  await searchBar.click();
  await expect(page.getByText('Guide found')).toBeHidden();
  await bars.last().click();
  await page.getByText('Turn usage').click();
  await expect(page.getByText(/"inputTokens": 17/)).toBeVisible();
  await bars.last().click();
  await expect(page.getByText(/26 tokens/)).toHaveCount(0);
  await expect(page.locator('.message-assistant')).toHaveCount(2);

  await page.getByLabel('Message', { exact: true }).fill('Follow up');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const sequence = [...firstTurn, 'Follow up', 'Response details', 'Reply: Follow up', 'Response details'];
  await expect(rows).toContainText(sequence);
  await expect(bars).toHaveCount(5);
  await expect(page.getByText('Turn usage')).toBeHidden();
  await bars.last().click();
  await expect(page.getByText('Read', { exact: true })).toBeHidden();
  await expect(page.getByText('Turn usage')).toBeVisible();
  await expect(page.getByText(/Session total/)).toContainText('52 tokens');
  await expect(search).toBeHidden();

  await page.reload();
  await expect(rows).toContainText(sequence);
  await expect(page.locator('.event-details[open]')).toHaveCount(0);
  await expect(page.getByText('Turn usage')).toBeHidden();
  await page.setViewportSize({ width: 320, height: 720 });
  await searchBar.click();
  await search.click();
  await expect(page.getByText('Guide found')).toBeVisible();
  expect(await page.locator('.transcript-scroll').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('Codex session links and response details render structured thread status', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await login(page);
  const [project] = await (await page.request.get('/api/projects')).json();
  const response = await page.request.post('/api/sessions', {
    data: { projectId: project.id, provider: 'codex', prompt: 'Check the project' },
  });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();

  await page.goto(`/#/sessions/${session.id}`);
  const reply = page.locator('.message-assistant');
  await expect(reply).toContainText('Reply: Check the project');
  await page.reload();
  await expect(reply).toContainText('Reply: Check the project');
  await page.locator('.event-details > summary').first().click();
  const event = page.locator('.event-provider');
  await expect(event.locator('.event-state')).toHaveText('active');
  await event.locator('summary').click();
  await expect(event.locator('pre')).toContainText('"activeFlags": []');
  await expect(reply).toBeVisible();
  expect(errors).toEqual([]);
});

test('delete from project and recent lists without opening the session or losing the filter', async ({ page }) => {
  await login(page);
  const [project] = await (await page.request.get('/api/projects')).json();
  async function create(title, prompt) {
    const response = await page.request.post('/api/sessions', {
      data: { projectId: project.id, provider: 'claude', title, prompt },
    });
    expect(response.ok()).toBeTruthy();
    return response.json();
  }
  const first = await create('Review draft', 'review');
  await create('Review notes');
  const waiting = await create('Review question', 'question');
  const recent = page.getByRole('navigation', { name: 'Recent sessions' });
  const sessionLink = (container, title) => container.getByRole('link', { name: new RegExp(title) });
  const trash = (container, title) => container.getByRole('button', { name: `Delete session “${title}”` });
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: 'Delete session', exact: true });
  await page.getByRole('navigation', { name: 'Projects' }).getByRole('link', { name: /^Browser project/ }).click();
  const projectList = page.locator('.project-sessions');
  const filter = page.getByLabel('Search project sessions');
  await filter.fill('Review');
  await expect(sessionLink(projectList, waiting.title)).toContainText('Needs input');
  await expect(sessionLink(recent, waiting.title)).toBeVisible();
  await expect(trash(projectList, waiting.title)).toHaveCount(0);
  await expect(trash(recent, waiting.title)).toHaveCount(0);
  const projectUrl = page.url();
  await trash(projectList, first.title).click();
  await expect(page).toHaveURL(projectUrl);
  await expect(dialog).toContainText(first.title);
  await expect(dialog).toContainText('stay on disk');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(sessionLink(projectList, first.title)).toBeVisible();
  await trash(projectList, first.title).click();
  await confirm.click();
  await expect(sessionLink(projectList, first.title)).toHaveCount(0);
  await expect(sessionLink(recent, first.title)).toHaveCount(0);
  await expect(filter).toHaveValue('Review');
  await expect(page).toHaveURL(projectUrl);
  expect((await page.request.get(`/api/sessions/${first.id}`)).status()).toBe(404);

  await page.getByRole('link', { name: 'Overview', exact: true }).click();
  const dashboard = page.locator('.sessions-panel');
  await expect(trash(dashboard, waiting.title)).toHaveCount(0);
  await trash(dashboard, 'Review notes').click();
  await confirm.click();
  await expect(sessionLink(dashboard, 'Review notes')).toHaveCount(0);
  await expect(sessionLink(dashboard, waiting.title)).toBeVisible();
  await page.request.post(`/api/sessions/${waiting.id}/stop`);
  await sessionLink(recent, waiting.title).click();
  await expect(page.locator('.session-header')).toContainText('Cancelled');
  await page.setViewportSize({ width: 320, height: 720 });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await trash(recent, waiting.title).click();
  await expect(dialog).toContainText(waiting.title);
  await confirm.click();
  await expect(page).toHaveURL(projectUrl);
  await expect(projectList).toBeVisible();
  await expect(sessionLink(projectList, waiting.title)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('deletion is refused if a session starts after the confirmation opens', async ({ page }) => {
  await login(page);
  const [project] = await (await page.request.get('/api/projects')).json();
  const response = await page.request.post('/api/sessions', {
    data: { projectId: project.id, provider: 'codex', title: 'Busy during confirmation' },
  });
  const { id } = await response.json();
  await page.goto(`/#/sessions/${id}`);
  const header = page.locator('.session-header');
  const dialog = page.getByRole('dialog');
  await header.getByRole('button', { name: 'Delete session', exact: true }).click();
  const route = `/api/sessions/${id}`;
  const start = await page.request.post(`${route}/messages`, { data: { text: 'wait' } });
  expect(start.status()).toBe(202);
  await dialog.getByRole('button', { name: 'Delete session' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Stop the session');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(header).toContainText('Running');
  await expect(header.getByRole('button', { name: 'Delete session' })).toHaveCount(0);
  await page.request.post(`${route}/stop`);
  await expect(header).toContainText('Cancelled');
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
