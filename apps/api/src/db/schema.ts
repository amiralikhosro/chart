import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

// Better Auth core tables (user/session/account/verification).
// Regenerate with `pnpm dlx @better-auth/cli generate` when adding auth plugins.

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .$onUpdate(() => new Date()),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => [index('session_user_id_idx').on(t.userId)],
);

export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (t) => [index('account_user_id_idx').on(t.userId)],
);

export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index('verification_identifier_idx').on(t.identifier)],
);

/** Account-wide preferences (theme, time zone, drawing templates...), validated by @repo/types UserSettings. */
export const userSettings = pgTable('user_settings', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  settings: jsonb('settings').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Saved chart layouts (workspace state as JSON, validated by @repo/types LayoutState). */
export const layout = pgTable(
  'layout',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    state: jsonb('state').notNull(),
    /** Optimistic concurrency: every update must name the version it read. */
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('layout_user_id_updated_idx').on(t.userId, t.updatedAt)],
);

export const alertCondition = pgEnum('alert_condition', [
  'crossing',
  'crossing_up',
  'crossing_down',
  'greater_than',
  'less_than',
]);
export const alertFrequency = pgEnum('alert_frequency', ['once', 'every_time']);
export const alertStatus = pgEnum('alert_status', ['active', 'triggered', 'paused']);
export const alertKind = pgEnum('alert_kind', ['price', 'script', 'drawing']);

/** Price alerts. Evaluated by services/alerts (runtime SQL); DDL is owned here. */
export const alert = pgTable(
  'alert',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    kind: alertKind('kind').notNull().default('price'),
    ticker: text('ticker').notNull(),
    // Price alerts.
    condition: alertCondition('condition'),
    price: doublePrecision('price'),
    // Script alerts: one alert(...) condition of a ChartScript, on closed bars of `interval`.
    interval: text('interval'),
    scriptName: text('script_name'),
    scriptSource: text('script_source'),
    scriptInputs: jsonb('script_inputs').$type<number[]>(),
    alertIndex: smallint('alert_index'),
    // Drawing alerts: the line (two time/price points + extension) and its chart drawing.
    line: jsonb('line').$type<{
      t1: number;
      p1: number;
      t2: number;
      p2: number;
      extend: 'none' | 'left' | 'right' | 'both';
    }>(),
    drawingId: text('drawing_id'),
    frequency: alertFrequency('frequency').notNull().default('once'),
    message: text('message').notNull().default(''),
    webhookUrl: text('webhook_url'),
    /** HMAC key for X-Signature on webhook deliveries. */
    webhookSecret: text('webhook_secret').notNull(),
    status: alertStatus('status').notNull().default('active'),
    /** Why services/alerts paused it (a script that can't run); null otherwise. */
    error: text('error'),
    lastTriggeredAt: timestamp('last_triggered_at', { withTimezone: true }),
    /** Created, edited or resumed: prices before it don't fire it. */
    armedAt: timestamp('armed_at', { withTimezone: true }).notNull().defaultNow(),
    /** Script alerts: open time (UNIX s) of the bar they last fired on (one fire per bar). */
    lastFiredBar: bigint('last_fired_bar', { mode: 'number' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('alert_user_idx').on(t.userId),
    index('alert_active_ticker_idx').on(t.status, t.ticker),
    check(
      'alert_kind_fields',
      sql`(${t.kind} = 'price' AND ${t.condition} IS NOT NULL AND ${t.price} IS NOT NULL)
        OR (${t.kind} = 'script' AND ${t.interval} IS NOT NULL AND ${t.scriptSource} IS NOT NULL
            AND ${t.alertIndex} IS NOT NULL)
        OR (${t.kind}::text = 'drawing' AND ${t.condition} IS NOT NULL AND ${t.line} IS NOT NULL)`,
    ),
  ],
);

export const alertEvent = pgTable(
  'alert_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    alertId: uuid('alert_id')
      .notNull()
      .references(() => alert.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    ticker: text('ticker').notNull(),
    condition: alertCondition('condition'),
    level: doublePrecision('level'),
    price: doublePrecision('price').notNull(),
    message: text('message').notNull().default(''),
    firedAt: timestamp('fired_at', { withTimezone: true }).notNull().defaultNow(),
    /** HTTP status of the webhook delivery (null: none configured / not attempted). */
    webhookStatus: smallint('webhook_status'),
  },
  (t) => [
    index('alert_event_user_fired_idx').on(t.userId, t.firedAt),
    // Cascade from alert deletes, and the retention prune (fired_at alone).
    index('alert_event_alert_idx').on(t.alertId),
    index('alert_event_fired_idx').on(t.firedAt),
  ],
);

/**
 * Web Push subscriptions (one per browser/device). Endpoints are restricted to the known
 * push services by the API and again by services/alerts, which sends the pushes.
 */
export const pushSubscription = pgTable(
  'push_subscription',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    userAgent: text('user_agent').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('push_subscription_user_idx').on(t.userId)],
);

