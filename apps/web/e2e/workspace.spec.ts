import { expect, test, type Page } from '@playwright/test';

// The backend is mocked so this runs in CI without Postgres/Redis/ingest:
// REST via page.route, the gateway via page.routeWebSocket.

const HOUR = 3600;
const END = Math.floor(Date.UTC(2026, 10, 28, 12) / 1000);
const END_ISO = new Date(END * 1000).toISOString();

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
    id: 3,
    ticker: 'OKX:BTCUSDT',
    name: 'BTC / USDT',
    exchange: 'OKX',
    assetClass: 'crypto',
    timezone: 'UTC',
    pricePrecision: 2,
  },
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
  // Account settings (signed in only): none saved yet; saves echo back.
  await page.route('**/v1/settings', (r) =>
    r.request().method() === 'PUT'
      ? r.fulfill({ json: { ...r.request().postDataJSON(), updatedAt: new Date(0).toISOString() } })
      : r.fulfill({ json: { settings: null, updatedAt: null } }),
  );
  // Alerts (signed in only): an empty list and an idle event stream.
  await page.route('**/v1/alerts/stream', (r) =>
    r.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: 'retry: 60000\n\n',
    }),
  );
  await page.route('**/v1/alerts', (r) => r.fulfill({ json: { alerts: [] } }));
  // Paper trading (signed in only): an empty account and an idle event stream.
  await page.route('**/v1/paper/stream', (r) =>
    r.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: 'retry: 60000\n\n',
    }),
  );
  await page.route(/\/v1\/paper$/, (r) =>
    r.fulfill({
      json: {
        account: {
          id: 'a0',
          currency: 'USDT',
          balance: 100000,
          initialBalance: 100000,
          feeRate: 0.001,
          createdAt: END_ISO,
        },
        positions: [],
        openOrders: [],
        orderHistory: [],
        fills: [],
      },
    }),
  );
  await page.route('**/health', (r) =>
    r.fulfill({ json: { status: 'ok', checks: { db: 'ok', redis: 'ok' } } }),
  );
  await page.route('**/v1/symbols**', (r) => {
    const params = new URL(r.request().url()).searchParams;
    const q = params.get('q') ?? '';
    const ex = params.get('exchange');
    r.fulfill({
      json: {
        symbols: SYMBOLS.filter(
          (s) => s.ticker.includes(q.toUpperCase()) && (!ex || s.exchange === ex),
        ),
      },
    });
  });
  await page.route('**/v1/exchanges', (r) =>
    r.fulfill({
      json: {
        exchanges: [
          { id: 'BINANCE', symbols: 2 },
          { id: 'OKX', symbols: 1 },
        ],
      },
    }),
  );
  await page.route('**/v1/quotes**', (r) =>
    r.fulfill({
      json: {
        quotes: [
          { ticker: 'BINANCE:BTCUSDT', price: 100, dayOpen: 99, changePct: 1.01, time: END },
          { ticker: 'OKX:BTCUSDT', price: 100.5, dayOpen: 101, changePct: -0.5, time: END },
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
  let pushBar: (close: number, interval?: string) => void = () => {};
  await page.routeWebSocket(/:4100\/ws/, (ws) => {
    ws.send(JSON.stringify({ op: 'hello', version: 'test' }));
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.op === 'subscribe') ws.send(JSON.stringify({ op: 'subscribed', ...msg }));
    });
    pushBar = (close, interval = '1D') =>
      ws.send(
        JSON.stringify({
          op: 'bar',
          ticker: 'BINANCE:BTCUSDT',
          interval,
          closed: false,
          bar: { time: END, open: 99, high: close, low: 98, close, volume: 5 },
        }),
      );
  });
  return {
    barRequests,
    push: (close: number, interval?: string) => pushBar(close, interval),
  };
}

/** A signed-in visitor with one account layout that stores what is saved to it. */
async function mockMember(page: Page) {
  const now = new Date().toISOString();
  const backend = await mockBackend(page, {
    session: {
      user: {
        id: 'u1',
        name: 'Test',
        email: 'test@example.test',
        emailVerified: true,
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
  let layout = {
    id,
    name: 'My layout',
    version: 1,
    updatedAt: now,
    state: {
      ticker: 'BINANCE:BTCUSDT',
      interval: '1h',
      seriesKind: 'candles',
      watchlist: ['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT'],
      studies: [{ uid: 'volume', type: 'volume', params: {} }],
      drawings: {},
      drawingStyle: { color: '#2f8cf0', width: 2, dash: 'solid' },
      magnet: false,
    },
  };
  await page.route('**/v1/layouts/bootstrap', (r) =>
    r.fulfill({
      json: {
        created: false,
        layouts: [{ id, name: layout.name, version: layout.version, updatedAt: now }],
      },
    }),
  );
  await page.route(`**/v1/layouts/${id}`, (r) => {
    if (r.request().method() !== 'GET')
      layout = { ...layout, ...r.request().postDataJSON(), version: layout.version + 1 };
    return r.fulfill({ json: layout });
  });
  /** Charts in the account's copy: a reload before the autosave would lose the last edit. */
  const savedCharts = () => (layout.state as { charts?: unknown[] }).charts?.length ?? 1;
  return { ...backend, savedCharts };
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
  const panes = async () =>
    Number(await page.getByTestId('chart').locator('[data-panes]').getAttribute('data-panes'));
  await expect.poll(panes).toBe(2); // price + volume
  const before = await panes();
  await page.getByRole('button', { name: 'Indicators' }).click();
  await page
    .getByRole('dialog', { name: 'Indicators' })
    .getByRole('button', { name: /^Relative Strength Index/ })
    .click();
  await page.keyboard.press('Escape');
  await expect.poll(panes).toBe(before + 1);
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
  await expect(page.getByRole('heading', { name: 'Market screener' })).toBeVisible();
  await expect(page.getByText('No pairs match these filters.')).toBeVisible();
});

test('providers: search by exchange, switch the chart to the same pair elsewhere', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText('BTCUSDT · 1h');

  // Header select: BTCUSDT is listed on two providers, with live prices; typing filters.
  await page.getByRole('button', { name: 'Provider: BINANCE' }).click();
  const search = page.getByRole('combobox', { name: 'Search providers' });
  const list = page.getByRole('listbox', { name: /^Provider:/ });
  await expect(list.getByRole('option')).toHaveCount(2);
  await expect(list.getByRole('option', { name: /BINANCE/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(list.getByRole('option', { name: /OKX/ })).toContainText('100.50');
  await search.fill('ok');
  await expect(list.getByRole('option')).toHaveCount(1);
  await search.press('Enter');
  await expect(page.getByTestId('legend')).toContainText('OKX');
  await expect(page.getByRole('button', { name: 'Provider: OKX' })).toBeVisible();

  // Search: the provider select narrows the results; every row shows its exchange.
  await page.getByRole('button', { name: /change symbol/ }).click();
  await page.getByRole('combobox', { name: 'Search symbol' }).fill('BTC');
  const options = page.getByRole('dialog', { name: 'Symbol search' }).getByRole('option');
  await expect(options).toHaveCount(2);
  const dialog = page.getByRole('dialog', { name: 'Symbol search' });
  await dialog.getByRole('button', { name: 'Provider: all' }).click();
  // Escape closes only the list, not the dialog.
  await search.press('Escape');
  await expect(search).toBeHidden();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Provider: all' }).click();
  await search.fill('okx');
  await search.press('Enter');
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText('OKX');
  await dialog.getByRole('button', { name: 'Provider: OKX' }).click();
  await dialog.getByRole('option', { name: 'All providers' }).click();
  await expect(options).toHaveCount(2);
  await page.getByRole('button', { name: 'Add BTCUSDT on OKX to watchlist' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /^BTCUSDT OKX 100\.50/ })).toBeVisible();

  expect(errors).toEqual([]);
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
  await page.getByRole('button', { name: 'Color', exact: true }).click(); // opens the palette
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

test('magnet snaps to OHLC; drawing settings: style, extend, levels, coordinates, cancel', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);
  type Stored = {
    id: string;
    tool: string;
    points: { time: number; price: number }[];
    options?: Record<string, unknown>;
  };
  const stored = () =>
    page.evaluate(
      () =>
        (JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.drawings?.[
          'BINANCE:BTCUSDT'
        ] ?? []) as Stored[],
    );
  const box = (await page.getByTestId('chart').boundingBox())!;
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;

  // Strong magnet (the default mode): points land exactly on a bar's open/high/low/close.
  await page
    .getByRole('button', { name: /^Magnet/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Trend line' }).click();
  for (const [fx, fy] of [
    [0.4, 0.2],
    [0.7, 0.8],
  ] as const)
    await page.mouse.click(...at(fx, fy));
  await expect.poll(async () => (await stored()).length).toBe(1);
  const bars = makeBars(300, HOUR, END + HOUR); // as the mocked /v1/bars serves them
  for (const p of (await stored())[0]!.points) {
    const b = bars.find((x) => x.time === p.time);
    expect(b, `bar at ${p.time}`).toBeDefined();
    expect([b!.open, b!.high, b!.low, b!.close]).toContain(p.price);
  }

  // Settings from the properties bar: extend right applies live; Cancel reverts it.
  await page.getByRole('button', { name: 'Drawing settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Trend line settings' });
  await dialog.getByRole('checkbox', { name: 'Right' }).check();
  await expect.poll(async () => (await stored())[0]!.options?.extendRight).toBe(true);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await stored())[0]!.options?.extendRight).toBeUndefined();

  // Again, and keep it with OK; coordinates are editable.
  await page.getByRole('button', { name: 'Drawing settings' }).click();
  await dialog.getByRole('checkbox', { name: 'Right' }).check();
  await dialog.getByRole('tab', { name: 'Coordinates' }).click();
  await dialog.getByRole('spinbutton', { name: 'Point 1 price' }).fill('123.5');
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect.poll(async () => (await stored())[0]!.points[0]!.price).toBe(123.5);
  expect((await stored())[0]!.options?.extendRight).toBe(true);

  // Fib levels: turn one off, add one.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'More fibonacci tools' }).click();
  await page.getByRole('menuitem', { name: 'Fib retracement' }).click();
  await page.mouse.click(...at(0.2, 0.3));
  await page.mouse.click(...at(0.35, 0.7));
  await expect.poll(async () => (await stored()).length).toBe(2);
  await page.getByRole('button', { name: 'Drawing settings' }).click();
  const fib = page.getByRole('dialog', { name: 'Fib retracement settings' });
  await fib.getByRole('tab', { name: 'Levels' }).click();
  await fib.getByRole('checkbox', { name: 'Show level 0.5' }).uncheck();
  await fib.getByRole('button', { name: 'Add level' }).click();
  await fib.getByRole('button', { name: 'OK' }).click();
  const levels = (await stored())[1]!.options?.levels as { value: number; enabled: boolean }[];
  expect(levels.find((l) => l.value === 0.5)?.enabled).toBe(false);
  expect(levels.at(-1)).toEqual({ value: 1.618, enabled: true });

  expect(errors).toEqual([]);
});

test('settings: Fib reverse/trend line/%, preset Update, position sizing, highlighter', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);
  type Stored = { id: string; tool: string; options?: Record<string, unknown> };
  const stored = () =>
    page.evaluate(
      () =>
        (JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.drawings?.[
          'BINANCE:BTCUSDT'
        ] ?? []) as Stored[],
    );
  const presets = () =>
    page.evaluate(
      () =>
        JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.toolPresets as Record<
          string,
          { options?: Record<string, unknown> }[]
        >,
    );
  const box = (await page.getByTestId('chart').boundingBox())!;
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;

  // Fib: the new toggles apply and are stored; the trend line starts on.
  await page.getByRole('button', { name: /^Fib retracement/ }).click();
  await page.mouse.click(...at(0.3, 0.3));
  await page.mouse.click(...at(0.6, 0.7));
  await expect.poll(async () => (await stored()).length).toBe(1);
  await page.getByRole('button', { name: 'Drawing settings' }).click();
  const fib = page.getByRole('dialog', { name: 'Fib retracement settings' });
  await expect(fib.getByRole('checkbox', { name: 'Trend line' })).toBeChecked();
  await expect(fib.getByRole('checkbox', { name: 'Reverse' })).not.toBeChecked();
  await fib.getByRole('checkbox', { name: 'Reverse' }).check();
  await fib.getByRole('checkbox', { name: 'Trend line' }).uncheck();
  await fib.getByRole('checkbox', { name: 'Levels as %' }).check();
  await fib.getByRole('tab', { name: 'Levels' }).click();
  await expect(fib.getByRole('checkbox', { name: 'Level 0.5 background' })).toBeVisible();
  // Presets: save, change a setting, Update keeps the new value in the saved preset.
  await fib.getByRole('tab', { name: 'Presets' }).click();
  await fib.getByRole('button', { name: 'Save current' }).click();
  await fib.getByRole('tab', { name: 'Style' }).click();
  await fib.getByRole('checkbox', { name: 'Reverse' }).uncheck();
  await fib.getByRole('tab', { name: 'Presets' }).click();
  await fib.getByRole('button', { name: /^Update Preset 1/ }).click();
  await expect
    .poll(async () => (await presets())['fib-retracement']?.[0]?.options)
    .toMatchObject({
      fibReverse: false,
      showTrendLine: false,
      levelsAsPercent: true,
    });
  await fib.getByRole('button', { name: 'OK' }).click();
  expect((await stored())[0]!.options).toMatchObject({
    fibReverse: false,
    showTrendLine: false,
    levelsAsPercent: true,
  });

  // Long position: account size, risk % and quantity feed a live sizing readout.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Long position/ }).click();
  await page.mouse.click(...at(0.3, 0.45));
  await page.mouse.click(...at(0.6, 0.65));
  await expect.poll(async () => (await stored()).map((d) => d.tool)).toContain('long-position');
  await page.getByRole('button', { name: 'Drawing settings' }).click();
  const pos = page.getByRole('dialog', { name: 'Long position settings' });
  await pos.getByRole('spinbutton', { name: 'Account size' }).fill('10000');
  await expect(pos.getByText(/units · risk 100/)).toBeVisible(); // 1% default
  await pos.getByRole('spinbutton', { name: 'Risk %' }).fill('2');
  await expect(pos.getByText(/units · risk 200/)).toBeVisible();
  await pos.getByRole('spinbutton', { name: 'Quantity' }).fill('0.5');
  await expect(pos.getByText(/^0\.5 units/)).toBeVisible();
  await pos.getByRole('button', { name: 'OK' }).click();
  const lp = (await stored()).find((d) => d.tool === 'long-position')!;
  expect(lp.options).toMatchObject({ accountSize: 10000, riskPercent: 2, quantity: 0.5 });

  // Highlighter: solid ink — no dash, no coordinates; one color, and the opacity shows its real default.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'More shapes tools' }).click();
  await page.getByRole('menuitem', { name: 'Highlighter' }).click();
  const [sx, sy] = at(0.15, 0.2);
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(sx + i * 12, sy + Math.sin(i / 2) * 15);
  await page.mouse.up();
  await expect.poll(async () => (await stored()).map((d) => d.tool)).toContain('highlighter');
  await expect(page.getByRole('button', { name: 'dashed line' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Drawing settings' }).click();
  const hl = page.getByRole('dialog', { name: 'Highlighter settings' });
  await expect(hl.getByRole('combobox', { name: 'Line style' })).toHaveCount(0);
  await expect(hl.getByRole('tab', { name: 'Coordinates' })).toHaveCount(0);
  await expect(hl.getByRole('slider', { name: 'Opacity' })).toHaveValue('40');
  await hl.getByRole('button', { name: 'Cancel' }).click();

  expect(errors).toEqual([]);
});

test('toolbox: saved tool presets are listed, starred as default, applied to new drawings', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);
  type Stored = { id: string; tool: string; options?: Record<string, unknown> };
  const stored = () =>
    page.evaluate(
      () =>
        (JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.drawings?.[
          'BINANCE:BTCUSDT'
        ] ?? []) as Stored[],
    );
  const box = (await page.getByTestId('chart').boundingBox())!;
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;

  // Draw a Fib, tweak it and save it as a preset from its settings.
  await page.getByRole('button', { name: /^Fib retracement/ }).click();
  await page.mouse.click(...at(0.3, 0.3));
  await page.mouse.click(...at(0.6, 0.7));
  await expect.poll(async () => (await stored()).length).toBe(1);
  await page.getByRole('button', { name: 'Drawing settings' }).click();
  const fib = page.getByRole('dialog', { name: 'Fib retracement settings' });
  await fib.getByRole('checkbox', { name: 'Reverse' }).check();
  await fib.getByRole('tab', { name: 'Presets' }).click();
  await fib.getByRole('button', { name: 'Save current' }).click();
  await fib.getByRole('button', { name: 'OK' }).click();
  await page.keyboard.press('Escape');

  // The saved preset shows in the toolbox; picking it stars it and arms the tool.
  await page.getByRole('button', { name: /^More fib/i }).click();
  const menu = page.getByRole('menu', { name: /fib/i });
  await expect(menu.getByRole('menuitemradio', { name: 'Default style' })).toBeChecked();
  await menu.getByRole('menuitemradio', { name: 'Preset 1' }).click();
  await expect(menu).toBeHidden();
  await page.mouse.click(...at(0.2, 0.2));
  await page.mouse.click(...at(0.5, 0.5));
  await expect.poll(async () => (await stored()).length).toBe(2);
  expect((await stored())[1]!.options).toMatchObject({ fibReverse: true });

  // The star persists; Default style clears it.
  await page.getByRole('button', { name: /^More fib/i }).click();
  await expect(
    page.getByRole('menu', { name: /fib/i }).getByRole('menuitemradio', { name: 'Preset 1' }),
  ).toBeChecked();
  await page.getByRole('menuitemradio', { name: 'Default style' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^More fib/i }).click();
  await expect(
    page.getByRole('menu', { name: /fib/i }).getByRole('menuitemradio', { name: 'Default style' }),
  ).toBeChecked();

  expect(errors).toEqual([]);
});

test('drawing workflow: context menu, undo/redo, notes, rename and groups, shortcuts', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);
  type Stored = { id: string; tool: string; text?: string; name?: string; group?: string };
  const stored = () =>
    page.evaluate(
      () =>
        (JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.drawings?.[
          'BINANCE:BTCUSDT'
        ] ?? []) as Stored[],
    );
  const box = (await page.getByTestId('chart').boundingBox())!;
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;

  // Press-drag-release draws a trend line in one gesture.
  await page.getByRole('button', { name: /^Trend line/ }).click();
  await page.mouse.move(...at(0.3, 0.3));
  await page.mouse.down();
  await page.mouse.move(...at(0.5, 0.5), { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await stored()).length).toBe(1);

  // Right-click it: Clone.
  await page.mouse.click(...at(0.4, 0.4), { button: 'right' });
  await page
    .getByRole('menu', { name: 'Drawing actions' })
    .getByRole('menuitem', { name: 'Clone' })
    .click();
  await expect.poll(async () => (await stored()).length).toBe(2);

  // Undo the clone, redo it, undo again.
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await stored()).length).toBe(1);
  await page.keyboard.press('Control+y');
  await expect.poll(async () => (await stored()).length).toBe(2);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await stored()).length).toBe(1);

  // Time zone and watchlist are <select>s. Focus stays there after a change, and
  // Ctrl+Z still undoes the drawing (those controls have no text undo of their own).
  await page.getByRole('combobox', { name: 'Time zone' }).focus();
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await stored()).length).toBe(0);
  await page.keyboard.press('Control+y');
  await expect.poll(async () => (await stored()).length).toBe(1);

  // A note on the line (Note tab of its settings).
  await page.mouse.dblclick(...at(0.4, 0.4));
  const dialog = page.getByRole('dialog', { name: 'Trend line settings' });
  await dialog.getByRole('tab', { name: 'Note' }).click();
  await dialog.getByRole('textbox', { name: 'Note' }).fill('Support');
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect.poll(async () => (await stored())[0]?.text).toBe('Support');

  // Objects: rename, then group it.
  await page.getByRole('tab', { name: 'Objects' }).click();
  // Row controls appear on hover (no width otherwise, so names get the room).
  await page.getByRole('button', { name: /^Trend line · Support/ }).hover();
  await page.getByRole('button', { name: 'Rename Trend line' }).click();
  await page.getByRole('textbox', { name: 'Rename Trend line' }).fill('Weekly support');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await stored())[0]?.name).toBe('Weekly support');
  await page.getByRole('button', { name: '+ New group' }).click();
  await page.getByRole('textbox', { name: 'Group name' }).fill('Swing');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect.poll(async () => (await stored())[0]?.group).toBe('Swing');
  await expect(page.getByRole('listitem', { name: 'Group Swing' })).toContainText('Weekly support');
  await page.getByRole('button', { name: 'Hide group Swing' }).click();
  await expect(page.getByRole('button', { name: 'Show group Swing' })).toBeVisible();

  // Chart right-click: a horizontal line at that price.
  await page.mouse.click(...at(0.8, 0.2), { button: 'right' });
  await page
    .getByRole('menu', { name: 'Chart actions' })
    .getByRole('menuitem', { name: /Horizontal line at/ })
    .click();
  await expect.poll(async () => (await stored()).map((d) => d.tool)).toContain('horizontal-line');

  // Ctrl+D duplicates the selected drawing; Ctrl+C / Ctrl+V pastes another copy.
  const before = (await stored()).length;
  await page.getByRole('tab', { name: 'Objects' }).click();
  await page
    .getByRole('button', { name: /^Horizontal line/ })
    .first()
    .click();
  await page.keyboard.press('Control+d');
  await expect.poll(async () => (await stored()).length).toBe(before + 1);
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  await expect.poll(async () => (await stored()).length).toBe(before + 2);
  await page.keyboard.press('Escape');

  // Double-click a candle: the chart style dialog; a new up color is kept.
  const chartStyle = page.getByRole('dialog', { name: 'Chart settings' });
  for (let fy = 0.1; fy < 0.9 && !(await chartStyle.isVisible()); fy += 0.015) {
    await page.mouse.dblclick(...at(0.6, fy));
    // A sweep step that lands on a drawing (the pasted lines) opens that drawing's settings: dismiss.
    const drawingDialog = page.getByRole('dialog', { name: /^(?!Chart settings).*settings$/ });
    if (await drawingDialog.isVisible()) {
      await drawingDialog.getByRole('button', { name: 'Cancel' }).click();
    }
  }
  await expect(chartStyle).toBeVisible();
  await chartStyle.getByLabel('Up color').fill('#00ffaa');
  await chartStyle.getByLabel('Wick').uncheck();
  await chartStyle.getByRole('button', { name: 'OK' }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.seriesStyle,
      ),
    )
    .toEqual({ upColor: '#00ffaa', wickVisible: false });

  // Shortcuts sheet, time zone.
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: 'Time zone' }).selectOption('UTC');
  await expect(page.getByTestId('clock')).toHaveText(/^\d{2}:\d{2}:\d{2}$/);

  expect(errors).toEqual([]);
});

