import { describe, expect, it } from 'vitest';
import { stroke, styleColor, textColorOf, withAlpha } from './draw-utils';
import type { DrawingStyle } from './model';

const base: DrawingStyle = { color: '#2f8cf0', width: 2, dash: 'solid' };

describe('styleColor / stroke opacity', () => {
  it('leaves the color alone when opacity is absent or 1', () => {
    expect(styleColor(base)).toBe('#2f8cf0');
    expect(styleColor({ ...base, opacity: 1 })).toBe('#2f8cf0');
  });

  it('applies alpha through withAlpha', () => {
    expect(styleColor({ ...base, opacity: 0.4 })).toBe(withAlpha('#2f8cf0', 0.4));
  });

  it('stroke() paints with the translucent color', () => {
    const calls: unknown[] = [];
    const ctx = {
      set strokeStyle(v: unknown) {
        calls.push(v);
      },
      set lineWidth(_v: unknown) {},
      set lineCap(_v: unknown) {},
      setLineDash(_v: unknown) {},
    } as CanvasRenderingContext2D;
    stroke(ctx, { ...base, opacity: 0.25 });
    expect(calls[0]).toBe(withAlpha('#2f8cf0', 0.25));
  });
});

describe('textColorOf', () => {
  const style = { color: '#ff0000', width: 2, dash: 'solid' } as const;

  it('follows the line opacity by default', () => {
    expect(textColorOf(style, undefined)).toBe('#ff0000');
    expect(textColorOf({ ...style, opacity: 0.5 }, {})).toBe('rgba(255, 0, 0, 0.5)');
  });

  it('uses its own opacity and color when set', () => {
    expect(textColorOf({ ...style, opacity: 0.5 }, { textOpacity: 1 })).toBe('#ff0000');
    expect(textColorOf(style, { textOpacity: 0.25, textColor: '#00ff00' })).toBe(
      'rgba(0, 255, 0, 0.25)',
    );
    expect(textColorOf(style, { textOpacity: 0.4 }, '#fff')).toBe('rgba(255, 255, 255, 0.4)');
  });
});
