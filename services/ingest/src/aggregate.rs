//! Server-side bar aggregation: every intraday interval from the 1m stream, 3D/1W/1M…12M
//! from the 1D stream. Binance has one kline stream per interval, which doesn't scale to
//! hundreds of symbols (20+ streams each); aggregating 2 streams here matches the API exactly
//! (`time_bucket` over the same stored bars).
//!
//! A bucket that is already under way when we first see it is *seeded* from the database
//! (the source bars before a boundary). Until then nothing is published for it: a partial
//! bucket would overwrite the correct bar clients loaded over REST.

use std::collections::{HashMap, HashSet};

use crate::binance::Bar;

/// Derived intervals and the source they come from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Derived {
    M2,
    M3,
    M5,
    M10,
    M15,
    M30,
    M45,
    H1,
    H2,
    H3,
    H4,
    H6,
    H8,
    H12,
    D3,
    W1,
    Mo1,
    Mo3,
    Mo6,
    Mo12,
}

pub const FROM_MINUTE: [Derived; 14] = [
    Derived::M2,
    Derived::M3,
    Derived::M5,
    Derived::M10,
    Derived::M15,
    Derived::M30,
    Derived::M45,
    Derived::H1,
    Derived::H2,
    Derived::H3,
    Derived::H4,
    Derived::H6,
    Derived::H8,
    Derived::H12,
];
pub const FROM_DAY: [Derived; 6] = [
    Derived::D3,
    Derived::W1,
    Derived::Mo1,
    Derived::Mo3,
    Derived::Mo6,
    Derived::Mo12,
];

const DAY: i64 = 86_400;

impl Derived {
    /// Interval name as clients and the gateway know it (matches `Interval` in @repo/types).
    pub fn name(self) -> &'static str {
        match self {
            Self::M2 => "2m",
            Self::M3 => "3m",
            Self::M5 => "5m",
            Self::M10 => "10m",
            Self::M15 => "15m",
            Self::M30 => "30m",
            Self::M45 => "45m",
            Self::H1 => "1h",
            Self::H2 => "2h",
            Self::H3 => "3h",
            Self::H4 => "4h",
            Self::H6 => "6h",
            Self::H8 => "8h",
            Self::H12 => "12h",
            Self::D3 => "3D",
            Self::W1 => "1W",
            Self::Mo1 => "1M",
            Self::Mo3 => "3M",
            Self::Mo6 => "6M",
            Self::Mo12 => "12M",
        }
    }

    /// Made of 1m bars (else of 1D bars).
    pub fn from_minute(self) -> bool {
        !FROM_DAY.contains(&self)
    }

    /// Source bar length in seconds.
    pub fn source_step(self) -> i64 {
        if self.from_minute() { 60 } else { DAY }
    }

    /// Calendar length in months for the month-based intervals.
    fn months(self) -> Option<i64> {
        match self {
            Self::Mo1 => Some(1),
            Self::Mo3 => Some(3),
            Self::Mo6 => Some(6),
            Self::Mo12 => Some(12),
            _ => None,
        }
    }

    /// Fixed length in seconds; `None` for month-based intervals.
    fn secs(self) -> Option<i64> {
        Some(match self {
            Self::M2 => 120,
            Self::M3 => 180,
            Self::M5 => 300,
            Self::M10 => 600,
            Self::M15 => 900,
            Self::M30 => 1800,
            Self::M45 => 2700,
            Self::H1 => 3600,
            Self::H2 => 7200,
            Self::H3 => 10_800,
            Self::H4 => 14_400,
            Self::H6 => 21_600,
            Self::H8 => 28_800,
            Self::H12 => 43_200,
            Self::D3 => 3 * DAY,
            Self::W1 => 7 * DAY,
            Self::Mo1 | Self::Mo3 | Self::Mo6 | Self::Mo12 => return None,
        })
    }

    /// Start of the bucket containing `t` (UNIX seconds, UTC). Weeks start on Monday,
    /// matching Binance and the default `time_bucket` origin of `TimescaleDB`. Month
    /// buckets (1/3/6/12) align to January, like `time_bucket(.., 'UTC')` (origin 2000-01-01).
    /// Fixed lengths that divide a day, and 3 days, align to the epoch: the `TimescaleDB`
    /// origin 2000-01-03 lies a whole multiple of 3 days after it.
    pub fn bucket(self, t: i64) -> i64 {
        if let Some(n) = self.months() {
            let (y, m, _) = civil_from_days(t.div_euclid(DAY));
            let index = y * 12 + i64::from(m) - 1;
            return month_start(index - index.rem_euclid(n));
        }
        match self {
            // 1970-01-01 was a Thursday: Monday-aligned weeks are offset by 4 days.
            Self::W1 => t - (t - 4 * DAY).rem_euclid(7 * DAY),
            other => t - t.rem_euclid(other.secs().unwrap_or(60)),
        }
    }

    /// Start of the bucket after the one starting at `start`.
    pub fn next(self, start: i64) -> i64 {
        if let Some(n) = self.months() {
            let (y, m, _) = civil_from_days(start.div_euclid(DAY));
            return month_start(y * 12 + i64::from(m) - 1 + n);
        }
        start + self.secs().unwrap_or(60)
    }
}