test('tab title and favicon; multi-select drawings; points only on the price pane', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);

  // The tab shows the selected coin with its price and day change; the favicon is ours.
  await expect(page).toHaveTitle(/^BTCUSDT [\d,.]+ [▲▼] [+-][\d.]+% · /, { timeout: 15_000 });
  const icon = await page.locator('link[rel="icon"]').first().getAttribute('href');
  expect(icon).toMatch(/icon/);
  expect((await page.request.get(icon!)).ok()).toBe(true);

  type Stored = { id: string; tool: string };
  const stored = () =>
    page.evaluate(
      () =>
        (JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.drawings?.[
          'BINANCE:BTCUSDT'
        ] ?? []) as Stored[],
    );
  const box = (await page.getByTestId('chart').boundingBox())!;
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;

  // Three horizontal lines from the chart menu.
  for (const fy of [0.2, 0.35, 0.5]) {
    await page.mouse.click(...at(0.5, fy), { button: 'right' });
    await page.getByRole('menuitem', { name: /Horizontal line at/ }).click();
  }
  await expect.poll(async () => (await stored()).length).toBe(3);

  // Click one, Shift-click another: two selected; Delete removes both.
  await page.mouse.click(...at(0.3, 0.2));
  await page.keyboard.down('Shift');
  await page.mouse.click(...at(0.3, 0.35));
  await page.keyboard.up('Shift');
  await expect(page.getByTestId('selection-count')).toHaveText('2 selected');
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await stored()).length).toBe(1);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await stored()).length).toBe(3);

  // Shift-drag a box around the points; then Ctrl+A selects everything.
  await page.keyboard.press('Escape');
  await page.keyboard.down('Shift');
  await page.mouse.move(...at(0.05, 0.15));
  await page.mouse.down();
  await page.mouse.move(...at(0.95, 0.4), { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(page.getByTestId('selection-count')).toHaveText('2 selected');
  await page.keyboard.press('Control+a');
  await expect(page.getByTestId('selection-count')).toHaveText('3 selected');

  // A point can't go in the volume pane: say so instead of ignoring the click.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Trend line/ }).click();
  await page.mouse.click(...at(0.4, 0.3));
  await page.mouse.click(...at(0.5, 0.93));
  await expect(page.getByText('Place drawing points on the price chart')).toBeVisible();

  expect(errors).toEqual([]);
});

