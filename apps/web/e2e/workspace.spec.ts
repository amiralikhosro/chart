import { expect, test } from '@playwright/test';

test('workspace renders a chart and switches series/theme without errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    // The API may be offline in CI; only app errors fail the test.
    if (m.type() === 'error' && !m.text().includes('localhost:4000')) errors.push(m.text());
  });

  await page.goto('/');
  const canvas = page.locator('main canvas').first();
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box?.width).toBeGreaterThan(300);
  expect(box?.height).toBeGreaterThan(200);

  for (const label of ['Bars', 'Line', 'Area', 'Candles']) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await expect(page.getByRole('button', { name: label, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  }
  await page.getByRole('button', { name: '1D' }).click();
  await page.getByRole('button', { name: /light theme/i }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await page.screenshot({ path: 'test-results/workspace.png' });
  expect(errors).toEqual([]);
});
