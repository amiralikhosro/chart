#!/usr/bin/env python3
"""Golden fixtures for engine-core, from an independent plain-Python implementation.

Run:  python3 crates/engine-core/tests/golden/gen.py
Writes input.csv and one CSV per indicator next to this file. Rust tests compare at 1e-9.

Conventions (the real source of drift between libraries is seeding, not arithmetic).
Target is TA-Lib compatibility unless noted:
  SMA      first value at index period-1.
  EMA      alpha = 2/(n+1); seeded with the SMA of the first n inputs (TA-Lib default).
  WMA      linear weights 1..n (newest = n); first value at index n-1.
  RSI      Wilder. First value at index n: average gain/loss = simple mean of the first n
           changes, then avg = (prev*(n-1) + x)/n. avg_loss == 0 -> 100, or 0 when flat (0/0).
  MACD     fast/slow EMAs each seeded with their own SMA (DIFFERS from TA-Lib, which
           re-seeds the fast EMA at the slow lookback; values converge after warm-up).
           Signal = EMA(signal) of MACD seeded with the SMA of the first `signal` MACD values.
           Histogram = MACD - signal.
  BBANDS   middle = SMA(n); stddev is POPULATION (divide by n, TA-Lib default); k = 2.
  ATR      Wilder. TR[0] is undefined (no previous close). First ATR at index n =
           mean(TR[1..=n]); then (prev*(n-1) + TR)/n. (TA-Lib)
  STOCH    fastK = 100*(C-LL)/(HH-LL) over k (0 when HH == LL); slowK = SMA(fastK, k_smooth);
           slowD = SMA(slowK, d). Defaults 14/3/3. (TA-Lib STOCH with SMA MA types)
  OBV      OBV[0] = volume[0]; then +/- volume on up/down close, unchanged on equal. (TA-Lib)
  VWAP     sum(typical*vol)/sum(vol), typical = (H+L+C)/3, reset at each UTC day start;
           NaN while the session volume is 0. (No TA-Lib equivalent.)
  VPROFILE Volume profile over the given bars: N equal rows from min(low) to max(high); each
           bar's volume is spread over its [low, high] in proportion to the overlap with each
           row; a bar with high == low puts all of it in the row containing that price (the
           top row includes the top edge). POC = the row with most volume (lowest index on
           ties). Value area: start at POC, repeatedly add the neighbouring row (above or
           below) with more volume (above on ties) until >= 70% of the total.
  SESSIONS Session occurrence id per bar comes from the caller (here: the UTC day number for
           bars from 08:00 to 15:59 UTC, else -1). Each run of equal ids >= 0 gives start/end
           index, open of the first bar, max high, min low, close of the last bar, and the mean
           typical price (H+L+C)/3 of its bars.
  HA       Heikin Ashi: close=(O+H+L+C)/4; open[0]=(O0+C0)/2, open[i]=(open[i-1]+close[i-1])/2;
           high=max(H, open, close); low=min(L, open, close).
  BRICKS   Time-independent charts. Each output bar has the time of the source bar that
           created it + k seconds (k-th created by that bar). Volume accrues to the brick in
           progress; a bar that creates bricks gives its accrued volume to the first one.
  RENKO    closes, fixed box. top/bottom = last brick's (first close initially); up brick
           [top, top+box] when close >= top+box, down [bottom-box, bottom] when
           close <= bottom-box (repeat within a bar). Completed bricks only. box = 1.0.
  LBREAK   closes, 3 lines. First line from the first close to the first different close.
           Continue when close passes the last line's close (open = last close); reverse when
           it passes the extreme of the last 3 lines (open = last open).
  KAGI     closes, reversal 1.0 absolute: extend while moving the line's way; new line from
           the end when price retraces >= reversal. Last line forming.
  PNF      high/low method, box 0.5, 3-box reversal. X top level floor(H/box+1e-9)*box,
           O bottom ceil(L/box-1e-9)*box. First column from the first close's level after a
           one-box move. Extension before reversal; a reversal starts one box beyond.
  RANGE    range 1.5. Walk each bar O -> nearer extreme (H on ties) -> other -> C; a bar
           closes at exactly low+range / high-range and the next opens there. A source bar's
           volume goes to the bar in progress after it is walked. Last bar forming.
"""
import csv, math, os, random

HERE = os.path.dirname(os.path.abspath(__file__))
NAN = float("nan")