test('2h interval, grid lines setting, price axis drag zooms', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);

  // 2h asks the API for 2h bars.
  const req = page.waitForRequest(
    (r) => r.url().includes('/v1/bars') && r.url().includes('interval=2h'),
  );
  await page.getByRole('button', { name: '2h', exact: true }).click();
  await req;
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);

  // Price axis: drag down expands the visible range, drag up compresses it.
  const range = () =>
    page.evaluate(() => {
      const c = Object.values(
        (
          window as unknown as {
            __charts: Record<string, { visiblePriceRange(): { from: number; to: number } }>;
          }
        ).__charts,
      )[0]!;
      const r = c.visiblePriceRange()!;
      return r.to - r.from;
    });
  const box = (await page.getByTestId('chart').boundingBox())!;
  const axisX = box.x + box.width - 25;
  const dragAxis = async (dy: number) => {
    await page.mouse.move(axisX, box.y + box.height * 0.4);
    await page.mouse.down();
    await page.mouse.move(axisX, box.y + box.height * 0.4 + dy, { steps: 8 });
    await page.mouse.up();
  };
  const r0 = await range();
  await dragAxis(120);
  const r1 = await range();
  expect(r1).toBeGreaterThan(r0 * 1.1);
  await dragAxis(-200);
  expect(await range()).toBeLessThan(r1);

  // Still works after a drawing gesture suspended chart navigation.
  await page.getByRole('button', { name: /^Trend line/ }).click();
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
  const r2 = await range();
  await dragAxis(120);
  expect(await range()).toBeGreaterThan(r2 * 1.1);

  // Grid lines: Canvas tab of chart settings, persisted.
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.15, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Chart settings…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Chart settings' });
  await dlg.getByRole('tab', { name: 'Canvas' }).click();
  await dlg.getByLabel('Vertical').uncheck();
  await dlg.getByLabel('Horizontal').uncheck();
  await dlg.getByRole('button', { name: 'OK' }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.gridLines,
      ),
    )
    .toEqual({ vert: false, horz: false });

  expect(errors).toEqual([]);
});

