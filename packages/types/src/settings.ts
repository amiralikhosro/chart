import { z } from 'zod';
import { DrawingRecord } from './layout';

/**
 * Account-wide preferences (`/v1/settings`), separate from layouts: they apply to every
 * layout and follow the user to every device. Every field is optional so older clients
 * and partial imports stay valid; unknown keys are stripped.
 */
const Color = z.string().max(32);
const ToolId = z.string().max(32);

export const ToolPresetRecord = z.object({
  id: z.string().max(64),
  name: z.string().max(60),
  style: DrawingRecord.shape.style,
  options: DrawingRecord.shape.options.unwrap().default({}),
  text: z.string().max(500).optional(),
});

export const SeriesStyleRecord = z.object({
  upColor: Color.optional(),
  downColor: Color.optional(),
  bodyVisible: z.boolean().optional(),
  borderVisible: z.boolean().optional(),
  wickVisible: z.boolean().optional(),
  lineColor: Color.optional(),
  lineWidth: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
});

export const SavedScreenRecord = z.object({
  name: z.string().max(40),
  query: z.string().max(2000),
  columns: z.array(z.string().max(16)).max(20),
});

/** There are about 50 drawing tools; records are keyed by tool. */
const fewTools = (r: object) => Object.keys(r).length <= 200;

export const UserSettings = z.object({
  theme: z.enum(['dark', 'light']).optional(),
  /** 'local' or an IANA zone. */
  timeZone: z.string().max(64).optional(),
  seriesStyle: SeriesStyleRecord.optional(),
  gridLines: z.object({ vert: z.boolean(), horz: z.boolean() }).optional(),
  savedColors: z.array(Color).max(32).optional(),
  toolPresets: z
    .record(ToolId, z.array(ToolPresetRecord).max(50))
    .refine(fewTools, 'too many tools')
    .optional(),
  toolDefaultPresets: z
    .record(ToolId, z.string().max(64))
    .refine(fewTools, 'too many tools')
    .optional(),
  favoriteTools: z.array(ToolId).max(64).optional(),
  screenerColumns: z.array(z.string().max(16)).max(20).optional(),
  screens: z.array(SavedScreenRecord).max(30).optional(),
});
export type UserSettings = z.infer<typeof UserSettings>;

/** GET/PUT `/v1/settings` response; `settings` is null until the account first saves. */
export interface SettingsResponse {
  settings: UserSettings | null;
  updatedAt: string | null;
}