def data(n=400, seed=7):
    rnd = random.Random(seed)
    t0 = 1_700_000_000 - 1_700_000_000 % 86_400 + 3_600 * 5  # 05:00 UTC, crosses day boundaries
    rows, close = [], 100.0
    for i in range(n):
        o = close
        close = max(1.0, o * (1 + rnd.uniform(-0.02, 0.02)))
        h = max(o, close) * (1 + rnd.uniform(0, 0.01))
        lo = min(o, close) * (1 - rnd.uniform(0, 0.01))
        v = 0.0 if i in (3, 4) else round(rnd.uniform(10, 1000), 3)  # zero-volume bars exercise VWAP
        if i == 50:
            h = lo = o = close  # flat bar: HH == LL edge for stochastic windows
        rows.append((t0 + i * 3_600, o, h, lo, close, v))
    return rows


def sma(x, n):
    out = [NAN] * len(x)
    for i in range(n - 1, len(x)):
        out[i] = sum(x[i - n + 1 : i + 1]) / n
    return out


def ema(x, n):
    out, a = [NAN] * len(x), 2 / (n + 1)
    valid = [i for i, v in enumerate(x) if not math.isnan(v)]
    if len(valid) < n:
        return out
    start = valid[0]
    seed_end = start + n - 1
    prev = sum(x[start : seed_end + 1]) / n
    out[seed_end] = prev
    for i in range(seed_end + 1, len(x)):
        prev = prev + a * (x[i] - prev)
        out[i] = prev
    return out


def wma(x, n):
    out, den = [NAN] * len(x), n * (n + 1) / 2
    for i in range(n - 1, len(x)):
        out[i] = sum(x[i - n + 1 + k] * (k + 1) for k in range(n)) / den
    return out


def rsi(x, n):
    out = [NAN] * len(x)
    if len(x) <= n:
        return out
    ch = [x[i] - x[i - 1] for i in range(1, len(x))]
    g = sum(max(c, 0) for c in ch[:n]) / n
    l = sum(max(-c, 0) for c in ch[:n]) / n

    def val(g, l):
        if l == 0:
            return 100.0 if g > 0 else 0.0
        return 100 - 100 / (1 + g / l)

    out[n] = val(g, l)
    for i in range(n + 1, len(x)):
        c = ch[i - 1]
        g = (g * (n - 1) + max(c, 0)) / n
        l = (l * (n - 1) + max(-c, 0)) / n
        out[i] = val(g, l)
    return out


def macd(x, fast, slow, sig):
    f, s = ema(x, fast), ema(x, slow)
    m = [a - b if not (math.isnan(a) or math.isnan(b)) else NAN for a, b in zip(f, s)]
    sg = ema(m, sig)
    h = [a - b if not (math.isnan(a) or math.isnan(b)) else NAN for a, b in zip(m, sg)]
    return m, sg, h


def bbands(x, n, k):
    mid = sma(x, n)
    up, lo = [NAN] * len(x), [NAN] * len(x)
    for i in range(n - 1, len(x)):
        w = x[i - n + 1 : i + 1]
        sd = math.sqrt(sum((v - mid[i]) ** 2 for v in w) / n)
        up[i], lo[i] = mid[i] + k * sd, mid[i] - k * sd
    return mid, up, lo


def atr(h, l, c, n):
    out = [NAN] * len(c)
    tr = [NAN] + [max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1])) for i in range(1, len(c))]
    if len(c) <= n:
        return out
    prev = sum(tr[1 : n + 1]) / n
    out[n] = prev
    for i in range(n + 1, len(c)):
        prev = (prev * (n - 1) + tr[i]) / n
        out[i] = prev
    return out


def stoch(h, l, c, k, ks, d):
    fk = [NAN] * len(c)
    for i in range(k - 1, len(c)):
        hh, ll = max(h[i - k + 1 : i + 1]), min(l[i - k + 1 : i + 1])
        fk[i] = 0.0 if hh == ll else 100 * (c[i] - ll) / (hh - ll)

    def sma_nan(x, n):
        out = [NAN] * len(x)
        for i in range(len(x)):
            w = x[i - n + 1 : i + 1] if i >= n - 1 else []
            if len(w) == n and not any(math.isnan(v) for v in w):
                out[i] = sum(w) / n
        return out

    sk = sma_nan(fk, ks)
    return sk, sma_nan(sk, d)


def obv(c, v):
    out = [v[0]]
    for i in range(1, len(c)):
        out.append(out[-1] + (v[i] if c[i] > c[i - 1] else -v[i] if c[i] < c[i - 1] else 0))
    return out


def vwap(t, h, l, c, v):
    out, day, pv, vv = [], None, 0.0, 0.0
    for i in range(len(c)):
        d = t[i] // 86_400
        if d != day:
            day, pv, vv = d, 0.0, 0.0
        pv += (h[i] + l[i] + c[i]) / 3 * v[i]
        vv += v[i]
        out.append(pv / vv if vv > 0 else NAN)
    return out