test('rectangle edge/corner resize, Ctrl+drag duplicate, text alignment, log Fib levels', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);
  type P = { time: number; price: number };
  type Stored = { id: string; tool: string; points: P[]; options?: Record<string, unknown> };
  const stored = () =>
    page.evaluate(
      () =>
        (JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.drawings?.[
          'BINANCE:BTCUSDT'
        ] ?? []) as Stored[],
    );
  const box = (await page.getByTestId('chart').boundingBox())!;
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;
  const drag = async (
    from: readonly [number, number],
    to: readonly [number, number],
    mods: 'Control'[] = [],
  ) => {
    for (const m of mods) await page.keyboard.down(m);
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 8 });
    await page.mouse.up();
    for (const m of mods) await page.keyboard.up(m);
  };

  await page.getByRole('button', { name: /^Rectangle/ }).click();
  await page.mouse.click(...at(0.3, 0.3));
  await page.mouse.click(...at(0.5, 0.5));
  await expect.poll(async () => (await stored()).length).toBe(1);
  const [r0] = await stored();

  // Right edge handle: only the right time moves; prices and the left edge stay.
  await drag(at(0.5, 0.4), at(0.65, 0.45));
  await expect.poll(async () => (await stored())[0]!.points).not.toEqual(r0!.points);
  const [r1] = await stored();
  expect(r1!.points[0]).toEqual(r0!.points[0]);
  expect(r1!.points[1]!.price).toBe(r0!.points[1]!.price);
  expect(r1!.points[1]!.time).toBeGreaterThan(r0!.points[1]!.time);

  // Bottom edge handle (middle of the bottom side): only that price moves.
  await drag(at(0.475, 0.5), at(0.5, 0.6));
  await expect
    .poll(async () => (await stored())[0]!.points[1]!.price)
    .not.toBe(r1!.points[1]!.price);
  const [r2] = await stored();
  expect(r2!.points[1]!.time).toBe(r1!.points[1]!.time);
  expect(r2!.points[0]).toEqual(r1!.points[0]);

  // Top-left corner: both coordinates of that corner, the opposite one fixed.
  await drag(at(0.3, 0.3), at(0.25, 0.2));
  await expect.poll(async () => (await stored())[0]!.points[0]).not.toEqual(r2!.points[0]);
  const [r3] = await stored();
  expect(r3!.points[1]).toEqual(r2!.points[1]);
  expect(r3!.points[0]!.time).toBeLessThan(r2!.points[0]!.time);

  // Ctrl+drag the body: a copy follows the pointer, the original stays put.
  await drag(at(0.4, 0.4), at(0.6, 0.7), ['Control']);
  await expect.poll(async () => (await stored()).length).toBe(2);
  const [orig, dup] = await stored();
  expect(orig!.points).toEqual(r3!.points);
  expect(dup!.points).not.toEqual(r3!.points);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await stored()).length).toBe(1);

  // Text alignment of the note.
  await page.mouse.dblclick(...at(0.4, 0.4));
  const dlg = page.getByRole('dialog', { name: 'Rectangle settings' });
  await dlg.getByRole('tab', { name: 'Note' }).click();
  await dlg.getByRole('textbox', { name: 'Note' }).fill('Range');
  await dlg
    .getByRole('radiogroup', { name: 'Horizontal alignment' })
    .getByRole('radio', { name: 'Right' })
    .click();
  await dlg
    .getByRole('radiogroup', { name: 'Vertical alignment' })
    .getByRole('radio', { name: 'Bottom' })
    .click();
  await dlg.getByRole('button', { name: 'OK' }).click();
  await expect
    .poll(async () => (await stored())[0]!.options)
    .toMatchObject({ textAlign: 'right', textVAlign: 'bottom' });

  // Fib retracement with log levels, on a log scale.
  await page.getByRole('button', { name: /^Fib retracement/ }).click();
  await page.mouse.click(...at(0.7, 0.2));
  await page.mouse.click(...at(0.85, 0.6));
  await expect.poll(async () => (await stored()).length).toBe(2);
  await page.mouse.dblclick(...at(0.775, 0.6));
  const fib = page.getByRole('dialog', { name: 'Fib retracement settings' });
  await fib.getByRole('tab', { name: 'Levels' }).click();
  await fib.getByLabel('Levels based on log scale').check();
  await fib.getByRole('button', { name: 'OK' }).click();
  await expect.poll(async () => (await stored())[1]!.options?.logLevels).toBe(true);

  expect(errors).toEqual([]);
});

test('Objects panel: Shift-click range, Ctrl-click toggle, bulk hide/group/delete', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);
  type Stored = { id: string; hidden?: boolean; group?: string };
  const stored = () =>
    page.evaluate(
      () =>
        (JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.drawings?.[
          'BINANCE:BTCUSDT'
        ] ?? []) as Stored[],
    );
  const box = (await page.getByTestId('chart').boundingBox())!;
  for (const fy of [0.15, 0.3, 0.45, 0.6, 0.75]) {
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * fy, { button: 'right' });
    await page.getByRole('menuitem', { name: /Horizontal line at/ }).click();
  }
  await expect.poll(async () => (await stored()).length).toBe(5);

  await page.getByRole('tab', { name: 'Objects' }).click();
  const rows = page
    .getByRole('list', { name: 'Drawings' })
    .getByRole('button', { name: /^Horizontal line ·/ });
  const count = page.getByTestId('objects-selection');

  // Click the first row, Shift-click the fourth: rows 1-4 selected.
  await rows.nth(0).click();
  await rows.nth(3).click({ modifiers: ['Shift'] });
  await expect(count).toHaveText('4 selected');
  // Ctrl-click toggles one out and back in.
  await rows.nth(1).click({ modifiers: ['Control'] });
  await expect(count).toHaveText('3 selected');
  await rows.nth(1).click({ modifiers: ['Control'] });
  await expect(count).toHaveText('4 selected');
  // Ctrl-click moved the range anchor to row 2 (as in desktop file lists): Shift-click
  // row 3 selects rows 2-3.
  await rows.nth(2).click({ modifiers: ['Shift'] });
  await expect(count).toHaveText('2 selected');

  // Bulk: hide, move to a new group, delete (one undo step brings them back).
  const bar = page.getByRole('toolbar', { name: 'Selected drawings' });
  await bar.getByRole('button', { name: 'Hide' }).click();
  await expect.poll(async () => (await stored()).filter((d) => d.hidden).length).toBe(2);
  await bar.getByRole('button', { name: 'Show' }).click();
  await expect.poll(async () => (await stored()).filter((d) => d.hidden).length).toBe(0);
  await bar.getByLabel('Move selected to group').selectOption({ label: 'New group…' });
  await bar.getByLabel('New group for selected').fill('Levels');
  await bar.getByRole('button', { name: 'Move' }).click();
  await expect
    .poll(async () => (await stored()).filter((d) => d.group === 'Levels').length)
    .toBe(2);
  await expect(page.getByRole('listitem', { name: 'Group Levels' })).toBeVisible();
  await bar.getByRole('button', { name: 'Delete' }).click();
  await expect.poll(async () => (await stored()).length).toBe(3);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await stored()).length).toBe(5);

  // So does Delete all.
  await page.getByRole('button', { name: 'Delete all' }).click();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect.poll(async () => (await stored()).length).toBe(0);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await stored()).length).toBe(5);

  expect(errors).toEqual([]);
});

test('blocked or full browser storage: the chart still works', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockBackend(page);
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
  });
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);
  await page.getByRole('button', { name: '4h', exact: true }).click();
  await expect(page.getByTestId('legend')).toContainText('BTCUSDT · 4h');
  expect(errors).toEqual([]);
});

test('a chart that crashes leaves the others running and can be reloaded', async ({ page }) => {
  await mockMember(page);
  await page.addInitScript(() => {
    const real = document.createElement.bind(document);
    document.createElement = ((tag: string, options?: ElementCreationOptions) => {
      if (tag === 'canvas' && (window as { noCanvas?: boolean }).noCanvas)
        throw new Error('no canvas');
      return real(tag, options);
    }) as typeof document.createElement;
  });
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);
  await page.getByRole('button', { name: 'Chart layout' }).click();
  // The running chart has its canvases already.
  await page.evaluate(() => ((window as { noCanvas?: boolean }).noCanvas = true));
  await page.getByRole('button', { name: 'Two charts side by side' }).click();
  await expect(page.getByText('This chart stopped working.')).toBeVisible();
  await expect(page.getByTestId('legend')).toHaveCount(1);
  await page.evaluate(() => ((window as { noCanvas?: boolean }).noCanvas = false));
  await page.mouse.click(5, 5);
  await page.getByRole('button', { name: 'Reload chart' }).click();
  await expect(page.getByTestId('legend')).toHaveCount(2);
});

