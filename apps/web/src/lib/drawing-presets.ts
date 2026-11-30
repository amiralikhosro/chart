import type { DrawingOptions, DrawingStyle, ToolDefaults, ToolId } from '@repo/chart-core';

/** A saved customization of one drawing tool (style, settings and text; never points). */
export interface ToolPreset {
  id: string;
  name: string;
  style: DrawingStyle;
  options: DrawingOptions;
  /** Text (text tools) or note saved with the template; absent on older presets. */
  text?: string;
}

/** What a preset stores from a drawing (empty text is not kept). */
export function presetOf(d: {
  style: DrawingStyle;
  options?: DrawingOptions;
  text?: string;
}): Pick<ToolPreset, 'style' | 'options' | 'text'> {
  return {
    style: { ...d.style },
    options: structuredClone(d.options ?? {}),
    ...(d.text ? { text: d.text } : {}),
  };
}

/** The drawing patch that applies a preset (text only when the preset has one). */
export function presetPatch(p: Pick<ToolPreset, 'style' | 'options' | 'text'>): {
  style: DrawingStyle;
  options: DrawingOptions;
  text?: string;
} {
  return {
    style: { ...p.style },
    options: structuredClone(p.options),
    ...(p.text !== undefined ? { text: p.text } : {}),
  };
}

export const MAX_PRESETS_PER_TOOL = 12;
export const MAX_SAVED_COLORS = 16;

const HEX = /^#[0-9a-f]{6}$/i;

/**
 * Adds a custom color to the reusable palette (newest first, no duplicates). Colors already
 * in `builtin` and anything that isn't `#rrggbb` are ignored.
 */
export function withSavedColor(
  saved: readonly string[],
  color: string,
  builtin: readonly string[] = [],
): string[] {
  if (!HEX.test(color)) return [...saved];
  const c = color.toLowerCase();
  if (builtin.some((b) => b.toLowerCase() === c)) return [...saved];
  return [c, ...saved.filter((x) => x !== c)].slice(0, MAX_SAVED_COLORS);
}

/** `name`, or `name 2`, `name 3`… when a preset of that tool already has it. */
export function uniquePresetName(existing: readonly ToolPreset[], name: string): string {
  const base = name.trim().slice(0, 40) || 'Preset';
  const taken = new Set(existing.map((p) => p.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** Presets a tool starts new drawings from: its chosen default, per tool. */
export function toolDefaultsOf(
  presets: Readonly<Record<string, ToolPreset[] | undefined>>,
  defaults: Readonly<Record<string, string | undefined>>,
): ToolDefaults {
  const out: ToolDefaults = {};
  for (const [tool, id] of Object.entries(defaults)) {
    const p = id ? presets[tool]?.find((x) => x.id === id) : undefined;
    if (p)
      out[tool as ToolId] = {
        style: p.style,
        options: p.options,
        ...(p.text !== undefined ? { text: p.text } : {}),
      };
  }
  return out;
}
