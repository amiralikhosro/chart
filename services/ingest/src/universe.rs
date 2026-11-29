//! The tracked universe: every actively traded Binance spot pair quoted in USDT, minus
//! stablecoin and leveraged-token bases, ranked by 24h quote volume and split into tiers.

use serde::Deserialize;

use crate::binance::{SymbolMeta, precision_from_tick};

pub const QUOTE: &str = "USDT";

/// Bases that are themselves USD (or EUR) pegs: their USDT pair is a flat line.
const STABLE_BASES: &[&str] = &[
    "USDC", "FDUSD", "TUSD", "DAI", "USDP", "BUSD", "EUR", "EURI", "USDE", "PYUSD", "AEUR", "XUSD",
    "BFUSD", "RLUSD", "USD1", "USDS", "GBP", "U", "RWUSD", "USDF", "FRAX", "USDD", "TRY", "BRL",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tier {
    /// Most liquid: deeper 1m history.
    Top,
    Standard,
}

impl Tier {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Top => "top",
            Self::Standard => "standard",
        }
    }
}

/// 24h rolling statistics (REST `/ticker/24hr` or the `!miniTicker@arr` stream).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Stats {
    pub price: f64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub volume: f64,
    pub quote_volume: f64,
}

impl Stats {
    pub fn change_pct(&self) -> f64 {
        if self.open > 0.0 {
            (self.price - self.open) / self.open * 100.0
        } else {
            0.0
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InfoSym {
    symbol: String,
    status: String,
    base_asset: String,
    quote_asset: String,
    is_spot_trading_allowed: Option<bool>,
    filters: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
struct Info {
    symbols: Vec<InfoSym>,
}

/// A base worth charting against USDT: not a USD/EUR peg, not a leveraged token.
pub fn eligible_base(base: &str) -> bool {
    !STABLE_BASES.contains(&base)
        && !["UP", "DOWN", "BULL", "BEAR", "3L", "3S", "5L", "5S"]
            .iter()
            .any(|suffix| base.len() > suffix.len() && base.ends_with(suffix))
}

fn eligible(s: &InfoSym) -> bool {
    s.status == "TRADING"
        && s.is_spot_trading_allowed.unwrap_or(true)
        && s.quote_asset == QUOTE
        && eligible_base(&s.base_asset)
}

/// Eligible symbols from an `exchangeInfo` body.
pub fn parse_exchange_info(body: &str) -> anyhow::Result<Vec<SymbolMeta>> {
    let info: Info = serde_json::from_str(body)?;
    Ok(info
        .symbols
        .into_iter()
        .filter(eligible)
        .map(|s| {
            let tick = s
                .filters
                .iter()
                .find(|f| f["filterType"] == "PRICE_FILTER")
                .and_then(|f| f["tickSize"].as_str())
                .unwrap_or("0.01");
            SymbolMeta {
                precision: precision_from_tick(tick),
                native: s.symbol.clone(),
                symbol: s.symbol,
                base: s.base_asset,
                quote: s.quote_asset,
            }
        })
        .collect())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestTicker {
    symbol: String,
    last_price: String,
    open_price: String,
    high_price: String,
    low_price: String,
    volume: String,
    quote_volume: String,
}

/// `GET /api/v3/ticker/24hr` (all symbols).
pub fn parse_tickers(body: &str) -> anyhow::Result<Vec<(String, Stats)>> {
    let rows: Vec<RestTicker> = serde_json::from_str(body)?;
    Ok(rows
        .into_iter()
        .filter_map(|t| {
            let n = |s: &str| s.parse::<f64>().ok();
            Some((
                t.symbol,
                Stats {
                    price: n(&t.last_price)?,
                    open: n(&t.open_price)?,
                    high: n(&t.high_price)?,
                    low: n(&t.low_price)?,
                    volume: n(&t.volume)?,
                    quote_volume: n(&t.quote_volume)?,
                },
            ))
        })
        .collect())
}

#[derive(Deserialize)]
struct MiniTicker {
    s: String,
    c: String,
    o: String,
    h: String,
    l: String,
    v: String,
    q: String,
}

/// One `!miniTicker@arr` frame (raw or combined-stream wrapped): only symbols that changed.
pub fn parse_mini_tickers(text: &str) -> anyhow::Result<Vec<(String, Stats)>> {
    let v: serde_json::Value = serde_json::from_str(text)?;
    let arr = v.get("data").cloned().unwrap_or(v);
    let rows: Vec<MiniTicker> = serde_json::from_value(arr)?;
    Ok(rows
        .into_iter()
        .filter_map(|t| {
            let n = |s: &str| s.parse::<f64>().ok();
            Some((
                t.s,
                Stats {
                    price: n(&t.c)?,
                    open: n(&t.o)?,
                    high: n(&t.h)?,
                    low: n(&t.l)?,
                    volume: n(&t.v)?,
                    quote_volume: n(&t.q)?,
                },
            ))
        })
        .collect())
}

/// The `max` most traded eligible symbols, most traded first; the first `top` are
/// [`Tier::Top`]. Symbols without a ticker (just listed) rank last.
pub fn select(
    metas: Vec<SymbolMeta>,
    tickers: &[(String, Stats)],
    max: usize,
    top: usize,
) -> Vec<(SymbolMeta, Tier)> {
    let volume = |sym: &str| {
        tickers
            .iter()
            .find(|(s, _)| s == sym)
            .map_or(0.0, |(_, t)| t.quote_volume)
    };
    let mut ranked: Vec<(f64, SymbolMeta)> =
        metas.into_iter().map(|m| (volume(&m.symbol), m)).collect();
    ranked.sort_by(|a, b| {
        b.0.total_cmp(&a.0)
            .then_with(|| a.1.symbol.cmp(&b.1.symbol))
    });
    ranked
        .into_iter()
        .take(max)
        .enumerate()
        .map(|(i, (_, m))| (m, if i < top { Tier::Top } else { Tier::Standard }))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sym(symbol: &str, base: &str, quote: &str, status: &str) -> String {
        format!(
            r#"{{"symbol":"{symbol}","status":"{status}","baseAsset":"{base}","quoteAsset":"{quote}","isSpotTradingAllowed":true,
               "filters":[{{"filterType":"PRICE_FILTER","tickSize":"0.00010000"}}]}}"#
        )
    }

    #[test]
    fn filters_the_exchange_info() {
        let body = format!(
            r#"{{"symbols":[{},{},{},{},{},{}]}}"#,
            sym("BTCUSDT", "BTC", "USDT", "TRADING"),
            sym("ETHBTC", "ETH", "BTC", "TRADING"),
            sym("USDCUSDT", "USDC", "USDT", "TRADING"),
            sym("OLDUSDT", "OLD", "USDT", "BREAK"),
            sym("BTCUPUSDT", "BTCUP", "USDT", "TRADING"),
            sym("UPUSDT", "UP", "USDT", "TRADING"), // a coin literally named UP stays
        );
        let got: Vec<_> = parse_exchange_info(&body)
            .unwrap()
            .into_iter()
            .map(|m| (m.symbol, m.precision))
            .collect();
        assert_eq!(got, vec![("BTCUSDT".into(), 4), ("UPUSDT".into(), 4)]);
    }

    #[test]
    fn ranks_by_quote_volume_and_tiers() {
        let meta = |s: &str| SymbolMeta {
            symbol: s.into(),
            native: s.into(),
            base: s.into(),
            quote: QUOTE.into(),
            precision: 2,
        };
        let stats = |q: f64| Stats {
            price: 1.0,
            open: 1.0,
            high: 1.0,
            low: 1.0,
            volume: 1.0,
            quote_volume: q,
        };
        let tickers = vec![
            ("A".to_owned(), stats(5.0)),
            ("B".to_owned(), stats(50.0)),
            ("C".to_owned(), stats(10.0)),
        ];
        let got: Vec<_> = select(
            vec![meta("A"), meta("B"), meta("C"), meta("NEW")],
            &tickers,
            3,
            1,
        )
        .into_iter()
        .map(|(m, t)| (m.symbol, t))
        .collect();
        assert_eq!(
            got,
            vec![
                ("B".into(), Tier::Top),
                ("C".into(), Tier::Standard),
                ("A".into(), Tier::Standard)
            ]
        );
    }

    #[test]
    fn parses_mini_tickers_raw_and_combined() {
        let raw = r#"[{"e":"24hrMiniTicker","E":1,"s":"BTCUSDT","c":"110","o":"100","h":"120","l":"90","v":"5","q":"550"}]"#;
        let combined = format!(r#"{{"stream":"!miniTicker@arr","data":{raw}}}"#);
        for text in [raw.to_owned(), combined] {
            let rows = parse_mini_tickers(&text).unwrap();
            assert_eq!(rows[0].0, "BTCUSDT");
            assert!((rows[0].1.change_pct() - 10.0).abs() < 1e-12);
        }
    }
}