def heikin_ashi(o, h, l, c):
    ho, hh, hl, hc = [], [], [], []
    for i in range(len(c)):
        close = (o[i] + h[i] + l[i] + c[i]) / 4
        op = (o[0] + c[0]) / 2 if i == 0 else (ho[-1] + hc[-1]) / 2
        ho.append(op)
        hc.append(close)
        hh.append(max(h[i], op, close))
        hl.append(min(l[i], op, close))
    return ho, hh, hl, hc


def volume_profile(h, l, v, rows, va=0.7):
    lo, hi = min(l), max(h)
    out = [0.0] * rows
    if hi == lo:
        out[0] = sum(v)
        return lo, hi, out, 0, 0, 0
    step = (hi - lo) / rows

    def row_of(price):
        return min(rows - 1, int((price - lo) / step))

    for bh, bl, bv in zip(h, l, v):
        if bh == bl:
            out[row_of(bh)] += bv
            continue
        for r in range(row_of(bl), row_of(bh) + 1):
            r_lo, r_hi = lo + r * step, lo + (r + 1) * step
            overlap = min(bh, r_hi) - max(bl, r_lo)
            if overlap > 0:
                out[r] += bv * overlap / (bh - bl)
    poc = max(range(rows), key=lambda r: (out[r], -r))
    total = sum(out)
    a, b, acc = poc, poc, out[poc]
    while acc < va * total and (a > 0 or b < rows - 1):
        up = out[b + 1] if b < rows - 1 else -1
        down = out[a - 1] if a > 0 else -1
        if up >= down:
            b += 1
            acc += out[b]
        else:
            a -= 1
            acc += out[a]
    return lo, hi, out, poc, a, b


# ------------------------------------------------------------------ bricks


def brick_times(t, srcs):
    out, prev, k = [], None, 0
    for s in srcs:
        k = k + 1 if s == prev else 0
        out.append(t[s] + k)
        prev = s
    return out


def as_cols(t, bricks):
    # bricks: list of [src, open, high, low, close, volume]
    return {
        "time": brick_times(t, [b[0] for b in bricks]),
        "open": [b[1] for b in bricks],
        "high": [b[2] for b in bricks],
        "low": [b[3] for b in bricks],
        "close": [b[4] for b in bricks],
        "volume": [b[5] for b in bricks],
    }


def span(src, o, c, vol):
    return [src, o, max(o, c), min(o, c), c, vol]


def renko(c, v, box):
    top = bottom = c[0]
    out, acc = [], 0.0
    for i in range(len(c)):
        acc += v[i]
        while True:
            if c[i] >= top + box:
                o, cl = top, top + box
            elif c[i] <= bottom - box:
                o, cl = bottom, bottom - box
            else:
                break
            out.append(span(i, o, cl, acc))
            acc = 0.0
            top, bottom = max(o, cl), min(o, cl)
    return out


def line_break(c, v, n):
    out, acc = [], 0.0
    for i in range(len(c)):
        acc += v[i]
        x = c[i]
        if not out:
            if x != c[0]:
                out.append(span(i, c[0], x, acc))
                acc = 0.0
            continue
        last = out[-1]
        lo_, hi_ = min(b[3] for b in out[-n:]), max(b[2] for b in out[-n:])
        rising = last[4] > last[1]
        opening = None
        if (rising and x > last[4]) or (not rising and x < last[4]):
            opening = last[4]
        elif (rising and x < lo_) or (not rising and x > hi_):
            opening = last[1]
        if opening is not None:
            out.append(span(i, opening, x, acc))
            acc = 0.0
    return out


def kagi(c, v, rev):
    out, acc = [], 0.0
    for i in range(len(c)):
        acc += v[i]
        x = c[i]
        if not out:
            if x != c[0]:
                out.append(span(i, c[0], x, acc))
                acc = 0.0
            continue
        cur = out[-1]
        rising = cur[4] > cur[1]
        if (rising and x > cur[4]) or (not rising and x < cur[4]):
            out[-1] = span(cur[0], cur[1], x, cur[5] + acc)
        elif (rising and cur[4] - x >= rev) or (not rising and x - cur[4] >= rev):
            out.append(span(i, cur[4], x, acc))
        else:
            out[-1][5] += acc
        acc = 0.0
    return out


def pnf(h, l, c, v, box, reversal):
    up_lvl = lambda x: math.floor(x / box + 1e-9) * box
    dn_lvl = lambda x: math.ceil(x / box - 1e-9) * box
    base = up_lvl(c[0])
    out, acc = [], 0.0
    for i in range(len(c)):
        acc += v[i]
        u, d = up_lvl(h[i]), dn_lvl(l[i])
        if not out:
            if u >= base + box - 1e-9:
                out.append(span(i, base, u, acc))
                acc = 0.0
            elif d <= base - box + 1e-9:
                out.append(span(i, base, d, acc))
                acc = 0.0
            continue
        col = out[-1]
        x_col = col[4] > col[1]
        if x_col and u > col[4] + 1e-9:
            out[-1] = span(col[0], col[1], u, col[5] + acc)
        elif not x_col and d < col[4] - 1e-9:
            out[-1] = span(col[0], col[1], d, col[5] + acc)
        elif x_col and col[4] - d >= reversal * box - 1e-9:
            out.append(span(i, col[4] - box, d, acc))
        elif not x_col and u - col[4] >= reversal * box - 1e-9:
            out.append(span(i, col[4] + box, u, acc))
        else:
            out[-1][5] += acc
        acc = 0.0
    return out