export const scriptVisibility = pgEnum('script_visibility', ['private', 'public']);

/** ChartScript sources saved by users; public ones form the community library. */
export const script = pgTable(
  'script',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    source: text('source').notNull(),
    visibility: scriptVisibility('visibility').notNull().default('private'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('script_user_idx').on(t.userId, t.updatedAt),
    index('script_public_idx').on(t.visibility, t.updatedAt),
  ],
);

// ------------------------------------------------------------------ paper trading
// services/broker fills orders (runtime SQL, guarded updates); the API only places,
// modifies and cancels. Every write is followed by pg_notify('paper_changed', accountId).

export const paperSide = pgEnum('paper_side', ['buy', 'sell']);
export const paperOrderType = pgEnum('paper_order_type', ['market', 'limit', 'stop']);
export const paperOrderStatus = pgEnum('paper_order_status', [
  'open',
  'filled',
  'cancelled',
  'rejected',
]);

export const paperAccount = pgTable('paper_account', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id')
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: 'cascade' }),
  currency: text('currency').notNull().default('USDT'),
  balance: doublePrecision('balance').notNull(),
  initialBalance: doublePrecision('initial_balance').notNull(),
  feeRate: doublePrecision('fee_rate').notNull().default(0.001),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const paperOrder = pgTable(
  'paper_order',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => paperAccount.id, { onDelete: 'cascade' }),
    ticker: text('ticker').notNull(),
    side: paperSide('side').notNull(),
    type: paperOrderType('type').notNull(),
    qty: doublePrecision('qty').notNull(),
    limitPrice: doublePrecision('limit_price'),
    stopPrice: doublePrecision('stop_price'),
    takeProfit: doublePrecision('take_profit'),
    stopLoss: doublePrecision('stop_loss'),
    reduceOnly: boolean('reduce_only').notNull().default(false),
    parentId: uuid('parent_id'),
    ocoGroup: uuid('oco_group'),
    status: paperOrderStatus('status').notNull().default('open'),
    filledQty: doublePrecision('filled_qty').notNull().default(0),
    filledPrice: doublePrecision('filled_price'),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('paper_order_account_status_idx').on(t.accountId, t.status),
    index('paper_order_open_idx').on(t.status, t.ticker),
    // OCO cancel inside every fill transaction: open siblings of one group.
    index('paper_order_oco_open_idx')
      .on(t.ocoGroup)
      .where(sql`${t.status} = 'open'`),
  ],
);

export const paperPosition = pgTable(
  'paper_position',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => paperAccount.id, { onDelete: 'cascade' }),
    ticker: text('ticker').notNull(),
    qty: doublePrecision('qty').notNull(),
    avgPrice: doublePrecision('avg_price').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.ticker] })],
);

export const paperFill = pgTable(
  'paper_fill',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => paperAccount.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => paperOrder.id, { onDelete: 'cascade' }),
    ticker: text('ticker').notNull(),
    side: paperSide('side').notNull(),
    qty: doublePrecision('qty').notNull(),
    price: doublePrecision('price').notNull(),
    fee: doublePrecision('fee').notNull(),
    realizedPnl: doublePrecision('realized_pnl').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('paper_fill_account_created_idx').on(t.accountId, t.createdAt),
    // FK cascade when an account reset deletes its orders.
    index('paper_fill_order_idx').on(t.orderId),
  ],
);
