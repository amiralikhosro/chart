import { describe, expect, it } from 'vitest';
import type { DrawingStyle } from '@repo/chart-core';
import {
  MAX_SAVED_COLORS,
  presetOf,
  presetPatch,
  toolDefaultsOf,
  uniquePresetName,
  withSavedColor,
  type ToolPreset,
} from './drawing-presets';

const preset = (id: string, name: string): ToolPreset => ({
  id,
  name,
  style: { color: '#123456', width: 2, dash: 'solid' },
  options: { showFill: true },
});

describe('saved colors', () => {
  it('keeps the newest first without duplicates, lowercased', () => {
    let list: string[] = [];
    list = withSavedColor(list, '#AABBCC');
    list = withSavedColor(list, '#112233');
    list = withSavedColor(list, '#aabbcc');
    expect(list).toEqual(['#aabbcc', '#112233']);
  });

  it('ignores palette colors and anything that is not #rrggbb', () => {
    expect(withSavedColor([], '#2F8CF0', ['#2f8cf0'])).toEqual([]);
    expect(withSavedColor(['#111111'], 'red')).toEqual(['#111111']);
  });

  it('caps the palette', () => {
    let list: string[] = [];
    for (let i = 0; i < MAX_SAVED_COLORS + 5; i++)
      list = withSavedColor(list, `#${i.toString(16).padStart(6, '0')}`);
    expect(list).toHaveLength(MAX_SAVED_COLORS);
    expect(list[0]).toBe(`#${(MAX_SAVED_COLORS + 4).toString(16).padStart(6, '0')}`);
  });
});

describe('tool presets', () => {
  it('names are unique per tool', () => {
    const list = [preset('1', 'Fib A'), preset('2', 'fib a 2')];
    expect(uniquePresetName(list, 'Fib B')).toBe('Fib B');
    expect(uniquePresetName(list, 'fib a')).toBe('fib a 3');
    expect(uniquePresetName([], '  ')).toBe('Preset');
  });

  it('new drawings start from the chosen default preset only', () => {
    const presets = { 'fib-retracement': [preset('1', 'Fib A'), preset('2', 'Fib B')] };
    expect(toolDefaultsOf(presets, { 'fib-retracement': '2' })).toEqual({
      'fib-retracement': {
        style: presets['fib-retracement'][1]!.style,
        options: { showFill: true },
      },
    });
    expect(toolDefaultsOf(presets, {})).toEqual({});
    expect(toolDefaultsOf(presets, { 'fib-retracement': 'gone', ray: '1' })).toEqual({});
  });
});

describe('preset text', () => {
  it('saves the drawing text and carries it to new drawings and applies', () => {
    const style: DrawingStyle = { color: '#123456', width: 2, dash: 'solid' };
    const saved = presetOf({ style, options: { fontSize: 14 }, text: 'Entry' });
    expect(saved).toEqual({ style, options: { fontSize: 14 }, text: 'Entry' });
    expect(presetPatch(saved).text).toBe('Entry');
    const p: ToolPreset = { id: '1', name: 'A', ...saved };
    expect(toolDefaultsOf({ text: [p] }, { text: '1' }).text?.text).toBe('Entry');
  });

  it('keeps the drawing text when the preset has none (older presets, empty text)', () => {
    const style: DrawingStyle = { color: '#123456', width: 2, dash: 'solid' };
    expect('text' in presetOf({ style, text: '' })).toBe(false);
    expect('text' in presetPatch({ style, options: {} })).toBe(false);
  });
});
