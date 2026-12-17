import { createChartCore, type Bar, type ChartCore, type ChartTheme } from '@repo/chart-core';

// Runs inside the page (see chart.mjs). Everything is deterministic: same bars every run.

const c = '#22ab94';
const theme = {
  background: '#0b0e14',
  text: '#9aa4b2',
  grid: '#1c2230',
  up: c,
  down: '#f23645',
  line: '#4f8cff',
  areaTop: 'rgba(79, 140, 255, 0.3)',
  areaBottom: 'rgba(79, 140, 255, 0)',
  labelText: '#e6edf3',
  labelBg: '#1c2230',
  anchorFill: '#0b0e14',
  profileInside: 'rgba(79, 140, 255, 0.3)',
  profileOutside: 'rgba(79, 140, 255, 0.15)',
  profilePoc: '#f0b429',
} as ChartTheme;

function bars(n: number, step: number): Bar[] {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const t0 = 1_700_000_000 - (1_700_000_000 % step);
  let p = 40_000;
  return Array.from({ length: n }, (_, i) => {
    const open = p;
    const close = (p = Math.max(1, p * (1 + (rnd() - 0.5) * 0.004)));
    const high = Math.max(open, close) * (1 + rnd() * 0.001);
    const low = Math.min(open, close) * (1 - rnd() * 0.001);
    return { time: t0 + i * step, open, high, low, close, volume: rnd() * 100 };
  });
}

/** The app computes this in WASM, also over the whole history; here plain JS stands in. */
function heikinAshi(src: readonly Bar[]): Bar[] {
  let o = 0;
  let cl = 0;
  return src.map((b, i) => {
    const close = (b.open + b.high + b.low + b.close) / 4;
    o = i ? (o + cl) / 2 : (b.open + b.close) / 2;
    cl = close;
    return {
      ...b,
      open: o,
      close,
      high: Math.max(b.high, o, close),
      low: Math.min(b.low, o, close),
    };
  });
}

const raf = () => new Promise<number>((r) => requestAnimationFrame(r));
/** Main-thread time of everything scheduled for a frame. */
let frameWork = 0;
const nativeRaf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (cb) =>
  nativeRaf((t) => {
    const s = performance.now();
    cb(t);
    frameWork += performance.now() - s;
  });

function stats(v: number[]) {
  const s = [...v].sort((a, b) => a - b);
  const at = (q: number) => +s[Math.min(s.length - 1, Math.floor(q * s.length))]!.toFixed(3);
  return { p50: at(0.5), p95: at(0.95), max: at(1) };
}

async function frames(n: number, act: (i: number) => void) {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    frameWork = 0;
    const s = performance.now();
    act(i);
    const sync = performance.now() - s;
    await raf();
    await raf();
    out.push(sync + frameWork);
  }
  return stats(out);
}

function addStudies(chart: ChartCore, data: Bar[], count: number) {
  for (let k = 0; k < count; k++)
    chart.setStudy({
      id: `s${k}`,
      pane: k % 2 ? 'separate' : 'overlay',
      lines: [
        {
          id: 'l',
          kind: 'line',
          color: theme.line,
          values: data.map((b, i) => (k % 2 ? Math.sin(i / 9) * 50 : b.close * (1 + k / 500))),
        },
      ],
    } as Parameters<ChartCore['setStudy']>[0]);
}

async function run() {
  const host = document.getElementById('chart')!;
  const wheel = (dy: number, dx = 0) =>
    host.firstElementChild!.dispatchEvent(
      new WheelEvent('wheel', {
        deltaX: dx,
        deltaY: dy,
        clientX: 500,
        clientY: 200,
        cancelable: true,
      }),
    );
  const out: Record<string, unknown> = {};

  for (const n of [1_000, 10_000, 100_000]) {
    const data = bars(n, 60);
    const chart = createChartCore(host, { theme, heikinAshi });
    const s = performance.now();
    frameWork = 0;
    chart.setBars(data);
    chart.fitContent();
    const load = performance.now() - s;
    await raf();
    await raf();
    const res: Record<string, unknown> = { 'load + first frame': +(load + frameWork).toFixed(2) };
    addStudies(chart, data, 4);
    await raf();
    await raf();
    res['pan'] = await frames(120, () => wheel(0, -40));
    res['tick (candles)'] = await frames(60, (i) =>
      chart.updateBar({ ...data.at(-1)!, close: data.at(-1)!.close * (1 + i / 1e5) }),
    );
    chart.setSeriesKind('heikin-ashi');
    await raf();
    res['tick (heikin-ashi)'] = await frames(60, (i) =>
      chart.updateBar({ ...data.at(-1)!, close: data.at(-1)!.close * (1 + i / 1e5) }),
    );
    chart.setSeriesKind('candles');
    for (let i = 0; i < 40; i++) wheel(400); // all the way out: 0.5 px per bar
    await raf();
    res['pan, zoomed far out'] = await frames(120, () => wheel(0, -40));
    out[`${n} bars`] = res;
    chart.destroy();
  }

  // Many drawings.
  {
    const data = bars(10_000, 60);
    const chart = createChartCore(host, { theme, heikinAshi });
    chart.setBars(data);
    chart.fitContent();
    chart.setDrawings(
      Array.from({ length: 200 }, (_, i) => {
        const a = data[9_800 + (i % 180)]!;
        const b = data[9_810 + (i % 180)]!;
        return {
          id: `d${i}`,
          tool: (['trend-line', 'rectangle', 'fib-retracement', 'horizontal-line'] as const)[
            i % 4
          ]!,
          points: [
            { time: a.time, price: a.low },
            { time: b.time, price: b.high },
          ].slice(0, i % 4 === 3 ? 1 : 2),
          style: { color: c, width: 1, dash: 'solid' },
        };
      }),
    );
    await raf();
    await raf();
    out['200 drawings'] = { pan: await frames(120, () => wheel(0, -10)) };
    chart.destroy();
  }

  // New bars arriving on a long chart (each one extends the time axis).
  {
    const chart = createChartCore(host, { theme, heikinAshi });
    const all = bars(10_500, 1);
    chart.setBars(all.slice(0, 10_000));
    chart.fitContent();
    await raf();
    out['new bar on 10,000'] = await frames(200, (i) => chart.updateBar(all[10_000 + i]!));
    chart.destroy();
  }
  out['canvases left after destroy'] = document.querySelectorAll('canvas').length;
  return out;
}

(window as unknown as { bench: typeof run }).bench = run;
