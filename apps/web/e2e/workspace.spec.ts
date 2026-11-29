import { expect, test, type Page } from '@playwright/test';

// The backend is mocked so this runs in CI without Postgres/Redis/ingest:
// REST via page.route, the gateway via page.routeWebSocket.

const HOUR = 3600;
const END = Math.floor(Date.UTC(2026, 10, 28, 12) / 1000);

function makeBars(count: number, step: number, end = END) {
  return Array.from({ length: count }, (_, i) => {
    const close = 100 + Math.sin(i / 8) * 5 + i * 0.01;
    return {
      time: end - (count - i) * step,
      open: close - 0.5,
      high: close + 1,
      low: close - 1,
      close,
      volume: 1000 + i,
    };
  });
}

const SYMBOLS = [
  {
    id: 1,
    ticker: 'BINANCE:BTCUSDT',
    name: 'BTC / USDT',
    exchange: 'BINANCE',
    assetClass: 'crypto',
    timezone: 'UTC',
    pricePrecision: 2,
  },
  {
    id: 2,
    ticker: 'BINANCE:ETHUSDT',
    name: 'ETH / USDT',
    exchange: 'BINANCE',
    assetClass: 'crypto',
    timezone: 'UTC',
    pricePrecision: 2,
  },
];

async function pickChartType(page: Page, label: string) {
  await page.getByRole('button', { name: /^Chart type:/ }).click();
  await page.getByRole('menuitemradio', { name: label, exact: true }).click();
}

async function mockBackend(page: Page, opts: { session?: object | null } = {}) {
  const barRequests: URL[] = [];
  // Better Auth asks for the session on load; signed out by default.
  await page.route('**/api/auth/get-session**', (r) => r.fulfill({ json: opts.session ?? null }));
  // Alerts (signed in only): an empty list and an idle event stream.
  await page.route('**/v1/alerts/stream', (r) =>
    r.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: 'retry: 60000\n\n',
    }),
  );
  await page.route('**/v1/alerts', (r) => r.fulfill({ json: { alerts: [] } }));
  await page.route('**/health', (r) =>
    r.fulfill({ json: { status: 'ok', checks: { db: 'ok', redis: 'ok' } } }),
  );
  await page.route('**/v1/symbols**', (r) => {
    const q = new URL(r.request().url()).searchParams.get('q') ?? '';
    r.fulfill({ json: { symbols: SYMBOLS.filter((s) => s.ticker.includes(q.toUpperCase())) } });
  });
  await page.route('**/v1/quotes**', (r) =>
    r.fulfill({
      json: {
        quotes: [
          { ticker: 'BINANCE:BTCUSDT', price: 100, dayOpen: 99, changePct: 1.01, time: END },
        ],
      },
    }),
  );
  await page.route('**/v1/bars**', (r) => {
    const url = new URL(r.request().url());
    barRequests.push(url);
    const to = Number(url.searchParams.get('to') ?? END + HOUR);
    const older = url.searchParams.has('to');
    r.fulfill({
      json: {
        ticker: url.searchParams.get('ticker'),
        interval: url.searchParams.get('interval'),
        bars: makeBars(older ? 200 : 300, HOUR, to),
        noMoreData: older,
      },
    });
  });
  let pushBar: (close: number) => void = () => {};
  await page.routeWebSocket(/:4100\/ws/, (ws) => {
    ws.send(JSON.stringify({ op: 'hello', version: 'test' }));
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.op === 'subscribe') ws.send(JSON.stringify({ op: 'subscribed', ...msg }));
    });
    pushBar = (close) =>
      ws.send(
        JSON.stringify({
          op: 'bar',
          ticker: 'BINANCE:BTCUSDT',
          interval: '1D',
          closed: false,
          bar: { time: END, open: 99, high: close, low: 98, close, volume: 5 },
        }),
      );
  });
  return { barRequests, push: (close: number) => pushBar(close) };
}