def range_bars(o, h, l, c, v, rng):
    out = []  # [src, open, high, low, close, volume]
    for i in range(len(c)):
        path = [o[i], h[i], l[i], c[i]] if h[i] - o[i] <= o[i] - l[i] else [o[i], l[i], h[i], c[i]]
        for p in path:
            if not out:
                out.append([i, p, p, p, p, 0.0])
                continue
            while True:
                cur = out[-1]
                if p > cur[3] + rng + 1e-12:
                    edge = cur[3] + rng
                elif p < cur[2] - rng - 1e-12:
                    edge = cur[2] - rng
                else:
                    break
                cur[2], cur[3], cur[4] = max(cur[2], edge), min(cur[3], edge), edge
                out.append([i, edge, edge, edge, edge, 0.0])
            cur = out[-1]
            cur[2], cur[3], cur[4] = max(cur[2], p), min(cur[3], p), p
        out[-1][5] += v[i]
    return out


def session_ids(t):
    return [ti // 86_400 if 8 <= (ti % 86_400) // 3_600 < 16 else -1 for ti in t]


def session_ranges(o, h, l, c, ids):
    out = []
    i = 0
    while i < len(ids):
        if ids[i] < 0:
            i += 1
            continue
        start, sid = i, ids[i]
        while i < len(ids) and ids[i] == sid:
            i += 1
        end = i - 1
        bars = range(start, end + 1)
        out.append(
            [
                float(start),
                float(end),
                o[start],
                max(h[k] for k in bars),
                min(l[k] for k in bars),
                c[end],
                sum((h[k] + l[k] + c[k]) / 3.0 for k in bars) / len(bars),
            ]
        )
    return out


def write(name, cols):
    with open(os.path.join(HERE, f"{name}.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(cols.keys())
        for row in zip(*cols.values()):
            w.writerow(["nan" if isinstance(v, float) and math.isnan(v) else repr(v) for v in row])


if __name__ == "__main__":
    rows = data()
    t, o, h, l, c, v = (list(col) for col in zip(*rows))
    write("input", {"time": t, "open": o, "high": h, "low": l, "close": c, "volume": v})
    write("sma_20", {"v": sma(c, 20)})
    write("ema_20", {"v": ema(c, 20)})
    write("wma_20", {"v": wma(c, 20)})
    write("rsi_14", {"v": rsi(c, 14)})
    m, s, hst = macd(c, 12, 26, 9)
    write("macd_12_26_9", {"macd": m, "signal": s, "hist": hst})
    mid, up, lo = bbands(c, 20, 2.0)
    write("bbands_20_2", {"middle": mid, "upper": up, "lower": lo})
    write("atr_14", {"v": atr(h, l, c, 14)})
    sk, sd = stoch(h, l, c, 14, 3, 3)
    write("stoch_14_3_3", {"k": sk, "d": sd})
    write("obv", {"v": obv(c, v)})
    write("vwap", {"v": vwap(t, h, l, c, v)})
    lo_, hi_, prof, poc, va_lo, va_hi = volume_profile(h, l, v, 24)
    write("vprofile_24", {"rows": prof})
    write("vprofile_24_meta", {"v": [lo_, hi_, float(poc), float(va_lo), float(va_hi)]})
    sids = session_ids(t)
    write("sessions_ids", {"id": [float(x) for x in sids]})
    rng = session_ranges(o, h, l, c, sids)
    keys = ["start", "end", "open", "high", "low", "close", "average"]
    write("sessions", {k: [r[j] for r in rng] for j, k in enumerate(keys)})
    ho, hh, hl, hc = heikin_ashi(o, h, l, c)
    write("heikin_ashi", {"open": ho, "high": hh, "low": hl, "close": hc})
    write("renko_1", as_cols(t, renko(c, v, 1.0)))
    write("line_break_3", as_cols(t, line_break(c, v, 3)))
    write("kagi_1", as_cols(t, kagi(c, v, 1.0)))
    write("pnf_05_3", as_cols(t, pnf(h, l, c, v, 0.5, 3)))
    write("range_15", as_cols(t, range_bars(o, h, l, c, v, 1.5)))
    print("wrote fixtures to", HERE)