/// UNIX seconds of the first day of month `index` (= year × 12 + month − 1).
fn month_start(index: i64) -> i64 {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let month = index.rem_euclid(12) as u32 + 1;
    days_from_civil(index.div_euclid(12), month, 1) * DAY
}

/// Aggregate of the source bars in `[bucket start, boundary)` from the database.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Seed {
    pub start: i64,
    /// Source bars before this time are already included; later updates add to it.
    pub boundary: i64,
    /// None when no source bar exists yet in the bucket.
    pub agg: Option<Bar>,
}

/// A derived bar = the aggregate of its completed source bars (`done`) combined with the
/// latest snapshot of the source bar in progress (`cur`). The snapshot is *replaced* on
/// every update, never folded in: a kline's open/high/low can change after its first
/// message (a no-trade placeholder is replaced by the first trade), and the result must
/// equal the plain aggregate of the stored source bars.
#[derive(Debug, Clone, Copy)]
struct Bucket {
    start: i64,
    boundary: i64,
    done: Option<Bar>,
    cur: Option<Bar>,
    /// Its close was published.
    closed: bool,
}

fn combine(a: Option<Bar>, b: Bar) -> Bar {
    match a {
        None => b,
        Some(a) => Bar {
            time: a.time,
            open: a.open,
            high: a.high.max(b.high),
            low: a.low.min(b.low),
            close: b.close,
            volume: a.volume + b.volume,
        },
    }
}

impl Bucket {
    fn fresh(start: i64) -> Self {
        Self {
            start,
            boundary: start,
            done: None,
            cur: None,
            closed: false,
        }
    }

    fn from_seed(s: Seed) -> Self {
        Self {
            start: s.start,
            boundary: s.boundary,
            done: s.agg,
            cur: None,
            closed: false,
        }
    }

    /// The bar so far, if an update of it was seen.
    fn bar(&self) -> Option<Bar> {
        Some(Bar {
            time: self.start,
            ..combine(self.done, self.cur?)
        })
    }

    /// The last update of a bucket whose final source bar never came: a quiet market has none.
    fn close(&mut self, interval: Derived) -> Option<Update> {
        if self.closed {
            return None;
        }
        let bar = self.bar()?;
        self.closed = true;
        Some(Update {
            interval,
            bar,
            closed: true,
        })
    }
}

/// Live derived bars for every (symbol, interval).
#[derive(Default)]
pub struct Aggregator {
    buckets: HashMap<(i32, Derived), Bucket>,
    /// Keys that saw a mid-bucket update without a seed (seed them, then they publish).
    pending: HashSet<(i32, Derived)>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Update {
    pub interval: Derived,
    pub bar: Bar,
    pub closed: bool,
}

impl Aggregator {
    pub fn seed(&mut self, symbol: i32, interval: Derived, seed: Seed) {
        self.pending.remove(&(symbol, interval));
        self.buckets
            .insert((symbol, interval), Bucket::from_seed(seed));
    }