test('workspace: live data, symbol search, history paging, theme', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const backend = await mockBackend(page);

  await page.goto('/');
  await expect(page.getByTestId('realtime-status')).toContainText('Live');
  await expect(page.getByTestId('chart').locator('canvas').first()).toBeVisible();
  await expect(page.getByTestId('legend')).toContainText('BTCUSDT · 1h');

  // Watchlist: REST snapshot, then a live 1D update.
  await expect(page.getByTestId('last-BINANCE:BTCUSDT')).toHaveText('100.00');
  backend.push(123.45);
  await expect(page.getByTestId('last-BINANCE:BTCUSDT')).toHaveText('123.45');

  // Typing opens symbol search pre-filled (no doubled first character).
  await page.getByTestId('chart').click();
  await page.keyboard.type('ETH');
  await expect(page.getByRole('combobox', { name: 'Search symbol' })).toHaveValue('ETH');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('legend')).toContainText('ETHUSDT · 1h');

  // Dragging right scrolls into the past and requests an older page with `to`.
  const box = (await page.getByTestId('chart').boundingBox())!;
  for (let i = 0; i < 5; i++) {
    await page.mouse.move(box.x + 100, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 100, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
  }
  await expect.poll(() => backend.barRequests.some((u) => u.searchParams.has('to'))).toBe(true);

  // Indicators: Volume is on by default (own pane); adding RSI adds another pane,
  // removing it from the legend takes the pane away again. Heikin Ashi renders.
  const panes = () => page.getByTestId('chart').locator('table tr').count();
  await expect.poll(panes).toBeGreaterThanOrEqual(3); // price + volume panes + time axis
  const before = await panes();
  await page.getByRole('button', { name: 'Indicators' }).click();
  await page
    .getByRole('dialog', { name: 'Indicators' })
    .getByRole('button', { name: /^Relative Strength Index/ })
    .click();
  await page.keyboard.press('Escape');
  // Each pane also adds a separator row, so assert growth rather than an exact count.
  await expect.poll(panes).toBeGreaterThan(before);
  await page.getByRole('button', { name: 'Remove Relative Strength Index (14)' }).click();
  await expect.poll(panes).toBe(before);
  await pickChartType(page, 'Heikin Ashi');
  await expect(page.getByRole('button', { name: 'Chart type: Heikin Ashi' })).toBeVisible();

  // Interval + theme persist across reload.
  await page.getByRole('button', { name: '4h', exact: true }).click();
  await page.getByRole('button', { name: /light theme/i }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.getByTestId('legend')).toContainText('ETHUSDT · 4h');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await page.screenshot({ path: 'test-results/workspace.png' });
  expect(errors).toEqual([]);
});

test('deep link: /?symbol= opens that symbol, then leaves a clean URL; nav reaches the market pages', async ({
  page,
}) => {
  await mockBackend(page);
  await page.route('**/v1/screener**', (r) => r.fulfill({ json: { rows: [], total: 0 } }));
  await page.goto('/?symbol=BINANCE%3AETHUSDT');
  await expect(page.getByTestId('legend')).toContainText('ETHUSDT · 1h');
  await expect(page).toHaveURL(/\/$/);
  // An invalid symbol is ignored.
  await page.goto('/?symbol=%3Cscript%3E');
  await expect(page.getByTestId('legend')).toContainText('ETHUSDT · 1h');

  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Chart' })).toHaveAttribute('aria-current', 'page');
  await nav.getByRole('link', { name: 'Screener' }).click();
  await expect(page.getByRole('heading', { name: 'Crypto screener' })).toBeVisible();
  await expect(page.getByText('No pairs match these filters.')).toBeVisible();
});