test('fixed range volume profile: draw, resize from an edge, settings', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);
  type P = { time: number; price: number };
  type Stored = { tool: string; points: P[]; options?: Record<string, unknown> };
  const stored = () =>
    page.evaluate(
      () =>
        (JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.drawings?.[
          'BINANCE:BTCUSDT'
        ] ?? []) as Stored[],
    );
  const box = (await page.getByTestId('chart').boundingBox())!;
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;
  await page.getByRole('button', { name: 'More measure tools' }).click();
  await page.getByRole('menuitem', { name: 'Fixed range volume profile' }).click();
  await page.mouse.click(...at(0.2, 0.5));
  await page.mouse.click(...at(0.5, 0.5));
  await expect.poll(async () => (await stored())[0]?.tool).toBe('fixed-range-volume-profile');
  const [f0] = await stored();

  // Right edge handle (selected after creation): only the right time moves.
  await page.mouse.move(...at(0.5, 0.5));
  await page.mouse.down();
  await page.mouse.move(...at(0.7, 0.5), { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => (await stored())[0]!.points[1]!.time)
    .toBeGreaterThan(f0!.points[1]!.time);
  expect((await stored())[0]!.points[0]).toEqual(f0!.points[0]);

  // Settings: rows and value area.
  await page.mouse.dblclick(...at(0.3, 0.5));
  const dlg = page.getByRole('dialog', { name: 'Fixed range volume profile settings' });
  await dlg.getByLabel('Rows').fill('40');
  await dlg.getByLabel('Value area %').fill('68');
  await dlg.getByRole('button', { name: 'OK' }).click();
  await expect
    .poll(async () => (await stored())[0]!.options)
    .toMatchObject({ profileRows: 40, valueArea: 68 });

  expect(errors).toEqual([]);
});

test('market sessions indicator on an intraday chart', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);
  await page.getByRole('button', { name: 'Indicators' }).click();
  await page
    .getByRole('dialog', { name: 'Indicators' })
    .getByRole('button', { name: /^Market Sessions/ })
    .click();
  await page.keyboard.press('Escape');
  // Legend chip shows the name only (its many settings are in the dialog).
  await expect(page.getByRole('button', { name: 'Remove Market Sessions' })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.charts?.[0]?.studies ?? []
        ).map((s: { type: string }) => s.type),
      ),
    )
    .toContain('sessions');
  expect(errors).toEqual([]);
});

test('live updates at 50/s: the chart keeps up without long main-thread stalls', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const backend = await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);
  // Indicators recompute on live ticks too: add one so the throttle is exercised.
  await page.getByRole('button', { name: 'Indicators' }).click();
  await page
    .getByRole('dialog', { name: 'Indicators' })
    .getByRole('button', { name: /^Relative Strength Index/ })
    .click();
  await page.keyboard.press('Escape');
  await page.mouse.move(5, 5); // legend shows the last bar, not a hovered one
  await page.evaluate(() => {
    const w = window as unknown as { __longest: number };
    w.__longest = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__longest = Math.max(w.__longest, e.duration);
    }).observe({ type: 'longtask', buffered: false });
  });
  let close = 100;
  for (let i = 0; i < 150; i++) {
    close = Math.round((100 + i * 0.35) * 100) / 100;
    backend.push(close, '1h');
    await page.waitForTimeout(20);
  }
  // The last update is on the chart (legend reads the chart's last bar) promptly.
  await expect(page.getByTestId('legend')).toContainText(close.toFixed(2), { timeout: 1000 });
  const longest = await page.evaluate(() => (window as unknown as { __longest: number }).__longest);
  expect(longest).toBeLessThan(200);
  expect(errors).toEqual([]);
});

