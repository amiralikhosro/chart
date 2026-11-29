import { expect, test, type Page } from '@playwright/test';

// Screener and heatmap fetch in the browser, so the API is mocked with page.route.

const NOW = Math.floor(Date.UTC(2026, 10, 28, 12) / 1000);

function row(base: string, i: number, changePct: number) {
  return {
    ticker: `BINANCE:${base}USDT`,
    exchange: 'BINANCE',
    name: `${base} / USDT`,
    base,
    pricePrecision: 2,
    rank: i + 1,
    price: 100 + i,
    changePct,
    changeWeekPct: changePct * 2,
    changeMonthPct: i === 2 ? null : changePct * 3,
    high: 110 + i,
    low: 90 + i,
    volume: 1000,
    quoteVolume: 1e9 / (i + 1),
    updatedAt: NOW,
  };
}

const ROWS = [row('BTC', 0, 1.5), row('ETH', 1, -2.25), row('SOL', 2, 0), row('DOGE', 3, 12)];

async function mockScreener(page: Page) {
  const requests: URLSearchParams[] = [];
  await page.route('**/api/auth/get-session**', (r) => r.fulfill({ json: null }));
  await page.route('**/v1/exchanges', (r) =>
    r.fulfill({
      json: {
        exchanges: [
          { id: 'BINANCE', symbols: 4 },
          { id: 'LBANK', symbols: 2 },
        ],
      },
    }),
  );
  await page.route('**/v1/screener**', (r) => {
    const q = new URL(r.request().url()).searchParams;
    requests.push(q);
    let rows = ROWS.filter((x) => x.ticker.includes((q.get('q') ?? '').toUpperCase()));
    if (q.get('exchange')) rows = rows.filter((x) => x.exchange === q.get('exchange'));
    if (q.get('minChange')) rows = rows.filter((x) => x.changePct >= Number(q.get('minChange')));
    if (q.get('sort') === 'change') {
      rows = [...rows].sort((a, b) =>
        q.get('dir') === 'asc' ? a.changePct - b.changePct : b.changePct - a.changePct,
      );
    }
    r.fulfill({ json: { rows, total: rows.length } });
  });
  return requests;
}

const bodyRows = (page: Page) => page.locator('tbody tr');

test('screener: sortable live table, presets and search kept in the URL', async ({ page }) => {
  const requests = await mockScreener(page);
  await page.goto('/screener');
  await expect(page.getByRole('heading', { name: 'Crypto screener' })).toBeVisible();
  await expect(bodyRows(page)).toHaveCount(4);
  await expect(bodyRows(page).first()).toContainText('BTC/USDT');
  await expect(bodyRows(page).first()).toContainText('+1.50%');
  // Missing history renders as a dash, not 0%.
  await expect(bodyRows(page).nth(2).locator('td').nth(5)).toHaveText('—');
  await expect(page.getByRole('columnheader', { name: /Volume 24h/ })).toHaveAttribute(
    'aria-sort',
    'descending',
  );

  // Sorting by 24h change: descending first, then ascending on a second click.
  await page.getByRole('button', { name: /Chg 24h/ }).click();
  await expect(page).toHaveURL(/sort=change/);
  await expect(bodyRows(page).first()).toContainText('DOGE');
  await page.getByRole('button', { name: /Chg 24h/ }).click();
  await expect(page).toHaveURL(/dir=asc/);
  await expect(bodyRows(page).first()).toContainText('ETH');

  // Gainers preset = positive change, best first.
  await page.getByRole('button', { name: 'Gainers' }).click();
  await expect(page.getByRole('button', { name: 'Gainers' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(bodyRows(page)).toHaveCount(3);
  expect(requests.at(-1)?.get('minChange')).toBe('0');

  // Search, then a reload restores the same screen from the URL.
  await page.getByRole('button', { name: 'Most traded' }).click();
  await expect(page).not.toHaveURL(/minChange/);
  await page.getByRole('searchbox', { name: 'Search symbols' }).fill('eth');
  await page.getByRole('searchbox', { name: 'Search symbols' }).press('Enter');
  await expect(bodyRows(page)).toHaveCount(1);
  await page.reload();
  await expect(page.getByRole('searchbox', { name: 'Search symbols' })).toHaveValue('eth');
  await expect(bodyRows(page)).toHaveCount(1);

  // Exchange filter (LBank has none of the mocked rows).
  await page.getByRole('combobox', { name: 'Exchange' }).selectOption('LBANK');
  await expect(page).toHaveURL(/exchange=LBANK/);
  await expect(page.getByText('No pairs match these filters.')).toBeVisible();
  await page.getByRole('combobox', { name: 'Exchange' }).selectOption('');

  // Row links: the symbol page and the chart workspace on that symbol.
  await expect(page.getByRole('link', { name: /ETH/ }).first()).toHaveAttribute(
    'href',
    '/symbols/BINANCE-ETHUSDT',
  );
  await expect(page.getByRole('link', { name: 'Open ETH chart' })).toHaveAttribute(
    'href',
    '/?symbol=BINANCE%3AETHUSDT',
  );
});

test('heatmap: tiles sized by volume, colored by change, with a hover card', async ({ page }) => {
  await mockScreener(page);
  await page.goto('/heatmap');
  const tiles = page.getByRole('list', { name: /pairs by volume/ }).getByRole('link');
  await expect(tiles).toHaveCount(4);
  const btc = page.getByRole('link', { name: /^BTC: \+1\.50% 24h/ });
  const doge = page.getByRole('link', { name: /^DOGE:/ });
  const area = async (l: typeof btc) => {
    const b = (await l.boundingBox())!;
    return b.width * b.height;
  };
  // BTC has 4× DOGE's volume.
  expect((await area(btc)) / (await area(doge))).toBeGreaterThan(3);

  await btc.hover();
  await expect(page.getByRole('tooltip')).toContainText('BTC/USDT');
  await expect(page.getByRole('tooltip')).toContainText('+3.00%'); // 1W

  // Color by 1M: SOL has no monthly history.
  await page.getByRole('button', { name: '1M', exact: true }).click();
  await expect(page.getByRole('link', { name: /^SOL: no data 1M/ })).toBeVisible();
  await expect(page.getByLabel('Color scale')).toContainText('40%');
});