test('drawing tools: create, style, drag, delete; drawings follow the symbol across intervals', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('realtime-status')).toContainText('Live');
  await expect(page.getByTestId('chart').locator('canvas').first()).toBeVisible();

  const stored = () =>
    page.evaluate(
      () =>
        (JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.drawings?.[
          'BINANCE:BTCUSDT'
        ] ?? []) as {
          id: string;
          tool: string;
          points: { time: number; price: number }[];
          style: { color: string };
        }[],
    );
  const box = (await page.getByTestId('chart').boundingBox())!;
  const at = (fx: number, fy: number) => ({
    x: box.x + box.width * fx,
    y: box.y + box.height * fy,
  });

  // Trend line: two clicks, then the tool returns to the cursor and the drawing is selected.
  await page.getByRole('button', { name: 'Trend line' }).click();
  for (const [fx, fy] of [
    [0.3, 0.3],
    [0.6, 0.5],
  ] as const) {
    const p = at(fx, fy);
    await page.mouse.click(p.x, p.y);
  }
  await expect.poll(async () => (await stored()).length).toBe(1);
  await expect(page.getByRole('button', { name: 'Cursor' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('toolbar', { name: 'Drawing properties' })).toBeVisible();

  // Style change persists.
  await page.getByRole('button', { name: 'Color #e5484d' }).click();
  await expect.poll(async () => (await stored())[0]?.style.color).toBe('#e5484d');

  // Drag by the middle moves both points (in time and price).
  const before = (await stored())[0]!.points;
  const mid = at(0.45, 0.4);
  await page.mouse.move(mid.x, mid.y);
  await page.mouse.down();
  await page.mouse.move(mid.x + 80, mid.y + 40, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await stored())[0]!.points[0]!.time).not.toBe(before[0]!.time);

  // Escape deselects; clicking the line selects it again; Delete removes it.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('toolbar', { name: 'Drawing properties' })).toBeHidden();
  await page.getByRole('button', { name: 'More lines tools' }).click();
  await page.getByRole('menuitem', { name: 'Horizontal line' }).click();
  const h = at(0.5, 0.7);
  await page.mouse.click(h.x, h.y);
  await expect.poll(async () => (await stored()).length).toBe(2);

  // Drawings belong to the symbol, not the interval.
  await page.getByRole('button', { name: '4h', exact: true }).click();
  await expect.poll(async () => (await stored()).length).toBe(2);
  await page.keyboard.press('Delete'); // the new horizontal line is still selected
  await expect.poll(async () => (await stored()).map((d) => d.tool)).toEqual(['trend-line']);

  expect(errors).toEqual([]);
});

test('signed in: the workspace autosaves to the account layout and adopts server conflicts', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    // The browser logs the deliberate 409 below as a failed resource; that one is expected.
    if (m.type() === 'error' && !m.text().includes('status of 409')) errors.push(m.text());
  });
  const now = new Date().toISOString();
  await mockBackend(page, {
    session: {
      user: {
        id: 'u1',
        name: 'Test',
        email: 'test@example.test',
        emailVerified: false,
        createdAt: now,
        updatedAt: now,
      },
      session: {
        id: 's1',
        userId: 'u1',
        token: 't',
        expiresAt: now,
        createdAt: now,
        updatedAt: now,
      },
    },
  });
  const id = '00000000-0000-4000-8000-000000000001';
  let server = {
    id,
    name: 'My layout',
    version: 1,
    updatedAt: now,
    state: {
      ticker: 'BINANCE:ETHUSDT',
      interval: '1h',
      seriesKind: 'candles',
      watchlist: ['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT'],
      studies: [{ uid: 'volume', type: 'volume', params: {} }],
      drawings: {},
      drawingStyle: { color: '#2f8cf0', width: 2, dash: 'solid' },
      magnet: false,
    },
  };
  const puts: { version: number; state?: { charts: { interval: string }[] } }[] = [];
  let conflictOnce = false;
  await page.route('**/v1/layouts/bootstrap', (r) =>
    r.fulfill({
      json: {
        created: false,
        layouts: [{ id, name: server.name, version: server.version, updatedAt: now }],
      },
    }),
  );
  await page.route(`**/v1/layouts/${id}`, async (r) => {
    if (r.request().method() === 'GET') return r.fulfill({ json: server });
    const body = r.request().postDataJSON();
    puts.push(body);
    if (conflictOnce) {
      conflictOnce = false;
      // The stored copy is v2 by now (the client saved it): change its chart's interval.
      const current = server.state as unknown as { charts: { interval: string }[] };
      server = {
        ...server,
        version: server.version + 5,
        state: {
          ...current,
          charts: [{ ...current.charts[0]!, interval: '1D' }],
        } as unknown as typeof server.state,
      };
      return r.fulfill({ status: 409, json: { error: 'conflict', current: server } });
    }
    server = { ...server, ...body, version: server.version + 1 };
    return r.fulfill({ json: server });
  });

  await page.goto('/');
  // The account layout replaces the local workspace on sign-in.
  await expect(page.getByTestId('legend')).toContainText('ETHUSDT · 1h');
  await expect(page.getByRole('button', { name: 'Layout: My layout' })).toBeVisible();

  await page.getByRole('button', { name: '4h', exact: true }).click();
  await expect.poll(() => puts.at(-1)?.state?.charts[0]?.interval, { timeout: 5000 }).toBe('4h');
  expect(puts.at(-1)?.version).toBe(1);
  await expect(page.getByTestId('save-status')).toHaveText('Saved');

  // Another device saved first: the 409's server copy wins (no blind retry).
  conflictOnce = true;
  await page.getByRole('button', { name: '15m', exact: true }).click();
  await expect(page.getByTestId('legend')).toContainText('ETHUSDT · 1D', { timeout: 5000 });
  const count = puts.length;
  await page.waitForTimeout(1500);
  expect(puts.length).toBe(count); // adopting the server copy does not echo a save

  expect(errors).toEqual([]);
});

