import { z } from 'zod';

export const ScriptVisibility = z.enum(['private', 'public']);

export const SaveScript = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default(''),
  source: z
    .string()
    .min(1)
    .max(64 * 1024),
  visibility: ScriptVisibility.default('private'),
});
export type SaveScript = z.input<typeof SaveScript>;

export const ScriptRecord = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  source: z.string(),
  visibility: ScriptVisibility,
  updatedAt: z.string(),
  /** Author's display name (public library). */
  author: z.string().optional(),
});
export type ScriptRecord = z.infer<typeof ScriptRecord>;