    /// Forget everything (e.g. after a backfill filled a gap): reseed before publishing.
    pub fn reset(&mut self) {
        self.pending.extend(self.buckets.keys().copied());
        self.buckets.clear();
    }

    /// Like [`Self::reset`], for what one symbol's minutes or days make.
    pub fn reset_source(&mut self, symbol: i32, minute: bool) {
        for (key, _) in self
            .buckets
            .extract_if(|(id, iv), _| *id == symbol && iv.from_minute() == minute)
        {
            self.pending.insert(key);
        }
    }

    /// Keys waiting for a seed whose source, (symbol, is it 1m), is ready to give one.
    pub fn take_pending(&mut self, ready: impl Fn((i32, bool)) -> bool) -> Vec<(i32, Derived)> {
        self.pending
            .extract_if(|(id, iv)| ready((*id, iv.from_minute())))
            .collect()
    }

    /// Closes the buckets that ended `grace` seconds ago, as far as their source knows.
    pub fn close_due(&mut self, now: i64, grace: i64) -> Vec<(i32, Update)> {
        self.buckets
            .iter_mut()
            .filter(|((_, iv), b)| {
                // Not just the bucket's end: LBank's days run past it.
                b.cur
                    .is_some_and(|c| iv.next(b.start).max(c.time + iv.source_step()) + grace <= now)
            })
            .filter_map(|(&(id, iv), b)| Some((id, b.close(iv)?)))
            .collect()
    }

    /// Feed one update of a source bar (1m for intraday, 1D for 1W/1M). `closed`: the
    /// source bar is final.
    pub fn on_source(
        &mut self,
        symbol: i32,
        source_minute: bool,
        src: Bar,
        closed: bool,
    ) -> Vec<Update> {
        let targets: &[Derived] = if source_minute {
            &FROM_MINUTE
        } else {
            &FROM_DAY
        };
        targets
            .iter()
            .flat_map(|&iv| self.apply(symbol, iv, src, closed))
            .flatten()
            .collect()
    }

    /// Up to two updates: the close of the bucket before, and the one `src` belongs to.
    fn apply(&mut self, symbol: i32, iv: Derived, src: Bar, closed: bool) -> [Option<Update>; 2] {
        let key = (symbol, iv);
        let start = iv.bucket(src.time);
        let ended = self
            .buckets
            .get_mut(&key)
            .filter(|b| b.start < start)
            .and_then(|b| b.close(iv));
        let b = match self.buckets.get_mut(&key) {
            Some(b) if start == b.start => b,
            Some(b) if start < b.start => return [None, None], // stale update of an older bucket
            _ => {
                if src.time != start {
                    // Mid-bucket without knowing its earlier source bars: wait for a seed.
                    self.buckets.remove(&key);
                    self.pending.insert(key);
                    return [ended, None];
                }
                self.buckets.insert(key, Bucket::fresh(start));
                self.buckets.get_mut(&key).expect("just inserted")
            }
        };
        if src.time < b.boundary {
            return [ended, None]; // already counted by the seed
        }
        match b.cur {
            Some(c) if src.time < c.time => return [ended, None],
            Some(c) if src.time > c.time => b.done = Some(combine(b.done, c)),
            _ => {}
        }
        b.cur = Some(src);
        let bar = Bar {
            time: b.start,
            ..combine(b.done, src)
        };
        // The last source bar of the bucket closes it. `<=`, not `==`: LBank's days start at
        // 16:00 UTC, so its last day of a week/month ends past the bucket boundary.
        // Closed once, it stays so: what comes later corrects it.
        b.closed |= closed && iv.next(b.start) <= src.time + iv.source_step();
        let update = Update {
            interval: iv,
            bar,
            closed: b.closed,
        };
        [ended, Some(update)]
    }
}

/// Days since 1970-01-01 → (year, month, day). Howard Hinnant's algorithm.
pub fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    (y, m as u32, d as u32)
}