test('multi-chart: grid, activation, symbol sync on, interval sync off', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('realtime-status')).toContainText('Live');

  await page.getByRole('button', { name: 'Chart layout' }).click();
  await page.getByRole('button', { name: 'Two charts side by side' }).click();
  await page.getByRole('checkbox', { name: 'Symbol' }).check();
  await page.keyboard.press('Escape');
  await page.mouse.click(5, 5);

  const legends = page.getByTestId('legend');
  await expect(legends).toHaveCount(2);
  await expect(legends.nth(0)).toContainText('BTCUSDT · 1h');
  await expect(legends.nth(1)).toContainText('BTCUSDT · 1h');

  // Symbol sync: changing the active chart's symbol changes both.
  await page.getByTestId('chart').nth(0).click();
  await page.keyboard.type('ETH');
  await page.keyboard.press('Enter');
  await expect(legends.nth(0)).toContainText('ETHUSDT');
  await expect(legends.nth(1)).toContainText('ETHUSDT');

  // Interval sync off: only the chart activated by the click changes.
  await page.getByTestId('chart').nth(1).click();
  await expect(page.locator('[data-chart-id][data-active="true"]')).toHaveCount(1);
  await page.getByRole('button', { name: '4h', exact: true }).click();
  await expect(legends.nth(1)).toContainText('ETHUSDT · 4h');
  await expect(legends.nth(0)).toContainText('ETHUSDT · 1h');

  // Back to one chart keeps the active one; the grid survives a reload.
  await page.getByRole('button', { name: 'Chart layout' }).click();
  await page.getByRole('button', { name: 'Four charts' }).click();
  await page.mouse.click(5, 5);
  await expect(legends).toHaveCount(4);
  await page.reload();
  await expect(page.getByTestId('legend')).toHaveCount(4);

  expect(errors).toEqual([]);
});