test('more drawing tools: pitchfork, brush, callout text, drawing list and hide-all', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('realtime-status')).toContainText('Live');
  // Bars must be on the chart before clicks can be placed on them.
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);
  const stored = () =>
    page.evaluate(
      () =>
        (JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.drawings?.[
          'BINANCE:BTCUSDT'
        ] ?? []) as { tool: string; points: unknown[]; text?: string; hidden?: boolean }[],
    );
  const box = (await page.getByTestId('chart').boundingBox())!;
  const at = (fx: number, fy: number) => ({
    x: box.x + box.width * fx,
    y: box.y + box.height * fy,
  });
  const clickAt = async (...pts: [number, number][]) => {
    for (const [fx, fy] of pts) {
      const p = at(fx, fy);
      await page.mouse.click(p.x, p.y);
    }
  };

  // Pitchfork: three clicks (handle, swing high, swing low).
  await page.getByRole('button', { name: 'Pitchfork', exact: true }).click();
  await clickAt([0.2, 0.5], [0.35, 0.3], [0.4, 0.6]);
  await expect.poll(async () => (await stored()).map((d) => d.tool)).toEqual(['pitchfork']);

  // Brush: press, drag, release records a stroke of many points.
  await page.getByRole('button', { name: 'More shapes tools' }).click();
  await page.getByRole('menuitem', { name: 'Brush' }).click();
  const s = at(0.5, 0.3);
  await page.mouse.move(s.x, s.y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(s.x + i * 10, s.y + (i % 3) * 12);
  await page.mouse.up();
  await expect.poll(async () => (await stored()).at(-1)?.tool).toBe('brush');
  expect((await stored()).at(-1)!.points.length).toBeGreaterThan(5);

  // Callout: two clicks, then its text is edited from the properties bar.
  await page.getByRole('button', { name: 'More annotation tools' }).click();
  await page.getByRole('menuitem', { name: 'Callout' }).click();
  await clickAt([0.7, 0.6], [0.8, 0.4]);
  await page.getByRole('textbox', { name: 'Text' }).fill('Breakout');
  await expect.poll(async () => (await stored()).at(-1)?.text).toBe('Breakout');

  // Drawing list: newest first; hide one, then hide/show all from the toolbar.
  await page.getByRole('tab', { name: 'Objects' }).click();
  const items = page.getByRole('list', { name: 'Drawings' }).getByRole('listitem');
  await expect(items).toHaveCount(3);
  await expect(items.first()).toContainText('Callout · Breakout');
  await page.getByRole('button', { name: 'Hide Pitchfork' }).click();
  await expect.poll(async () => (await stored())[0]?.hidden).toBe(true);
  await page.getByRole('button', { name: 'Hide all drawings' }).click();
  await expect.poll(async () => (await stored()).every((d) => d.hidden)).toBe(true);
  await page.getByRole('button', { name: 'Show all drawings' }).click();
  await expect.poll(async () => (await stored()).some((d) => d.hidden)).toBe(false);

  // Selecting from the list opens the properties bar; delete all asks once more.
  await items.nth(1).getByRole('button', { name: 'Brush', exact: true }).click();
  await expect(page.getByRole('toolbar', { name: 'Drawing properties' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete all' }).click();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect.poll(async () => (await stored()).length).toBe(0);
  await expect(page.getByText(/No drawings on BTCUSDT/)).toBeVisible();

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
  const member = await mockMember(page);
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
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
  await expect.poll(member.savedCharts).toBe(4);
  await page.reload();
  await expect(page.getByTestId('legend')).toHaveCount(4);

  expect(errors).toEqual([]);
});

test('second timeframe: pin, label roles, shared symbol, reload, close', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const member = await mockMember(page);
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  const legends = page.getByTestId('legend');
  await expect(legends).toContainText('BTCUSDT · 1h');

  // Pin the suggested higher timeframe (4h) beside the 1h chart.
  await page.getByRole('button', { name: 'Second timeframe', exact: true }).click();
  await page
    .getByRole('group', { name: 'Second interval' })
    .getByRole('button', { name: '4h' })
    .click();
  await expect(legends).toHaveCount(2);
  await expect(legends.nth(0)).toContainText('Primary');
  await expect(legends.nth(0)).toContainText('BTCUSDT · 1h');
  await expect(legends.nth(1)).toContainText('2nd TF');
  await expect(legends.nth(1)).toContainText('BTCUSDT · 4h');
  await expect(page.getByTestId('second-tf-badge')).toHaveText('4h');

  // Change the second interval from the menu; the primary keeps its own.
  await page
    .getByRole('group', { name: 'Second interval' })
    .getByRole('button', { name: '1D' })
    .click();
  await expect(legends.nth(1)).toContainText('BTCUSDT · 1D');
  await expect(legends.nth(0)).toContainText('BTCUSDT · 1h');

  // A symbol change on either pane moves both. Close the menu first: depending on the
  // header width it can sit over the primary chart's centre.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Second timeframe' })).toHaveCount(0);
  await page.getByTestId('chart').nth(0).click();
  await page.keyboard.type('ETH');
  await page.keyboard.press('Enter');
  await expect(legends.nth(0)).toContainText('ETHUSDT · 1h');
  await expect(legends.nth(1)).toContainText('ETHUSDT · 1D');

  // The pair survives a reload.
  await expect.poll(member.savedCharts).toBe(2);
  await page.reload();
  await expect(legends).toHaveCount(2);
  await expect(legends.nth(1)).toContainText('2nd TF');

  expect(errors).toEqual([]);

  // Closing returns to the single primary chart. (Unmounting a chart makes the Lightweight
  // Charts dev build throw "Object is disposed" from a pending frame — same on any grid
  // shrink — so errors are asserted before this step.)
  await page.getByRole('button', { name: 'Second timeframe', exact: true }).click();
  await page.getByRole('button', { name: 'Close second timeframe' }).click();
  await expect(legends).toHaveCount(1);
  await expect(page.getByTestId('pane-role')).toHaveCount(0);
  await expect(legends).toContainText('ETHUSDT · 1h');
});

test('analysis: compare, volume profile, shortcuts, bar replay', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockMember(page);
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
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
  await mockMember(page);
  await page.route('**/v1/scripts/public**', (r) => r.fulfill({ json: { scripts: [] } }));
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  await expect(page.getByTestId('legend')).toContainText('BTCUSDT · 1h');

  await page.getByRole('button', { name: 'Script', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Script source' });
  await editor.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('indicator "Demo" (overlay: true)\nlet m = ta.sma(close, 10\nplot(m)\n');
  await expect(page.getByTestId('script-status')).toHaveText('1 error');
  await expect(page.getByRole('list', { name: 'Problems' })).toContainText('2:15');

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

  // A script that only draws (no plots) still goes on the chart.
  await page.getByRole('button', { name: 'Open…' }).click();
  await page.getByRole('textbox', { name: 'Search scripts' }).fill('ZigZag');
  await page.getByRole('button', { name: 'Add ZigZag to chart' }).click();
  await expect(chips).toContainText('ZigZag 8');

  expect(errors).toEqual([]);
});

test('strategy tester: a library strategy trades, reports metrics and the equity curve', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockMember(page);
  await page.route('**/v1/scripts/public**', (r) => r.fulfill({ json: { scripts: [] } }));
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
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

test('paper trading: ticket with bracket, live P&L, working orders', async ({ page }) => {
  const now = new Date().toISOString();
  const backend = await mockBackend(page, {
    session: {
      user: {
        id: 'u1',
        name: 'T',
        email: 't@example.test',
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
  const layoutId = '00000000-0000-4000-8000-000000000009';
  const layout = {
    id: layoutId,
    name: 'My layout',
    version: 1,
    updatedAt: now,
    state: {
      ticker: 'BINANCE:BTCUSDT',
      interval: '1h',
      seriesKind: 'candles',
      watchlist: ['BINANCE:BTCUSDT'],
      studies: [],
      drawings: {},
      drawingStyle: { color: '#2f8cf0', width: 2, dash: 'solid' },
      magnet: false,
    },
  };
  await page.route('**/v1/layouts/bootstrap', (r) =>
    r.fulfill({
      json: {
        created: false,
        layouts: [{ id: layoutId, name: 'My layout', version: 1, updatedAt: now }],
      },
    }),
  );
  await page.route(`**/v1/layouts/${layoutId}`, (r) =>
    r.request().method() === 'GET'
      ? r.fulfill({ json: layout })
      : r.fulfill({ json: { ok: true, layout: { ...layout, version: 2 } } }),
  );

  const order = (o: object) => ({
    id: crypto.randomUUID(),
    ticker: 'BINANCE:BTCUSDT',
    side: 'buy',
    type: 'limit',
    qty: 2,
    limitPrice: null,
    stopPrice: null,
    takeProfit: null,
    stopLoss: null,
    reduceOnly: false,
    parentId: null,
    ocoGroup: null,
    status: 'open',
    filledQty: 0,
    filledPrice: null,
    reason: null,
    createdAt: now,
    updatedAt: now,
    ...o,
  });
  const state = {
    account: {
      id: 'a1',
      currency: 'USDT',
      balance: 100_000,
      initialBalance: 100_000,
      feeRate: 0.001,
      createdAt: now,
    },
    positions: [] as object[],
    openOrders: [] as ReturnType<typeof order>[],
    orderHistory: [],
    fills: [],
  };
  const placed: Record<string, unknown>[] = [];
  const cancelled: string[] = [];
  await page.route('**/v1/paper/stream', (r) =>
    r.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: 'retry: 60000\n\n',
    }),
  );
  await page.route('**/v1/paper/orders**', async (r) => {
    const method = r.request().method();
    if (method === 'POST') {
      const body = r.request().postDataJSON();
      placed.push(body);
      // The broker fills the market order at 100 and creates the bracket legs.
      state.account.balance -= 0.2;
      state.positions = [{ ticker: body.ticker, qty: body.qty, avgPrice: 100, openedAt: now }];
      const parent = crypto.randomUUID();
      state.openOrders = [
        order({
          side: 'sell',
          type: 'limit',
          limitPrice: body.takeProfit,
          reduceOnly: true,
          parentId: parent,
          ocoGroup: parent,
        }),
        order({
          side: 'sell',
          type: 'stop',
          stopPrice: body.stopLoss,
          reduceOnly: true,
          parentId: parent,
          ocoGroup: parent,
        }),
      ];
      return r.fulfill({ status: 201, json: order({ ...body, id: parent }) });
    }
    if (method === 'DELETE') {
      const id = r.request().url().split('/').pop()!;
      cancelled.push(id);
      state.openOrders = state.openOrders.filter((o) => o.id !== id);
      return r.fulfill({ status: 204 });
    }
    return r.fallback();
  });
  await page.route(/\/v1\/paper$/, (r) => r.fulfill({ json: state }));

  await page.goto('/');
  await page.getByRole('button', { name: 'Trade', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Paper trading' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const account = page.getByTestId('paper-account');
  await expect(account).toContainText('Equity100,000.00');
  const ticket = page.getByRole('form', { name: 'Order ticket' });
  // Last price from the REST snapshot until a live tick arrives.
  await expect(ticket.getByTestId('ticket-last')).toHaveText('100.00');

  await ticket.getByLabel('Quantity').fill('2');
  await ticket.getByRole('checkbox').nth(0).check();
  await ticket.getByRole('checkbox').nth(1).check();
  await expect(ticket.getByLabel('Take profit')).toHaveValue('102.00');
  await expect(ticket.getByLabel('Stop loss')).toHaveValue('99.00');
  await expect(ticket.getByText('200.00').first()).toBeVisible(); // value
  await ticket.getByRole('button', { name: /^Buy 2 BTC at market/ }).click();
  await expect.poll(() => placed.length).toBe(1);
  expect(placed[0]).toMatchObject({
    ticker: 'BINANCE:BTCUSDT',
    side: 'buy',
    type: 'market',
    qty: 2,
    takeProfit: 102,
    stopLoss: 99,
  });

  // Position marked to the live 1m price. What was typed stays when the price moves.
  await expect(page.getByRole('cell', { name: 'Long' })).toBeVisible();
  await ticket.getByRole('tab', { name: /limit/i }).click();
  await expect(ticket.getByLabel('limit price')).toHaveValue('100.00');
  await ticket.getByLabel('limit price').fill('');
  backend.push(105, '1m');
  await expect(ticket.getByTestId('ticket-last')).toHaveText('105.00');
  await expect(ticket.getByLabel('limit price')).toHaveValue('');
  await expect(page.getByRole('cell', { name: '+10.00 (+5.00%)' })).toBeVisible();
  await expect(account).toContainText('Equity100,009.80');

  // Bracket legs are working orders; cancelling one calls the API.
  await page.getByRole('tab', { name: /orders/ }).click();
  await expect(page.getByRole('cell', { name: 'Take profit' })).toBeVisible();
  await page.getByRole('button', { name: /^Cancel sell stop/ }).click();
  await expect.poll(() => cancelled.length).toBe(1);
  await expect(page.getByRole('cell', { name: 'Stop loss' })).toHaveCount(0);
});

test('brick chart types: renko and friends replace the time axis and back', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText('BTCUSDT · 1h');
  for (const label of ['Renko', 'Line break', 'Kagi', 'Point & figure', 'Range']) {
    await pickChartType(page, label);
    await expect(page.getByRole('button', { name: `Chart type: ${label}` })).toBeVisible();
    await expect(page.getByTestId('brick-info')).toBeVisible();
  }
  // Line break shows its line count; box sizes come from ATR(14).
  await pickChartType(page, 'Line break');
  await expect(page.getByTestId('brick-info')).toHaveText('Line break 3');
  await pickChartType(page, 'Candles');
  await expect(page.getByTestId('brick-info')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('trend line alerts: from the drawing toolbar, the line goes to the server; push toggle', async ({
  page,
}) => {
  const now = new Date().toISOString();
  await mockBackend(page, {
    session: {
      user: {
        id: 'u1',
        name: 'T',
        email: 't@example.test',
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
  await page.route('**/v1/layouts/bootstrap', (r) => r.fulfill({ status: 500, json: {} }));
  await page.route('**/v1/layouts', (r) => r.fulfill({ json: { layouts: [] } }));
  // Push is configured server-side; headless Chromium has no push service, so the toggle
  // shows what this browser supports rather than subscribing.
  await page.route('**/v1/push/key', (r) => r.fulfill({ json: { publicKey: 'B'.repeat(87) } }));
  const created: Record<string, unknown>[] = [];
  const alerts: object[] = [];
  await page.route('**/v1/alerts', async (r) => {
    if (r.request().method() !== 'POST') return r.fulfill({ json: { alerts } });
    const body = r.request().postDataJSON();
    created.push(body);
    const alert = {
      id: '00000000-0000-4000-8000-0000000000b1',
      kind: 'drawing',
      ticker: body.ticker,
      condition: body.condition,
      price: null,
      interval: null,
      scriptName: null,
      alertIndex: null,
      line: body.line,
      drawingId: body.drawingId,
      frequency: body.frequency ?? 'once',
      message: body.message ?? '',
      webhookUrl: null,
      status: 'active',
      lastTriggeredAt: null,
      createdAt: now,
    };
    alerts.push(alert);
    r.fulfill({ status: 201, json: { ...alert, webhookSecret: 's' } });
  });
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);

  // Draw a ray left to right, then alert on it from the properties bar.
  const box = (await page.getByTestId('chart').boundingBox())!;
  await page.getByRole('button', { name: 'More lines tools' }).click();
  await page.getByRole('menuitem', { name: 'Ray', exact: true }).click();
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.6);
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
  await page.getByRole('button', { name: 'Alert on this line' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create alert' });
  await expect(dialog.getByRole('tab', { name: 'line' })).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.getByTestId('line-summary')).toContainText('onward as drawn');
  await dialog.getByRole('combobox', { name: 'Line condition' }).selectOption('crossing_down');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toBeHidden();

  expect(created).toHaveLength(1);
  const sent = created[0] as {
    kind: string;
    condition: string;
    line: Record<string, number | string>;
    drawingId: string;
  };
  expect(sent.kind).toBe('drawing');
  expect(sent.condition).toBe('crossing_down');
  expect(sent.line.extend).toBe('right');
  expect(Number(sent.line.t1)).toBeLessThan(Number(sent.line.t2));
  expect(Number(sent.line.p2)).toBeGreaterThan(Number(sent.line.p1)); // drawn upward
  expect(typeof sent.drawingId).toBe('string');

  await page.getByRole('tab', { name: 'Alerts' }).click();
  await expect(page.getByRole('list', { name: 'Alerts' })).toContainText('crosses down line');
  await expect(page.getByRole('button', { name: /^Push notifications: / })).toBeVisible();
});

test('indicator alerts: generated ChartScript, chosen interval, listed with the alerts', async ({
  page,
}) => {
  const now = new Date().toISOString();
  await mockBackend(page, {
    session: {
      user: {
        id: 'u1',
        name: 'T',
        email: 't@example.test',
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
  await page.route('**/v1/layouts/bootstrap', (r) => r.fulfill({ status: 500, json: {} }));
  await page.route('**/v1/layouts', (r) => r.fulfill({ json: { layouts: [] } }));
  const created: Record<string, unknown>[] = [];
  const alerts: object[] = [];
  await page.route('**/v1/alerts', async (r) => {
    if (r.request().method() !== 'POST') return r.fulfill({ json: { alerts } });
    const body = r.request().postDataJSON();
    created.push(body);
    const alert = {
      id: '00000000-0000-4000-8000-0000000000a1',
      kind: 'script',
      ticker: body.ticker,
      condition: null,
      price: null,
      interval: body.interval,
      scriptName: body.name,
      alertIndex: body.alertIndex,
      frequency: body.frequency,
      message: body.message,
      webhookUrl: null,
      status: 'active',
      lastTriggeredAt: null,
      createdAt: now,
    };
    alerts.push(alert);
    return r.fulfill({ status: 201, json: { ...alert, webhookSecret: 's' } });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Create alert' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create alert' });
  await dialog.getByRole('tab', { name: 'indicator' }).click();
  await dialog.getByLabel('Indicator').selectOption('rsi-level');
  await dialog.getByLabel('Direction').selectOption('down');
  await dialog.getByLabel('Level').fill('30');
  await dialog.getByLabel('Interval').selectOption('4h');
  await expect(dialog.getByTestId('alert-summary')).toContainText('RSI(14) crosses below 30');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect.poll(() => created.length).toBe(1);
  expect(created[0]).toMatchObject({
    kind: 'script',
    ticker: 'BINANCE:BTCUSDT',
    interval: '4h',
    alertIndex: 0,
  });
  expect(String(created[0]!.source)).toContain('ta.crossunder(r, 30)');

  await page.getByRole('tab', { name: /alerts/i }).click();
  await expect(page.getByRole('list', { name: 'Alerts' }).getByRole('listitem')).toContainText(
    'RSI(14) crosses below 30 4h',
  );
});

test('watchlists: several lists, import, switch, rename, delete', async ({ page }) => {
  await mockBackend(page);
  // Quotes for whatever is asked, except unknown symbols.
  await page.route('**/v1/quotes**', (r) => {
    const tickers = (new URL(r.request().url()).searchParams.get('tickers') ?? '').split(',');
    r.fulfill({
      json: {
        quotes: tickers
          .filter((t) => t && !t.startsWith('FOO:'))
          .map((ticker) => ({ ticker, price: 1, dayOpen: 1, changePct: 0, time: END })),
      },
    });
  });
  await page.goto('/');
  const list = page.getByRole('combobox', { name: 'Watchlist' });
  await expect(list).toContainText('Watchlist');
  await page.getByRole('button', { name: 'New watchlist' }).click();
  await page.getByRole('textbox', { name: 'Watchlist name' }).fill('Alts');
  await page.keyboard.press('Enter');
  await expect(list.locator('option:checked')).toHaveText('Alts (0)');
  await page.getByRole('button', { name: 'Import symbols' }).click();
  await page
    .getByRole('textbox', { name: 'Symbols to import' })
    .fill('lbank:ethusdt, BYBIT:SOLUSDT junk FOO:BAR');
  await page.keyboard.press('Enter');
  // Only symbols the server knows are added.
  await expect(list.locator('option:checked')).toHaveText('Alts (2)');
  await expect(page.getByText(/Unknown, skipped: FOO:BAR/)).toBeVisible();
  await page.getByRole('button', { name: 'Rename watchlist' }).click();
  await page.getByRole('textbox', { name: 'Watchlist name' }).fill('Altcoins');
  await page.keyboard.press('Enter');
  await expect(list.locator('option:checked')).toHaveText('Altcoins (2)');
  // The first list is untouched.
  await list.selectOption({ label: 'Watchlist (8)' });
  await expect(page.getByTestId('last-BINANCE:BTCUSDT')).toBeVisible();
  await list.selectOption({ label: 'Altcoins (2)' });
  await page.getByRole('button', { name: 'Delete watchlist' }).click();
  await expect(list.locator('option')).toHaveCount(1);
});

test('order book: depth ladder with spread; clicking a price opens the order ticket', async ({
  page,
}) => {
  await mockMember(page);
  await page.route('**/v1/depth**', (r) =>
    r.fulfill({
      json: {
        ticker: 'BINANCE:BTCUSDT',
        bids: [
          [99.5, 2],
          [99, 3],
        ],
        asks: [
          [100.5, 1],
          [101, 4],
        ],
        time: 1,
      },
    }),
  );
  await page.goto('/');
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  await page.getByRole('tab', { name: 'Book' }).click();
  const book = page.getByRole('region', { name: 'Order book' });
  await expect(book.getByRole('list', { name: 'Asks' }).getByRole('button')).toHaveCount(2);
  await expect(page.getByTestId('spread')).toContainText('1.00 (0.995%)');
  await book.getByRole('list', { name: 'Bids' }).getByRole('button').first().click();
  await expect(page.getByRole('tab', { name: 'Paper trading' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('accounts: sign-up asks for the emailed code, then signs in; unverified sign-in goes to the code step', async ({
  page,
}) => {
  await mockBackend(page);
  const now = new Date().toISOString();
  const user = {
    id: 'u9',
    name: 'Ana',
    email: 'ana@example.test',
    emailVerified: false,
    createdAt: now,
    updatedAt: now,
  };
  let signedIn = false;
  await page.route('**/api/auth/get-session**', (r) =>
    r.fulfill({
      json: signedIn
        ? {
            user: { ...user, emailVerified: true },
            session: {
              id: 's9',
              userId: 'u9',
              token: 't',
              expiresAt: now,
              createdAt: now,
              updatedAt: now,
            },
          }
        : null,
    }),
  );
  await page.route('**/api/auth/sign-up/email', (r) => r.fulfill({ json: { token: null, user } }));
  await page.route('**/api/auth/sign-in/email', (r) =>
    r.fulfill({ status: 403, json: { code: 'EMAIL_NOT_VERIFIED', message: 'Email not verified' } }),
  );
  await page.route('**/api/auth/email-otp/verify-email', (r) => {
    if ((r.request().postDataJSON() as { otp: string }).otp !== '123456') {
      return r.fulfill({ status: 400, json: { code: 'INVALID_OTP', message: 'Invalid OTP' } });
    }
    signedIn = true;
    return r.fulfill({
      json: { status: true, token: 't', user: { ...user, emailVerified: true } },
    });
  });
  await page.goto('/');

  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Signing in to an unverified account lands on the code step.
  await dialog.getByLabel('Email', { exact: true }).fill(user.email);
  await dialog.getByRole('textbox', { name: 'Password', exact: true }).fill('password123');
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await expect(dialog.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await expect(dialog).toContainText('Verify your email to finish signing in');

  // Sign-up: no session until the code is entered.
  await dialog.getByRole('button', { name: 'Start over' }).click();
  await dialog.getByRole('button', { name: 'Create an account' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Ana');
  await dialog.getByRole('textbox', { name: 'Password', exact: true }).fill('password123');
  await dialog.getByRole('button', { name: 'Create account' }).click();
  await expect(dialog.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await expect(dialog).toContainText(user.email);
  // CI runs the production build, which must never offer the development code.
  if (process.env.CI) await expect(dialog).not.toContainText('123456');
  else await expect(dialog).toContainText('Use code 123456');
  await expect(dialog).toContainText(/resend in \d+s/);

  await dialog.getByLabel('Code', { exact: true }).fill('111111');
  await expect(dialog.getByRole('alert')).toHaveText(/code isn't right/);
  // A full code submits on its own.
  await dialog.getByLabel('Code', { exact: true }).fill('123456');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: `Account: ${user.email}` })).toBeVisible();
});

test('switching symbol fits the axis to the new prices, also after scaling by hand', async ({
  page,
}) => {
  await mockBackend(page);
  // ETH trades 10,000 times lower here: the old range would show an empty chart.
  await page.route('**/v1/bars**', (r) => {
    const ticker = new URL(r.request().url()).searchParams.get('ticker')!;
    const k = ticker.includes('ETH') ? 0.0001 : 1;
    const bars = makeBars(300, HOUR).map((b) => ({
      ...b,
      open: b.open * k,
      high: b.high * k,
      low: b.low * k,
      close: b.close * k,
    }));
    return r.fulfill({ json: { ticker, interval: '1h', bars, noMoreData: true } });
  });
  await page.goto('/?symbol=BINANCE%3ABTCUSDT');
  const range = () =>
    page.evaluate(() => {
      const charts = (
        window as unknown as {
          __charts?: Record<string, { visiblePriceRange(): { from: number; to: number } | null }>;
        }
      ).__charts;
      return Object.values(charts ?? {})[0]?.visiblePriceRange() ?? null;
    });
  await expect.poll(async () => (await range())?.to ?? 0).toBeGreaterThan(50);
  const before = (await range())!;
  const box = (await page.getByTestId('chart').boundingBox())!;
  const x = box.x + box.width - 15;
  await page.mouse.move(x, box.y + 150);
  await page.mouse.down();
  await page.mouse.move(x, box.y + 230, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await range())!.to).toBeGreaterThan(before.to);

  await page.getByTestId('last-BINANCE:ETHUSDT').click();
  await expect.poll(async () => (await range())?.to ?? 1).toBeLessThan(0.02);
  const eth = (await range())!;
  expect(eth.from).toBeGreaterThan(0.005);
});

test('drawing rail: the arrow is easy to hit, the group name stays, menus fit the window', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 620 });
  await mockBackend(page);
  await page.goto('/');
  const rail = page.getByRole('navigation', { name: 'Drawing tools' });
  const arrow = rail.getByRole('button', { name: 'More lines tools' });
  const size = (await arrow.boundingBox())!;
  expect(size.width).toBeGreaterThanOrEqual(24);
  expect(size.height).toBeGreaterThanOrEqual(24);

  // The group shows the tool picked by a shortcut and keeps it after leaving the tool.
  await page.getByTestId('chart').click();
  await page.keyboard.press('Alt+KeyH');
  await expect(rail.getByRole('button', { name: 'Horizontal line', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.keyboard.press('Escape');
  await expect(rail.getByRole('button', { name: 'Horizontal line', exact: true })).toBeVisible();
  await expect(rail.getByText('Lines', { exact: true })).toBeVisible();

  await rail.getByRole('button', { name: 'More annotation tools' }).click();
  const menu = (await page.getByRole('menu', { name: 'Annotation' }).boundingBox())!;
  expect(menu.y).toBeGreaterThanOrEqual(0);
  expect(menu.y + menu.height).toBeLessThanOrEqual(620);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'Annotation' })).toBeHidden();
});

test('guests: account features are hidden; a saved grid shows one chart and is kept', async ({
  page,
}) => {
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText('BTCUSDT · 1h');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();

  const header = page.getByRole('banner');
  for (const name of [
    'Replay',
    'Script',
    'Trade',
    'Create alert',
    'Chart layout',
    'Second timeframe',
  ])
    await expect(header.getByRole('button', { name, exact: true })).toHaveCount(0);
  for (const name of ['Indicators', 'Compare'])
    await expect(header.getByRole('button', { name })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Alerts' })).toHaveCount(0);
  await page.getByTestId('chart').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: /^Horizontal line at/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /^Add alert/ })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Left over from an earlier session on this device: four charts and an open script panel.
  await page.evaluate(() => {
    const ws = JSON.parse(localStorage.getItem('workspace:v1')!);
    const first = ws.state.charts[0];
    ws.state.grid = '2x2';
    ws.state.charts = [0, 1, 2, 3].map((i) => ({ ...first, id: i ? `x${i}` : first.id }));
    localStorage.setItem('workspace:v1', JSON.stringify(ws));
    localStorage.setItem(
      'script-editor:v1',
      JSON.stringify({ state: { open: true, tab: 'editor' }, version: 0 }),
    );
  });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByTestId('legend')).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'Script editor' })).toHaveCount(0);
  await page.getByRole('button', { name: '4h', exact: true }).click();
  await expect(page.getByTestId('legend')).toContainText('4h');
  const kept = await page.evaluate(
    () => JSON.parse(localStorage.getItem('workspace:v1')!).state.charts.length,
  );
  expect(kept).toBe(4);
});

test('drawing colors: the palette opens on screen; border, background and zone colors', async ({
  page,
}) => {
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByTestId('legend')).toContainText(/O\s*\d/);
  const stored = () =>
    page.evaluate(
      () =>
        (JSON.parse(localStorage.getItem('workspace:v1') ?? '{}').state?.drawings?.[
          'BINANCE:BTCUSDT'
        ] ?? []) as {
          tool: string;
          style: { color: string };
          options?: Record<string, unknown>;
        }[],
    );
  const box = (await page.getByTestId('chart').boundingBox())!;
  const click = (fx: number, fy: number) =>
    page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  const bar = page.getByTestId('drawing-properties');
  const view = page.viewportSize()!;
  // Real mouse presses at the swatch's place: it must be inside the window and on top.
  const choose = async (control: string, color: string) => {
    await bar.getByRole('button', { name: control, exact: true }).click();
    const pop = (await page.getByRole('group', { name: control, exact: true }).boundingBox())!;
    expect(pop.x).toBeGreaterThanOrEqual(0);
    expect(pop.y).toBeGreaterThanOrEqual(0);
    expect(pop.x + pop.width).toBeLessThanOrEqual(view.width);
    expect(pop.y + pop.height).toBeLessThanOrEqual(view.height);
    const s = (await page.getByRole('button', { name: `${control} ${color}` }).boundingBox())!;
    await page.mouse.click(s.x + s.width / 2, s.y + s.height / 2);
  };

  await page.getByRole('button', { name: 'Rectangle', exact: true }).click();
  await click(0.3, 0.3);
  await click(0.5, 0.5);
  await choose('Border color', '#e5484d');
  // The background keeps its color until it is changed itself.
  await expect
    .poll(async () => (await stored())[0])
    .toMatchObject({ style: { color: '#e5484d' }, options: { fillColor: '#2f8cf0' } });
  await choose('Background color', '#30a46c');
  await expect
    .poll(async () => (await stored())[0])
    .toMatchObject({ style: { color: '#e5484d' }, options: { fillColor: '#30a46c' } });
  await bar.getByRole('button', { name: 'Background color' }).click();
  await page.getByRole('slider', { name: 'Background color opacity' }).fill('50');
  await expect.poll(async () => (await stored())[0]?.options?.fillOpacity).toBe(0.5);
  await page.keyboard.press('Escape');

  // Inside the dialog, Escape closes the palette first, not the dialog.
  await bar.getByRole('button', { name: 'Drawing settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Rectangle settings' });
  await dialog.getByRole('button', { name: 'Background color' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('group', { name: 'Background color' })).toBeHidden();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'OK' }).click();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Long position', exact: true }).click();
  await click(0.6, 0.6);
  await click(0.75, 0.4);
  await choose('Target color', '#a855f7');
  await choose('Stop color', '#f0b429');
  await expect
    .poll(async () => (await stored())[1]?.options)
    .toMatchObject({ targetColor: '#a855f7', stopColor: '#f0b429' });
});
