import { z } from 'zod';
import { Interval } from './core';

/** Drawing as stored in a layout. `tool` stays a string here (validated by chart-core). */
export const DrawingRecord = z.object({
  id: z.string().max(64),
  tool: z.string().max(32),
  points: z.array(z.object({ time: z.number().finite(), price: z.number().finite() })).max(8),
  style: z.object({
    color: z.string().max(32),
    width: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    dash: z.enum(['solid', 'dashed', 'dotted']),
  }),
  text: z.string().max(500).optional(),
  locked: z.boolean().optional(),
  hidden: z.boolean().optional(),
});

export const StudyRecord = z.object({
  uid: z.string().max(64),
  type: z.string().max(32),
  params: z.record(z.string().max(32), z.number().finite()),
});

/** The part of a workspace that is saved to an account (theme stays per device). */
export const LayoutState = z.object({
  ticker: z.string().max(64),
  interval: Interval,
  seriesKind: z.enum(['candles', 'bars', 'line', 'area', 'heikin-ashi']),
  watchlist: z.array(z.string().max(64)).max(500),
  studies: z.array(StudyRecord).max(50),
  drawings: z.record(z.string().max(64), z.array(DrawingRecord).max(1000)),
  drawingStyle: DrawingRecord.shape.style,
  magnet: z.boolean(),
});
export type LayoutState = z.infer<typeof LayoutState>;

export const LayoutSummary = z.object({
  id: z.string(),
  name: z.string(),
  version: z.number().int(),
  updatedAt: z.string(),
});
export type LayoutSummary = z.infer<typeof LayoutSummary>;

export const Layout = LayoutSummary.extend({ state: LayoutState });
export type Layout = z.infer<typeof Layout>;

export const LayoutName = z.string().trim().min(1).max(80);

export const CreateLayout = z.object({ name: LayoutName, state: LayoutState });
export const UpdateLayout = z
  .object({ name: LayoutName.optional(), state: LayoutState.optional(), version: z.number().int() })
  .refine((v) => v.name !== undefined || v.state !== undefined, 'Nothing to update');