test('analysis: compare, volume profile, shortcuts, bar replay', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText('BTCUSDT · 1h');

  // Compare with ETH: a chip appears and can be removed.
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Search symbol' })).toHaveAttribute(
    'placeholder',
    'Compare with…',
  );
  await page.keyboard.type('ETH');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('list', { name: 'Compared symbols' })).toContainText('ETHUSDT');
  await page.getByRole('button', { name: 'Stop comparing ETHUSDT' }).click();
  await expect(page.getByRole('list', { name: 'Compared symbols' })).toHaveCount(0);

  // Volume profile is an indicator like any other.
  await page.getByRole('button', { name: 'Indicators' }).click();
  await page
    .getByRole('dialog', { name: 'Indicators' })
    .getByRole('button', { name: /^Volume Profile/ })
    .click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('list', { name: 'Active indicators' })).toContainText('VPVR 24 70');

  // Alt+T picks the trend line tool; Escape returns to the cursor.
  await page.getByTestId('chart').click();
  await page.keyboard.press('Alt+KeyT');
  await expect(page.getByRole('button', { name: 'Trend line' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Cursor' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Replay: pick a bar, step forward, exit back to live.
  await page.getByRole('button', { name: 'Replay', exact: true }).click();
  const box = (await page.getByTestId('chart').boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.4);
  const toolbar = page.getByRole('toolbar', { name: 'Bar replay' });
  await expect(toolbar).toBeVisible();
  const before = await page.getByTestId('replay-progress').textContent();
  await toolbar.getByRole('button', { name: 'Step forward', exact: true }).click();
  await expect(page.getByTestId('replay-progress')).not.toHaveText(before!);
  await toolbar.getByRole('button', { name: 'Exit replay', exact: true }).click();
  await expect(toolbar).toBeHidden();

  expect(errors).toEqual([]);
});

test('scripts: write with live diagnostics, add to chart, open from the library', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockBackend(page);
  await page.route('**/v1/scripts/public**', (r) => r.fulfill({ json: { scripts: [] } }));
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText('BTCUSDT · 1h');

  await page.getByRole('button', { name: 'Script', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Script source' });
  await editor.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('indicator "Demo" (overlay: true)\nlet m = ta.sma(close, 10\nplot(m)\n');
  await expect(page.getByTestId('script-status')).toHaveText('1 error');
  await expect(page.getByRole('list', { name: 'Problems' })).toContainText('3:1');

  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(
    'indicator "Demo" (overlay: true)\nlet len = input.int("Length", 10)\nplot(ta.sma(close, len), "MA")\n',
  );
  await expect(page.getByTestId('script-status')).toHaveText('No errors');
  await page.getByRole('button', { name: 'Add to chart' }).click();
  const chips = page.getByRole('list', { name: 'Active indicators' });
  await expect(chips).toContainText('Demo 10');
  await expect(page.getByRole('button', { name: 'Update on chart' })).toBeVisible();

  // Script inputs are editable like any indicator's.
  await page.getByRole('button', { name: 'Settings for Demo (10)' }).click();
  await page.getByRole('dialog', { name: 'Demo settings' }).getByRole('spinbutton').fill('25');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(chips).toContainText('Demo 25');

  // Library: add a built-in script straight onto the chart.
  await page.getByRole('button', { name: 'Open…' }).click();
  await page.getByRole('textbox', { name: 'Search scripts' }).fill('Donchian');
  await page.getByRole('button', { name: 'Add Donchian Channels to chart' }).click();
  await expect(chips).toContainText('Donchian 20');

  expect(errors).toEqual([]);
});

test('strategy tester: a library strategy trades, reports metrics and the equity curve', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockBackend(page);
  await page.route('**/v1/scripts/public**', (r) => r.fulfill({ json: { scripts: [] } }));
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText('BTCUSDT · 1h');

  await page.getByRole('button', { name: 'Script', exact: true }).click();
  await page.getByRole('button', { name: 'Open…' }).click();
  await page.getByRole('textbox', { name: 'Search scripts' }).fill('MA Cross');
  // Open in the editor, then add from there: strategies switch the panel to the tester.
  await page.getByRole('button', { name: /^MA Cross strategy/ }).click();
  await page.getByRole('button', { name: 'Add to chart' }).click();
  await expect(page.getByRole('tab', { name: 'Strategy tester' })).toHaveAttribute(
    'aria-selected',
    'true',
  );

  const metrics = page.getByTestId('strategy-metrics');
  await expect(metrics).toContainText('Net profit');
  await expect(metrics).toContainText('Closed trades');
  await expect
    .poll(() => page.getByRole('table', { name: 'Trades' }).locator('tbody tr').count())
    .toBeGreaterThan(0);
  await expect(page.getByRole('img', { name: /^Equity from/ })).toBeVisible();

  expect(errors).toEqual([]);
});