pub fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let (m, d) = (i64::from(m), i64::from(d));
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_795_910_400; // 2026-11-29 00:00 UTC (a Sunday)

    #[allow(clippy::many_single_char_names)]
    fn bar(time: i64, o: f64, h: f64, l: f64, c: f64, v: f64) -> Bar {
        Bar {
            time,
            open: o,
            high: h,
            low: l,
            close: c,
            volume: v,
        }
    }

    #[test]
    fn new_intraday_buckets_align_to_the_day() {
        let at = |h: i64, m: i64| T0 + h * 3600 + m * 60;
        assert_eq!(Derived::M45.bucket(at(1, 50)), at(1, 30));
        assert_eq!(Derived::M10.bucket(at(0, 29)), at(0, 20));
        assert_eq!(Derived::M2.bucket(at(0, 3)), at(0, 2));
        assert_eq!(Derived::H3.bucket(at(8, 59)), at(6, 0));
        assert_eq!(Derived::H6.bucket(at(17, 0)), at(12, 0));
        assert_eq!(Derived::H8.bucket(at(23, 59)), at(16, 0));
        assert_eq!(Derived::H12.bucket(at(13, 0)), at(12, 0));
        assert_eq!(Derived::H8.next(at(8, 0)), at(16, 0));
        // 45 minutes divides a day (32 buckets), so buckets restart at every midnight.
        assert_eq!(Derived::M45.bucket(at(24, 10)), at(24, 0));
    }

    #[test]
    fn three_day_buckets_match_timescale_origin() {
        // time_bucket('3 days') uses origin 2000-01-03, a whole multiple of 3 days after
        // the epoch, so epoch-aligned buckets are the same buckets.
        let origin = days_from_civil(2000, 1, 3) * DAY;
        let start = Derived::D3.bucket(T0);
        assert_eq!((start - origin).rem_euclid(3 * DAY), 0);
        assert!(T0 - start < 3 * DAY);
        assert_eq!(Derived::D3.next(start), start + 3 * DAY);
        assert_eq!(Derived::D3.source_step(), DAY);
    }

    #[test]
    fn multi_month_buckets_align_to_january() {
        let at = |y: i64, m: u32, d: u32| days_from_civil(y, m, d) * DAY;
        // Quarters: Jan/Apr/Jul/Oct.
        assert_eq!(Derived::Mo3.bucket(T0), at(2026, 10, 1));
        assert_eq!(Derived::Mo3.bucket(at(2026, 9, 30)), at(2026, 7, 1));
        assert_eq!(Derived::Mo3.next(at(2026, 10, 1)), at(2027, 1, 1));
        // Half years: Jan/Jul.
        assert_eq!(Derived::Mo6.bucket(T0), at(2026, 7, 1));
        assert_eq!(Derived::Mo6.bucket(at(2027, 1, 1)), at(2027, 1, 1));
        assert_eq!(Derived::Mo6.next(at(2026, 7, 1)), at(2027, 1, 1));
        // Years.
        assert_eq!(Derived::Mo12.bucket(T0), at(2026, 1, 1));
        assert_eq!(Derived::Mo12.next(at(2026, 1, 1)), at(2027, 1, 1));
        // Before the epoch (negative month indices) still floors correctly.
        assert_eq!(Derived::Mo3.bucket(at(1969, 12, 31)), at(1969, 10, 1));
        assert_eq!(Derived::Mo12.bucket(at(1969, 6, 1)), at(1969, 1, 1));
    }

    #[test]
    fn quarter_closes_on_its_last_day_and_names_match_clients() {
        let mut a = Aggregator::default();
        let q4 = Derived::Mo3.bucket(T0);
        a.seed(
            1,
            Derived::Mo3,
            Seed {
                start: q4,
                boundary: days_from_civil(2026, 12, 30) * DAY,
                agg: Some(bar(q4, 1.0, 2.0, 0.5, 1.5, 10.0)),
            },
        );
        let dec30 = days_from_civil(2026, 12, 30) * DAY;
        let u = a.on_source(1, false, bar(dec30, 1.5, 1.6, 1.4, 1.5, 1.0), true);
        assert!(!u.iter().any(|u| u.interval == Derived::Mo3 && u.closed));
        let u = a.on_source(1, false, bar(dec30 + DAY, 1.5, 1.7, 1.4, 1.6, 1.0), true);
        assert!(u.iter().any(|u| u.interval == Derived::Mo3 && u.closed));
        let names: Vec<&str> = FROM_MINUTE
            .iter()
            .chain(FROM_DAY.iter())
            .map(|d| d.name())
            .collect();
        for n in [
            "2m", "10m", "45m", "3h", "6h", "8h", "12h", "3D", "3M", "6M", "12M",
        ] {
            assert!(names.contains(&n), "{n} missing");
        }
    }

    #[test]
    fn bucket_alignment() {
        assert_eq!(Derived::H4.bucket(T0 + 5 * 3600 + 59), T0 + 4 * 3600);
        assert_eq!(Derived::M15.bucket(T0 + 16 * 60), T0 + 15 * 60);
        // Weeks start Monday: 2026-11-29 is a Sunday → its week began 2026-11-23.
        assert_eq!(Derived::W1.bucket(T0), T0 - 6 * DAY);
        assert_eq!(
            civil_from_days(Derived::W1.bucket(T0) / DAY),
            (2026, 11, 23)
        );
        // Months: calendar; leap February.
        assert_eq!(
            civil_from_days(Derived::Mo1.bucket(T0) / DAY),
            (2026, 11, 1)
        );
        let feb28_2028 = days_from_civil(2028, 2, 28) * DAY;
        assert_eq!(
            Derived::Mo1.next(Derived::Mo1.bucket(feb28_2028)),
            days_from_civil(2028, 3, 1) * DAY
        );
        assert_eq!(
            Derived::Mo1.next(days_from_civil(2026, 12, 1) * DAY),
            days_from_civil(2027, 1, 1) * DAY
        );
        for d in [-1, 0, 59, 365, 10_957, 20_000, 30_000] {
            let (y, m, dd) = civil_from_days(d);
            assert_eq!(days_from_civil(y, m, dd), d);
        }
    }

    /// Streams cumulative updates of several minutes and checks the 5m bar equals the
    /// plain aggregate of the final minute bars.
    #[test]
    fn aggregates_cumulative_minute_updates_exactly() {
        let mut a = Aggregator::default();
        let finals = [
            bar(T0, 10.0, 12.0, 9.0, 11.0, 5.0),
            bar(T0 + 60, 11.0, 15.0, 10.0, 14.0, 3.0),
            bar(T0 + 120, 14.0, 14.5, 8.0, 9.0, 7.0),
        ];
        let mut last = None;
        for f in finals {
            // Each minute arrives as growing partial updates, then the final one.
            for part in [0.3, 0.7, 1.0] {
                let p = bar(
                    f.time,
                    f.open,
                    f.open.max(f.high * part),
                    f.low,
                    f.close,
                    f.volume * part,
                );
                last = a
                    .on_source(1, true, p, part >= 1.0)
                    .into_iter()
                    .find(|u| u.interval == Derived::M5);
            }
        }
        let u = last.unwrap();
        assert_eq!(u.bar, bar(T0, 10.0, 15.0, 8.0, 9.0, 15.0));
        assert!(!u.closed); // 3 of 5 minutes
    }

    /// Binance's first message of a minute can be a no-trade placeholder at the previous
    /// close; the first trade then rewrites the minute's open/high/low. The derived bar
    /// must follow the latest snapshot, not keep the placeholder's extremes.
    #[test]
    fn follows_revisions_of_the_current_source_bar() {
        let mut a = Aggregator::default();
        let m5 = |u: Vec<Update>| {
            u.into_iter()
                .find(|u| u.interval == Derived::M5)
                .unwrap()
                .bar
        };
        let placeholder = a.on_source(1, true, bar(T0, 20.0, 20.0, 20.0, 20.0, 0.0), false);
        assert_eq!(m5(placeholder).open, 20.0);
        let traded = a.on_source(1, true, bar(T0, 10.0, 12.0, 9.0, 11.0, 4.0), false);
        assert_eq!(m5(traded), bar(T0, 10.0, 12.0, 9.0, 11.0, 4.0));
        // Same for a later minute: the placeholder high must not stick.
        a.on_source(1, true, bar(T0 + 60, 11.0, 30.0, 11.0, 11.0, 0.0), false);
        let next = a.on_source(1, true, bar(T0 + 60, 11.5, 11.5, 10.5, 11.0, 2.0), false);
        assert_eq!(m5(next), bar(T0, 10.0, 12.0, 9.0, 11.0, 6.0));
    }

    #[test]
    fn closes_on_the_last_source_bar_and_rolls_over() {
        let mut a = Aggregator::default();
        for i in 0..3 {
            a.on_source(1, true, bar(T0 + i * 60, 1.0, 1.0, 1.0, 1.0, 1.0), true);
        }
        let u = a.on_source(1, true, bar(T0 + 120, 1.0, 1.0, 1.0, 1.0, 1.0), true);
        assert!(u.iter().any(|u| u.interval == Derived::M3 && u.closed));
        let next = a.on_source(1, true, bar(T0 + 180, 2.0, 2.0, 2.0, 2.0, 4.0), false);
        let m3 = next.iter().find(|u| u.interval == Derived::M3).unwrap();
        assert_eq!(m3.bar, bar(T0 + 180, 2.0, 2.0, 2.0, 2.0, 4.0));
    }

    #[test]
    fn weeks_close_on_the_last_day_even_when_days_start_at_16_utc() {
        // LBank: trading days start 16:00 UTC, so a week's last day bar is Sunday 16:00.
        let mut a = Aggregator::default();
        let week = Derived::W1.bucket(T0);
        let sat = T0 - 8 * 3600; // Saturday 16:00 UTC
        a.seed(
            1,
            Derived::W1,
            Seed {
                start: week,
                boundary: sat,
                agg: Some(bar(week, 1.0, 2.0, 0.5, 1.5, 10.0)),
            },
        );
        let u = a.on_source(1, false, bar(sat, 1.5, 1.6, 1.4, 1.5, 1.0), true);
        assert!(!u.iter().any(|u| u.interval == Derived::W1 && u.closed));
        let sun = T0 + 16 * 3600;
        let u = a.on_source(1, false, bar(sun, 1.5, 1.7, 1.4, 1.6, 1.0), true);
        assert!(u.iter().any(|u| u.interval == Derived::W1 && u.closed));
    }

    #[test]
    fn mid_bucket_waits_for_a_seed_then_continues_it() {
        let mut a = Aggregator::default();
        // First update we see is 10 minutes into the hour: nothing published for 1h.
        let u = a.on_source(7, true, bar(T0 + 600, 5.0, 6.0, 4.0, 5.5, 2.0), false);
        assert!(!u.iter().any(|u| u.interval == Derived::H1));
        assert!(a.take_pending(|_| true).contains(&(7, Derived::H1)));
        // Seed: the stored minutes 00..09 of the hour.
        a.seed(
            7,
            Derived::H1,
            Seed {
                start: T0,
                boundary: T0 + 600,
                agg: Some(bar(T0, 3.0, 9.0, 2.0, 5.0, 40.0)),
            },
        );
        let u = a.on_source(7, true, bar(T0 + 600, 5.0, 6.5, 4.0, 6.0, 3.0), false);
        let h1 = u.iter().find(|u| u.interval == Derived::H1).unwrap();
        assert_eq!(h1.bar, bar(T0, 3.0, 9.0, 2.0, 6.0, 43.0));
        // A late final update of a seeded minute is ignored (no double count).
        let u = a.on_source(7, true, bar(T0 + 540, 5.0, 5.0, 5.0, 5.0, 99.0), true);
        assert!(!u.iter().any(|u| u.interval == Derived::H1));
    }

    #[test]
    fn weekly_and_monthly_from_daily() {
        let mut a = Aggregator::default();
        let monday = Derived::W1.bucket(T0);
        a.seed(
            1,
            Derived::W1,
            Seed {
                start: monday,
                boundary: T0,
                agg: Some(bar(monday, 100.0, 120.0, 90.0, 110.0, 1000.0)),
            },
        );
        a.seed(
            1,
            Derived::Mo1,
            Seed {
                start: Derived::Mo1.bucket(T0),
                boundary: T0,
                agg: Some(bar(0, 80.0, 130.0, 70.0, 110.0, 5000.0)),
            },
        );
        let u = a.on_source(1, false, bar(T0, 110.0, 125.0, 105.0, 118.0, 50.0), false);
        let w = u.iter().find(|u| u.interval == Derived::W1).unwrap();
        assert_eq!(w.bar, bar(monday, 100.0, 125.0, 90.0, 118.0, 1050.0));
        let m = u.iter().find(|u| u.interval == Derived::Mo1).unwrap();
        assert_eq!(
            (m.bar.open, m.bar.high, m.bar.volume),
            (80.0, 130.0, 5050.0)
        );
    }

    #[test]
    fn reset_requires_reseeding() {
        let mut a = Aggregator::default();
        a.on_source(1, true, bar(T0, 1.0, 1.0, 1.0, 1.0, 1.0), false);
        a.reset();
        assert!(a.take_pending(|_| true).contains(&(1, Derived::H1)));
        let u = a.on_source(1, true, bar(T0 + 60, 1.0, 1.0, 1.0, 1.0, 1.0), false);
        assert_eq!(u, []);
    }

    #[test]
    fn a_bucket_without_its_last_minute_closes_once() {
        let m5 = |u: Vec<Update>| -> Vec<(i64, bool)> {
            u.iter()
                .filter(|u| u.interval == Derived::M5)
                .map(|u| (u.bar.time, u.closed))
                .collect()
        };
        let at = |min: i64| bar(T0 + min * 60, 1.0, 1.0, 1.0, 1.0, 1.0);
        // The next trade comes two buckets later: the close goes out before it.
        let mut a = Aggregator::default();
        assert_eq!(m5(a.on_source(1, true, at(0), true)), [(T0, false)]);
        assert_eq!(
            m5(a.on_source(1, true, at(10), false)),
            [(T0, true), (T0 + 600, false)]
        );
        // Mid-bucket, the new one waits for its seed, but the old one still closes.
        assert_eq!(m5(a.on_source(1, true, at(17), false)), [(T0 + 600, true)]);

        // No trade at all: the clock closes it, once.
        let mut a = Aggregator::default();
        a.on_source(1, true, at(0), true);
        let due = |a: &mut Aggregator, now| {
            m5(a.close_due(now, 15).into_iter().map(|(_, u)| u).collect())
        };
        assert_eq!(due(&mut a, T0 + 314), []);
        assert_eq!(due(&mut a, T0 + 315), [(T0, true)]);
        assert_eq!(due(&mut a, T0 + 999), []);
        // A late minute corrects the closed bar; it doesn't open again.
        assert_eq!(m5(a.on_source(1, true, at(4), false)), [(T0, true)]);
        assert_eq!(m5(a.on_source(1, true, at(5), false)), [(T0 + 300, false)]);
    }

    #[test]
    fn symbols_become_ready_one_by_one() {
        let mut a = Aggregator::default();
        for id in [1, 2] {
            a.on_source(id, true, bar(T0 + 60, 1.0, 1.0, 1.0, 1.0, 1.0), false);
        }
        let first = a.take_pending(|(id, minute)| id == 1 && minute);
        assert!(!first.is_empty() && first.iter().all(|(id, _)| *id == 1));
        assert!(a.take_pending(|_| true).iter().all(|(id, _)| *id == 2));
        // Starting one symbol over leaves the other's bars alone.
        a.on_source(1, true, bar(T0 + DAY, 1.0, 1.0, 1.0, 1.0, 1.0), false);
        a.on_source(2, true, bar(T0 + DAY, 1.0, 1.0, 1.0, 1.0, 1.0), false);
        a.reset_source(1, true);
        assert!(a.take_pending(|_| true).iter().all(|(id, _)| *id == 1));
    }
}
