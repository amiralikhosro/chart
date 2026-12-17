//! Exchanges ingest can track. Each venue maps the same four needs onto its public API:
//! the tradable USDT universe, 24h statistics, kline history (paged forward from a start
//! time) and live 1m + 1D klines over a WebSocket.
//!
//! Perpetual swaps (USDT-margined) are venues of their own on the same exchange: tickers get
//! a `.P` suffix (`BINANCE:BTCUSDT.P`), symbols are stored with `asset_class = 'futures'`,
//! and funding rates are polled alongside the 24h stats.
//!
//! Venue quirks worth knowing:
//! - `LBank`'s daily bars and stream timestamps are in UTC+8 (its trading day); its stream
//!   has no "closed" flag, so closes are inferred when the next bar starts (see live.rs).
//! - `LBank` perpetuals use `LBank`'s V3 API (`openapi.lbank.com`): market data is `POST` with an
//!   `ex-timestamp` header, klines page *backwards* from `startTime`, and the stream replays
//!   recent closed bars on subscribe (dropped here; backfill covers them). Daily bars are UTC.
//! - Bybit and OKX page klines newest-first inside a window; history is walked window by
//!   window so gaps in illiquid markets never end a backfill early.

use anyhow::{Context, Result, bail};
use serde_json::Value;

use crate::aggregate::days_from_civil;
use crate::binance::{self, Bar, Rest, SymbolMeta, precision_from_tick};
use crate::providers;
use crate::store::Table;
use crate::universe::{self, QUOTE, Stats};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Venue {
    Binance,
    Lbank,
    Bybit,
    Okx,
    /// Binance USDⓈ-M perpetuals.
    BinancePerp,
    /// Bybit linear (USDT) perpetuals.
    BybitPerp,
    /// OKX USDT-margined swaps.
    OkxPerp,
    /// `LBank` USDT perpetuals (crypto, gold, silver, stocks), via its V3 API.
    LbankPerp,
    /// Coinbase Exchange spot, USD quotes (`COINBASE:BTCUSD`). Live bars are polled:
    /// the public feed has trades, not klines.
    Coinbase,
    /// Kraken spot, USD quotes (`KRAKEN:BTCUSD`). OHLC history is the latest ~720 bars.
    Kraken,
    /// Listed stocks, ETFs, forex, indices and commodity futures. Each symbol keeps
    /// its own exchange (`NASDAQ:AAPL`, `FOREX:EURUSD`, `COMEX:XAUUSD`, `NYMEX:OIL`).
    Yahoo,
    /// Dukascopy spot bid candles (`DUKASCOPY:XAUUSD`). Public `.bi5` files, no API key.
    /// Live bars are polled: the archive publishes ticks, not a kline socket.
    Dukascopy,
}

/// A parsed stream message.
#[derive(Debug, PartialEq)]
pub enum WsMsg {
    Kline {
        native: String,
        /// `1m` or `1D`.
        interval: &'static str,
        bar: Bar,
        /// The venue says the bar is final (venues without the flag never set it).
        closed: bool,
    },
    /// Trades of one symbol, oldest first (trade streams of the most liquid symbols).
    Trades {
        native: String,
        trades: Vec<Trade>,
    },
    /// Send this text back (protocol ping).
    Reply(String),
    Other,
}

/// One trade from a venue's trade stream.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Trade {
    pub price: f64,
    pub qty: f64,
    pub time_ms: i64,
}

pub const ALL: [Venue; 12] = [
    Venue::Binance,
    Venue::Lbank,
    Venue::Bybit,
    Venue::Okx,
    Venue::BinancePerp,
    Venue::BybitPerp,
    Venue::OkxPerp,
    Venue::LbankPerp,
    Venue::Coinbase,
    Venue::Kraken,
    Venue::Yahoo,
    Venue::Dukascopy,
];

/// One perpetual's funding: rate per interval (0.0001 = 0.01%) and the next funding time.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Funding {
    pub rate: f64,
    pub next_ms: Option<i64>,
}

pub(crate) fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.parse().ok(),
        _ => None,
    }
}

pub(crate) fn int(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n.as_i64(),
        Value::String(s) => s.parse().ok(),
        _ => None,
    }
}

/// `2026-11-29T21:26:00.000` in UTC+8 → UNIX seconds.
fn utc8(s: &str) -> Option<i64> {
    Some(utc8_ms(s)?.div_euclid(1000))
}

/// `2026-11-29T21:26:00.123` in UTC+8 → UNIX milliseconds.
pub(crate) fn utc8_ms(s: &str) -> Option<i64> {
    Some(utc_ms(s)? - 8 * 3_600_000)
}

/// `2026-11-29T21:26:00.123456Z` (UTC, any number of decimals) → UNIX milliseconds.
#[allow(clippy::many_single_char_names)]
pub(crate) fn utc_ms(s: &str) -> Option<i64> {
    let s = s.trim_end_matches('Z');
    let (date, time) = s.split_once('T')?;
    let mut d = date.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, day) = (d.next()??, d.next()??, d.next()??);
    let mut t = time.split(':');
    let (hh, mm) = (
        t.next()?.parse::<i64>().ok()?,
        t.next()?.parse::<i64>().ok()?,
    );
    let (ss, frac) = t
        .next()
        .map_or(("0", ""), |x| x.split_once('.').unwrap_or((x, "")));
    let ss = ss.parse::<i64>().ok()?;
    let ms = format!("{frac:0<3}").get(..3)?.parse::<i64>().ok()?;
    let days = days_from_civil(y, u32::try_from(m).ok()?, u32::try_from(day).ok()?);
    Some((days * 86_400 + hh * 3600 + mm * 60 + ss) * 1000 + ms)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

fn meta(base: &str, native: String, precision: u8, suffix: &str) -> SymbolMeta {
    let base = base.to_uppercase();
    SymbolMeta::crypto(
        format!("{base}{QUOTE}{suffix}"),
        native,
        base,
        QUOTE.into(),
        precision,
    )
}

impl Venue {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s.trim().to_ascii_lowercase().as_str() {
            "binance" => Self::Binance,
            "lbank" => Self::Lbank,
            "bybit" => Self::Bybit,
            "okx" => Self::Okx,
            "binance-perp" | "binance_perp" => Self::BinancePerp,
            "bybit-perp" | "bybit_perp" => Self::BybitPerp,
            "okx-perp" | "okx_perp" => Self::OkxPerp,
            "lbank-perp" | "lbank_perp" => Self::LbankPerp,
            "coinbase" => Self::Coinbase,
            "kraken" => Self::Kraken,
            "yahoo" | "listed" => Self::Yahoo,
            "dukascopy" => Self::Dukascopy,
            _ => return None,
        })
    }

    /// Venue spelling of a stored symbol, used when REST is down and streams restart
    /// from `market.symbols` (which keeps our ticker, not the venue's native id).
    #[must_use]
    pub fn stream_native(self, symbol: &str, base: &str, quote: &str) -> String {
        let stripped = symbol.strip_suffix(self.suffix()).unwrap_or(symbol);
        match self {
            Self::Lbank => format!(
                "{}_{}",
                base.to_ascii_lowercase(),
                quote.to_ascii_lowercase()
            ),
            Self::Okx | Self::Coinbase => format!("{base}-{quote}"),
            // Its REST names pairs by its own codes for two coins.
            Self::Kraken => {
                let base = match base {
                    "BTC" => "XBT",
                    "DOGE" => "XDG",
                    other => other,
                };
                format!("{base}{quote}")
            }
            Self::OkxPerp => format!("{base}-{quote}-SWAP"),
            // Their own spelling (`^GSPC`, `EURUSD=X`, `LIGHTCMDUSD`), only in the catalogs.
            Self::Yahoo => providers::LISTED
                .iter()
                .find(|l| l.symbol == symbol)
                .map_or(symbol, |l| l.native)
                .to_owned(),
            Self::Dukascopy => crate::dukascopy::SPOTS
                .iter()
                .find(|s| s.symbol == symbol)
                .map_or(symbol, |s| s.native)
                .to_owned(),
            Self::Binance | Self::BinancePerp | Self::Bybit | Self::BybitPerp | Self::LbankPerp => {
                stripped.to_owned()
            }
        }
    }

    /// Exchange prefix of tickers (`LBANK:BTCUSDT`); perps share their exchange's.
    pub fn exchange(self) -> &'static str {
        match self {
            Self::Binance | Self::BinancePerp => "BINANCE",
            Self::Lbank | Self::LbankPerp => "LBANK",
            Self::Bybit | Self::BybitPerp => "BYBIT",
            Self::Okx | Self::OkxPerp => "OKX",
            Self::Coinbase => "COINBASE",
            Self::Kraken => "KRAKEN",
            Self::Yahoo => "YAHOO",
            Self::Dukascopy => "DUKASCOPY",
        }
    }

    /// Settings/log key: `BINANCE`, `BINANCE_PERP` (env `INGEST_MAX_SYMBOLS_BINANCE_PERP`).
    pub fn key(self) -> &'static str {
        match self {
            Self::BinancePerp => "BINANCE_PERP",
            Self::BybitPerp => "BYBIT_PERP",
            Self::OkxPerp => "OKX_PERP",
            Self::LbankPerp => "LBANK_PERP",
            other => other.exchange(),
        }
    }

    pub fn is_perp(self) -> bool {
        matches!(
            self,
            Self::BinancePerp | Self::BybitPerp | Self::OkxPerp | Self::LbankPerp
        )
    }

    /// The spot venue on the same exchange (itself for spot venues). `LBank` perps speak a
    /// different API from `LBank` spot, so they stay themselves.
    fn spot(self) -> Self {
        match self {
            Self::BinancePerp => Self::Binance,
            Self::BybitPerp => Self::Bybit,
            Self::OkxPerp => Self::Okx,
            other => other,
        }
    }

    /// Our symbol suffix: perps are `BTCUSDT.P`.
    pub fn suffix(self) -> &'static str {
        if self.is_perp() { ".P" } else { "" }
    }

    /// `market.symbols.asset_class` of the venue's symbols.
    pub fn asset_class(self) -> &'static str {
        if self.is_perp() {
            "futures"
        } else if self == Self::Yahoo {
            // Per-symbol class is on `SymbolMeta`; this is only the venue fallback.
            "stock"
        } else if self == Self::Dukascopy {
            "commodity"
        } else {
            "crypto"
        }
    }

    /// Live 1m/1D bars come from REST polls, not a kline WebSocket.
    pub fn polls_rest(self) -> bool {
        matches!(
            self,
            Self::Coinbase | Self::Kraken | Self::Yahoo | Self::Dukascopy
        )
    }

    /// Seconds after a bar's end until the venue's REST version of it is final.
    pub fn settles_after(self) -> i64 {
        match self {
            // Some exchanges report up to 20 minutes late.
            Self::Yahoo => 25 * 60,
            _ => 10,
        }
    }

    /// How often a REST-polled venue refreshes live bars.
    pub fn poll_every(self) -> std::time::Duration {
        std::time::Duration::from_secs(2)
    }

    /// Bybit's `category` parameter.
    fn bybit_category(self) -> &'static str {
        if self.is_perp() { "linear" } else { "spot" }
    }

    /// Session timezone: where the venue's daily bars start.
    pub fn timezone(self) -> &'static str {
        if self == Self::Lbank {
            "Asia/Shanghai"
        } else {
            "UTC"
        }
    }

    pub fn rest_base(self) -> String {
        let env = |k: &str, d: &str| std::env::var(k).unwrap_or_else(|_| d.to_owned());
        match self {
            Self::Binance => env("BINANCE_REST_URL", "https://data-api.binance.vision"),
            Self::BinancePerp => env("BINANCE_FUTURES_REST_URL", "https://fapi.binance.com"),
            Self::Lbank => env("LBANK_REST_URL", "https://api.lbkex.com"),
            Self::LbankPerp => env("LBANK_V3_REST_URL", "https://openapi.lbank.com"),
            Self::Bybit | Self::BybitPerp => env("BYBIT_REST_URL", "https://api.bybit.com"),
            Self::Okx | Self::OkxPerp => env("OKX_REST_URL", "https://www.okx.com"),
            Self::Coinbase => env("COINBASE_REST_URL", "https://api.exchange.coinbase.com"),
            Self::Kraken => env("KRAKEN_REST_URL", "https://api.kraken.com"),
            Self::Yahoo => env("YAHOO_REST_URL", "https://query1.finance.yahoo.com"),
            // The public datafeed answers over HTTP. HTTPS to this host times out on
            // some networks, including the one this stack runs on.
            Self::Dukascopy => env(
                "DUKASCOPY_REST_URL",
                "http://datafeed.dukascopy.com/datafeed",
            ),
        }
    }

    pub(crate) fn ws_base(self) -> String {
        let env = |k: &str, d: &str| std::env::var(k).unwrap_or_else(|_| d.to_owned());
        match self {
            Self::Binance => env("BINANCE_WS_URL", "wss://data-stream.binance.vision"),
            // Futures market streams live under `/market` (the bare host accepts the
            // connection but sends nothing).
            Self::BinancePerp => env("BINANCE_FUTURES_WS_URL", "wss://fstream.binance.com/market"),
            Self::Lbank => env("LBANK_WS_URL", "wss://www.lbkex.net/ws/V2/"),
            Self::LbankPerp => env(
                "LBANK_V3_WS_URL",
                "wss://openapi.lbank.com/wss/openapi/public",
            ),
            Self::Bybit => env("BYBIT_WS_URL", "wss://stream.bybit.com/v5/public/spot"),
            Self::BybitPerp => env(
                "BYBIT_LINEAR_WS_URL",
                "wss://stream.bybit.com/v5/public/linear",
            ),
            Self::Okx | Self::OkxPerp => env("OKX_WS_URL", "wss://ws.okx.com/ws/v5/business"),
            // Polled over REST; `run` never opens these.
            Self::Coinbase | Self::Kraken | Self::Yahoo | Self::Dukascopy => String::new(),
        }
    }

    /// Request spacing that keeps backfill inside the venue's public rate limits
    /// (Binance is paced by its request-weight header instead).
    pub fn pace(self) -> std::time::Duration {
        std::time::Duration::from_millis(match self.spot() {
            Self::Lbank => 80,      // 200 requests / 10 s
            Self::LbankPerp => 120, // V3: 10 requests / s per IP
            Self::Bybit => 60,      // 600 requests / 5 s per IP, kept well below
            // History candles: 20 requests / 2 s per IP, shared by OKX spot and swaps.
            Self::Okx | Self::Yahoo => 250,
            Self::Dukascopy => 800,
            Self::Coinbase => 150,
            Self::Kraken => 400,
            _ => 0, // Binance: paced by its request-weight header
        })
    }

    /// Default universe size and top-tier size (deeper 1m history). `LBank` tracks every
    /// eligible pair (its long tail, gold and stock perps are why it is here).
    pub fn default_sizes(self) -> (usize, usize) {
        match self {
            Self::Binance => (300, 50),
            Self::Lbank | Self::LbankPerp | Self::Yahoo | Self::Dukascopy => (usize::MAX, 20),
            Self::Coinbase | Self::Kraken => (150, 30),
            _ => (100, 20),
        }
    }

    /// Symbols per WebSocket connection.
    pub fn group_size(self) -> usize {
        match self.spot() {
            Self::Lbank | Self::Bybit | Self::LbankPerp => 50,
            Self::Coinbase | Self::Kraken | Self::Dukascopy => 20,
            // One quote connection serves them all (`listed.rs`).
            Self::Yahoo => usize::MAX,
            _ => 100,
        }
    }

    // ------------------------------------------------------------------ REST

    pub async fn universe(self, rest: &Rest) -> Result<Vec<SymbolMeta>> {
        let sfx = self.suffix();
        Ok(match self {
            Self::Binance => rest.universe().await?,
            Self::BinancePerp => binance_perps(&serde_json::from_str(
                &rest.get("/fapi/v1/exchangeInfo").await?,
            )?)?,
            Self::Lbank => {
                let v: Value = serde_json::from_str(&rest.get("/v2/accuracy.do").await?)?;
                v["data"]
                    .as_array()
                    .context("lbank accuracy")?
                    .iter()
                    .filter_map(|p| {
                        let native = p["symbol"].as_str()?;
                        let base = native.strip_suffix("_usdt")?;
                        let prec = int(&p["priceAccuracy"]).and_then(|x| u8::try_from(x).ok())?;
                        Some(meta(base, native.to_owned(), prec, sfx))
                    })
                    .filter(|m| universe::eligible_base(&m.base))
                    .collect()
            }
            Self::Bybit | Self::BybitPerp => {
                let v: Value = serde_json::from_str(
                    &rest
                        .get(&format!(
                            "/v5/market/instruments-info?category={}&limit=1000",
                            self.bybit_category()
                        ))
                        .await?,
                )?;
                v["result"]["list"]
                    .as_array()
                    .context("bybit instruments")?
                    .iter()
                    .filter(|i| i["status"] == "Trading" && i["quoteCoin"] == QUOTE)
                    .filter(|i| !self.is_perp() || i["contractType"] == "LinearPerpetual")
                    .filter_map(|i| {
                        let tick = i["priceFilter"]["tickSize"].as_str().unwrap_or("0.01");
                        Some(meta(
                            i["baseCoin"].as_str()?,
                            i["symbol"].as_str()?.to_owned(),
                            precision_from_tick(tick),
                            sfx,
                        ))
                    })
                    .filter(|m| universe::eligible_base(&m.base))
                    .collect()
            }
            Self::Okx => {
                let v: Value = serde_json::from_str(
                    &rest.get("/api/v5/public/instruments?instType=SPOT").await?,
                )?;
                v["data"]
                    .as_array()
                    .context("okx instruments")?
                    .iter()
                    .filter(|i| i["state"] == "live" && i["quoteCcy"] == QUOTE)
                    .filter_map(|i| {
                        let tick = i["tickSz"].as_str().unwrap_or("0.01");
                        Some(meta(
                            i["baseCcy"].as_str()?,
                            i["instId"].as_str()?.to_owned(),
                            precision_from_tick(tick),
                            sfx,
                        ))
                    })
                    .filter(|m| universe::eligible_base(&m.base))
                    .collect()
            }
            Self::OkxPerp => okx_swaps(&serde_json::from_str(
                &rest.get("/api/v5/public/instruments?instType=SWAP").await?,
            )?)?,
            // V3 has no public instruments list yet; the contract API's has the tick sizes.
            Self::LbankPerp => lbank_perps(&serde_json::from_str(
                &rest
                    .get(&format!(
                        "{}/cfd/openApi/v1/pub/instrument?productGroup=SwapU",
                        std::env::var("LBANK_PERP_REST_URL")
                            .unwrap_or_else(|_| "https://lbkperp.lbank.com".into())
                    ))
                    .await?,
            )?)?,
            Self::Coinbase => providers::coinbase_universe(&rest.get("/products").await?)?,
            Self::Kraken => providers::kraken_universe(&rest.get("/0/public/AssetPairs").await?)?,
            Self::Yahoo => providers::listed_universe(),
            Self::Dukascopy => crate::dukascopy::universe(),
        })
    }

    /// 24h statistics keyed by our symbol (`BTCUSDT`).
    pub async fn tickers(self, rest: &Rest) -> Result<Vec<(String, Stats)>> {
        match self {
            Self::Binance => return rest.tickers_24h().await,
            Self::BinancePerp => {
                // Same row shape as spot's /api/v3/ticker/24hr.
                let rows = universe::parse_tickers(&rest.get("/fapi/v1/ticker/24hr").await?)?;
                return Ok(rows.into_iter().map(|(s, st)| (s + ".P", st)).collect());
            }
            Self::LbankPerp => {
                let rows = lbank_v3_list(&rest.post_json(LBANK_TICKERS, LBANK_LINEAR).await?)?;
                return Ok(rows.iter().filter_map(|r| self.ticker_row(r)).collect());
            }
            Self::Coinbase => {
                return providers::coinbase_stats(&rest.get("/products/stats").await?);
            }
            Self::Kraken => {
                let pairs = rest.get("/0/public/AssetPairs").await?;
                let tickers = rest.get("/0/public/Ticker").await?;
                return providers::kraken_tickers(&pairs, &tickers);
            }
            Self::Yahoo => return yahoo_tickers(rest).await,
            // Stats come from stored bars (`stats.rs`).
            Self::Dukascopy => return Ok(Vec::new()),
            _ => {}
        }
        let (path, list) = match self {
            Self::Lbank => ("/v2/ticker/24hr.do?symbol=all", "/data"),
            Self::Bybit => ("/v5/market/tickers?category=spot", "/result/list"),
            Self::BybitPerp => ("/v5/market/tickers?category=linear", "/result/list"),
            Self::OkxPerp => ("/api/v5/market/tickers?instType=SWAP", "/data"),
            _ => ("/api/v5/market/tickers?instType=SPOT", "/data"),
        };
        let v: Value = serde_json::from_str(&rest.get(path).await?)?;
        let rows = v
            .pointer(list)
            .and_then(Value::as_array)
            .context("tickers")?;
        Ok(rows.iter().filter_map(|r| self.ticker_row(r)).collect())
    }

    pub(crate) fn ticker_row(self, r: &Value) -> Option<(String, Stats)> {
        match self {
            Self::Lbank => {
                let base = r["symbol"].as_str()?.strip_suffix("_usdt")?.to_uppercase();
                let t = &r["ticker"];
                let price = num(&t["latest"])?;
                let change = num(&t["change"]).unwrap_or(0.0);
                Some((
                    format!("{base}{QUOTE}"),
                    Stats {
                        price,
                        open: price / (1.0 + change / 100.0),
                        high: num(&t["high"])?,
                        low: num(&t["low"])?,
                        volume: num(&t["vol"])?,
                        quote_volume: num(&t["turnover"])?,
                    },
                ))
            }
            Self::Bybit | Self::BybitPerp => Some((
                format!("{}{}", r["symbol"].as_str()?, self.suffix()),
                Stats {
                    price: num(&r["lastPrice"])?,
                    open: num(&r["prevPrice24h"])?,
                    high: num(&r["highPrice24h"])?,
                    low: num(&r["lowPrice24h"])?,
                    volume: num(&r["volume24h"])?,
                    quote_volume: num(&r["turnover24h"])?,
                },
            )),
            Self::Okx => Some((
                r["instId"].as_str()?.replace('-', ""),
                Stats {
                    price: num(&r["last"])?,
                    open: num(&r["open24h"])?,
                    high: num(&r["high24h"])?,
                    low: num(&r["low24h"])?,
                    volume: num(&r["vol24h"])?,
                    quote_volume: num(&r["volCcy24h"])?,
                },
            )),
            Self::OkxPerp => {
                // Swaps: vol24h is in contracts and volCcy24h in the base coin.
                let inst = r["instId"].as_str()?.strip_suffix("-SWAP")?;
                let price = num(&r["last"])?;
                let base_vol = num(&r["volCcy24h"])?;
                Some((
                    format!("{}.P", inst.replace('-', "")),
                    Stats {
                        price,
                        open: num(&r["open24h"])?,
                        high: num(&r["high24h"])?,
                        low: num(&r["low24h"])?,
                        volume: base_vol,
                        quote_volume: base_vol * price,
                    },
                ))
            }
            Self::LbankPerp => Some((
                format!("{}.P", r["s"].as_str()?),
                Stats {
                    price: num(&r["c"])?,
                    open: num(&r["o"])?,
                    high: num(&r["h"])?,
                    low: num(&r["l"])?,
                    volume: num(&r["v"])?,
                    quote_volume: num(&r["u"])?,
                },
            )),
            Self::Binance
            | Self::BinancePerp
            | Self::Coinbase
            | Self::Kraken
            | Self::Yahoo
            | Self::Dukascopy => None,
        }
    }

    /// Funding rates of every perpetual, keyed by our symbol (`BTCUSDT.P`). Spot venues have
    /// none; OKX publishes funding per instrument only, so it is left out here.
    pub async fn funding(self, rest: &Rest) -> Result<Vec<(String, Funding)>> {
        if self == Self::LbankPerp {
            let rows = lbank_v3_list(&rest.post_json(LBANK_TICKERS, LBANK_LINEAR).await?)?;
            return Ok(rows.iter().filter_map(|r| self.funding_row(r)).collect());
        }
        let (path, list) = match self {
            Self::BinancePerp => ("/fapi/v1/premiumIndex", ""),
            Self::BybitPerp => ("/v5/market/tickers?category=linear", "/result/list"),
            _ => return Ok(Vec::new()),
        };
        let v: Value = serde_json::from_str(&rest.get(path).await?)?;
        let rows = if list.is_empty() {
            v.as_array()
        } else {
            v.pointer(list).and_then(Value::as_array)
        }
        .context("funding")?;
        Ok(rows.iter().filter_map(|r| self.funding_row(r)).collect())
    }

    pub(crate) fn funding_row(self, r: &Value) -> Option<(String, Funding)> {
        let (sym, rate, next) = match self {
            Self::BinancePerp => (&r["symbol"], &r["lastFundingRate"], &r["nextFundingTime"]),
            Self::LbankPerp => (&r["s"], &r["f"], &r["n"]),
            _ => (&r["symbol"], &r["fundingRate"], &r["nextFundingTime"]),
        };
        Some((
            format!("{}.P", sym.as_str()?),
            Funding {
                rate: num(rate)?,
                next_ms: int(next).filter(|&t| t > 0),
            },
        ))
    }

    /// One page of history from `start_ms` on, oldest first, and where the next page
    /// starts (`None` once caught up with now).
    pub async fn klines(
        self,
        rest: &Rest,
        native: &str,
        table: Table,
        start_ms: i64,
    ) -> Result<(Vec<Bar>, Option<i64>)> {
        let (bars, next) = self.klines_as_sent(rest, native, table, start_ms).await?;
        Ok((bars.into_iter().map(Bar::consistent).collect(), next))
    }

    async fn klines_as_sent(
        self,
        rest: &Rest,
        native: &str,
        table: Table,
        start_ms: i64,
    ) -> Result<(Vec<Bar>, Option<i64>)> {
        let step = table.step_ms();
        let minute = matches!(table, Table::Minute);
        match self {
            Self::Binance => {
                let bars = rest
                    .klines(native, table.binance_interval(), start_ms)
                    .await?;
                let next = (bars.len() == 1000)
                    .then(|| bars.last().map_or(start_ms, |b| b.time * 1000 + step));
                Ok((bars, next))
            }
            Self::BinancePerp => {
                let body = rest
                    .get(&format!(
                        "/fapi/v1/klines?symbol={native}&interval={}&startTime={start_ms}&limit=1000",
                        table.binance_interval()
                    ))
                    .await?;
                let bars = binance::parse_rest_klines(&body)?;
                let next = (bars.len() == 1000)
                    .then(|| bars.last().map_or(start_ms, |b| b.time * 1000 + step));
                Ok((bars, next))
            }
            Self::Lbank => {
                let kind = if minute { "minute1" } else { "day1" };
                let body = rest
                    .get(&format!(
                        "/v2/kline.do?symbol={native}&size=2000&type={kind}&time={}",
                        start_ms / 1000
                    ))
                    .await?;
                let v: Value = serde_json::from_str(&body)?;
                let bars = rows(&v["data"], |r| {
                    Some(Bar {
                        time: int(&r[0])?,
                        open: num(&r[1])?,
                        high: num(&r[2])?,
                        low: num(&r[3])?,
                        close: num(&r[4])?,
                        volume: num(&r[5])?,
                    })
                })?;
                let next = (bars.len() == 2000)
                    .then(|| bars.last().map_or(start_ms, |b| b.time * 1000 + step));
                Ok((bars, next))
            }
            Self::Bybit | Self::BybitPerp => {
                let end = start_ms + 1000 * step - 1;
                let iv = if minute { "1" } else { "D" };
                let cat = self.bybit_category();
                let body = rest
                    .get(&format!(
                        "/v5/market/kline?category={cat}&symbol={native}&interval={iv}&start={start_ms}&end={end}&limit=1000"
                    ))
                    .await?;
                let v: Value = serde_json::from_str(&body)?;
                let mut bars = rows(&v["result"]["list"], |r| {
                    Some(Bar {
                        time: int(&r[0])? / 1000,
                        open: num(&r[1])?,
                        high: num(&r[2])?,
                        low: num(&r[3])?,
                        close: num(&r[4])?,
                        volume: num(&r[5])?,
                    })
                })?;
                bars.reverse();
                Ok((bars, (end < now_ms()).then_some(end + 1)))
            }
            Self::LbankPerp => lbank_perp_klines(rest, native, minute, start_ms, step).await,
            Self::Okx | Self::OkxPerp => {
                let end = start_ms + 100 * step;
                let bar = if minute { "1m" } else { "1Dutc" };
                let body = rest
                    .get(&format!("/api/v5/market/history-candles?instId={native}&bar={bar}&after={end}&limit=100"))
                    .await?;
                let v: Value = serde_json::from_str(&body)?;
                if v["code"] != "0" {
                    bail!("okx candles: {}", v["msg"]);
                }
                let perp = self.is_perp();
                let mut bars = rows(&v["data"], |r| okx_bar(r, perp))?;
                bars.retain(|b| b.time * 1000 >= start_ms);
                bars.reverse();
                Ok((bars, (end < now_ms()).then_some(end)))
            }
            Self::Coinbase => coinbase_klines(rest, native, minute, start_ms, step).await,
            Self::Kraken => kraken_klines(rest, native, minute, start_ms).await,
            Self::Yahoo => yahoo_klines(rest, native, minute, start_ms).await,
            Self::Dukascopy => crate::dukascopy::klines(rest, native, minute, start_ms).await,
        }
    }

    // ------------------------------------------------------------------ WebSocket

    /// Venues with a public trade stream, which is what 1s bars are built from: every crypto
    /// venue. Listed markets publish none; Dukascopy's 1s bars come from hourly tick files
    /// (`dukascopy::run_seconds`). Some venues need a
    /// connection of their own for it (`separate_trades`).
    pub fn trade_streams(self) -> bool {
        !matches!(self, Self::Yahoo | Self::Dukascopy)
    }

    /// URL to connect to (Binance subscribes through the URL itself). `trades`: symbols
    /// whose trade stream is followed too.
    pub fn ws_url(self, natives: &[String], trades: &[String]) -> String {
        match self {
            Self::Binance | Self::BinancePerp => {
                let mut streams = binance::kline_streams(natives);
                streams.extend(binance::agg_trade_streams(trades));
                binance::stream_url(&self.ws_base(), &streams)
            }
            _ => self.ws_base(),
        }
    }

    /// Subscription messages to send after connecting (klines, then trade streams).
    pub fn subscribe_messages(self, natives: &[String], trades: &[String]) -> Vec<String> {
        let mut out = self.kline_subscriptions(natives);
        if self.spot() == Self::Bybit {
            out.extend(trades.chunks(10).map(|c| {
                let args: Vec<String> = c.iter().map(|s| format!("\"publicTrade.{s}\"")).collect();
                format!(r#"{{"op":"subscribe","args":[{}]}}"#, args.join(","))
            }));
        }
        if self == Self::LbankPerp {
            // One trade topic per message, ≤10 pairs (more is answered with `{}`).
            out.extend(trades.chunks(10).map(|c| {
                let pairs = c.iter().map(|s| format!("\"{s}\"")).collect::<Vec<_>>().join(",");
                format!(
                    r#"{{"op":"sub","ts":{},"tid":"trade","tps":[{{"t":"trade","ch":"linear","p":{{"pairs":[{pairs}]}}}}]}}"#,
                    now_ms()
                )
            }));
        }
        out
    }

    fn kline_subscriptions(self, natives: &[String]) -> Vec<String> {
        match self.spot() {
            Self::Lbank => natives
                .iter()
                .flat_map(|p| {
                    ["1min", "day"].map(|k| format!(r#"{{"action":"subscribe","subscribe":"kbar","kbar":"{k}","pair":"{p}"}}"#))
                })
                .collect(),
            Self::Bybit => natives
                .chunks(5) // 10 topics per request at most
                .map(|c| {
                    let args: Vec<String> = c.iter().flat_map(|s| [format!("\"kline.1.{s}\""), format!("\"kline.D.{s}\"")]).collect();
                    format!(r#"{{"op":"subscribe","args":[{}]}}"#, args.join(","))
                })
                .collect(),
            Self::Okx => natives
                .chunks(50)
                .map(|c| {
                    let args: Vec<String> = c
                        .iter()
                        .flat_map(|s| {
                            [
                                format!(r#"{{"channel":"candle1m","instId":"{s}"}}"#),
                                format!(r#"{{"channel":"candle1Dutc","instId":"{s}"}}"#),
                            ]
                        })
                        .collect();
                    format!(r#"{{"op":"subscribe","args":[{}]}}"#, args.join(","))
                })
                .collect(),
            Self::LbankPerp => natives
                // 10 pair-topics per message at most (more is answered with `{}` and
                // nothing subscribes); many messages per connection are fine.
                .chunks(5)
                .map(|c| {
                    let pairs = c.iter().map(|s| format!("\"{s}\"")).collect::<Vec<_>>().join(",");
                    let topics = ["1m", "1d"]
                        .map(|pd| format!(r#"{{"t":"kline","ch":"linear","p":{{"pairs":[{pairs}],"pd":"{pd}"}}}}"#))
                        .join(",");
                    format!(r#"{{"op":"sub","ts":{},"tid":"kline","tps":[{topics}]}}"#, now_ms())
                })
                .collect(),
            _ => Vec::new(), // Binance subscribes through the URL
        }
    }

    /// Finished bars come without saying so, as their last push, which often misses their last
    /// trades: closes are inferred, and the bars fetched again later.
    pub fn infers_closes(self) -> bool {
        self.spot() == Self::Lbank
    }

    /// Client keepalive to send every ~20 s, if the venue wants one.
    pub fn heartbeat(self) -> Option<String> {
        Some(match self.spot() {
            Self::Bybit => r#"{"op":"ping"}"#.into(),
            Self::Okx => "ping".into(),
            // Without client pings LBank's stream goes quiet and is dropped every minute or
            // two (each drop costs a reset, a backfill pass and a reseed).
            Self::Lbank => r#"{"action":"ping","ping":"keepalive"}"#.into(),
            // V3 rejects a ping without its timestamp.
            Self::LbankPerp => format!(r#"{{"op":"ping","ts":{}}}"#, now_ms()),
            _ => return None,
        })
    }

    pub fn parse_ws(self, text: &str) -> WsMsg {
        match self.parse_as_sent(text) {
            WsMsg::Kline {
                native,
                interval,
                bar,
                closed,
            } => WsMsg::Kline {
                native,
                interval,
                bar: bar.consistent(),
                closed,
            },
            other => other,
        }
    }

    fn parse_as_sent(self, text: &str) -> WsMsg {
        if self.spot() == Self::Binance {
            if let Ok(k) = binance::parse_ws(text) {
                return WsMsg::Kline {
                    native: k.symbol,
                    interval: k.interval,
                    bar: k.bar,
                    closed: k.closed,
                };
            }
            return binance::parse_agg_trade(text).map_or(
                WsMsg::Other,
                |(native, price, qty, time_ms)| WsMsg::Trades {
                    native,
                    trades: vec![Trade {
                        price,
                        qty,
                        time_ms,
                    }],
                },
            );
        }
        let Ok(v) = serde_json::from_str::<Value>(text) else {
            return WsMsg::Other;
        };
        self.parse_value(&v).unwrap_or(WsMsg::Other)
    }

    fn parse_value(self, v: &Value) -> Option<WsMsg> {
        match self.spot() {
            Self::Lbank => {
                if v["action"] == "ping" {
                    let id = v["ping"].as_str().unwrap_or_default();
                    return Some(WsMsg::Reply(format!(
                        r#"{{"action":"pong","pong":"{id}"}}"#
                    )));
                }
                if v["type"] != "kbar" {
                    return None;
                }
                let k = &v["kbar"];
                let interval = match k["slot"].as_str()? {
                    "1min" => "1m",
                    "day" => "1D",
                    _ => return None,
                };
                Some(WsMsg::Kline {
                    native: v["pair"].as_str()?.to_owned(),
                    interval,
                    bar: Bar {
                        time: utc8(k["t"].as_str()?)?,
                        open: num(&k["o"])?,
                        high: num(&k["h"])?,
                        low: num(&k["l"])?,
                        close: num(&k["c"])?,
                        volume: num(&k["v"])?,
                    },
                    closed: false,
                })
            }
            Self::Bybit => {
                let topic = v["topic"].as_str()?;
                if let Some(native) = topic.strip_prefix("publicTrade.") {
                    let trades = v["data"]
                        .as_array()?
                        .iter()
                        .filter_map(|t| {
                            Some(Trade {
                                price: num(&t["p"])?,
                                qty: num(&t["v"])?,
                                time_ms: int(&t["T"])?,
                            })
                        })
                        .collect();
                    return Some(WsMsg::Trades {
                        native: native.to_owned(),
                        trades,
                    });
                }
                let mut parts = topic.split('.');
                if parts.next()? != "kline" {
                    return None;
                }
                let interval = match parts.next()? {
                    "1" => "1m",
                    "D" => "1D",
                    _ => return None,
                };
                let native = parts.next()?.to_owned();
                let k = v["data"].as_array()?.last()?;
                Some(WsMsg::Kline {
                    native,
                    interval,
                    bar: Bar {
                        time: int(&k["start"])? / 1000,
                        open: num(&k["open"])?,
                        high: num(&k["high"])?,
                        low: num(&k["low"])?,
                        close: num(&k["close"])?,
                        volume: num(&k["volume"])?,
                    },
                    closed: k["confirm"].as_bool().unwrap_or(false),
                })
            }
            Self::Okx => {
                let interval = match v["arg"]["channel"].as_str()? {
                    "candle1m" => "1m",
                    "candle1Dutc" => "1D",
                    _ => return None,
                };
                let row = v["data"].as_array()?.last()?;
                Some(WsMsg::Kline {
                    native: v["arg"]["instId"].as_str()?.to_owned(),
                    interval,
                    bar: okx_bar(row, self.is_perp())?,
                    closed: row[8] == "1",
                })
            }
            Self::LbankPerp => lbank_perp_ws(v),
            _ => None,
        }
    }
}

/// USDT-margined perpetuals from Binance's futures `exchangeInfo`.
fn binance_perps(v: &Value) -> Result<Vec<SymbolMeta>> {
    Ok(v["symbols"]
        .as_array()
        .context("binance futures exchangeInfo")?
        .iter()
        .filter(|s| {
            // TradFi perps (gold `XAUUSDT`, silver, stocks) have their own contract type.
            matches!(
                s["contractType"].as_str(),
                Some("PERPETUAL" | "TRADIFI_PERPETUAL")
            ) && s["status"] == "TRADING"
                && s["quoteAsset"] == QUOTE
        })
        .filter_map(|s| {
            let tick = s["filters"]
                .as_array()?
                .iter()
                .find(|f| f["filterType"] == "PRICE_FILTER")?["tickSize"]
                .as_str()?;
            Some(meta(
                s["baseAsset"].as_str()?,
                s["symbol"].as_str()?.to_owned(),
                precision_from_tick(tick),
                ".P",
            ))
        })
        .filter(|m| universe::eligible_base(&m.base))
        .collect())
}

/// Live USDT-settled linear swaps from OKX's instruments list (`BTC-USDT-SWAP`).
fn okx_swaps(v: &Value) -> Result<Vec<SymbolMeta>> {
    Ok(v["data"]
        .as_array()
        .context("okx swaps")?
        .iter()
        .filter(|i| i["state"] == "live" && i["settleCcy"] == QUOTE && i["ctType"] == "linear")
        .filter_map(|i| {
            let inst = i["instId"].as_str()?;
            let base = inst.strip_suffix("-USDT-SWAP")?;
            let tick = i["tickSz"].as_str().unwrap_or("0.01");
            // Trade sizes are in contracts (0.01 BTC each): without the size, skip the swap.
            let contract = num(&i["ctVal"])? * num(&i["ctMult"]).unwrap_or(1.0);
            Some(SymbolMeta {
                contract,
                ..meta(base, inst.to_owned(), precision_from_tick(tick), ".P")
            })
        })
        .filter(|m| universe::eligible_base(&m.base))
        .collect())
}

/// One window `[start, start + 1000 steps)` of `LBank` perp history. `startTime` alone returns
/// the `limit` bars *before* it, so the window's end is passed.
async fn lbank_perp_klines(
    rest: &Rest,
    native: &str,
    minute: bool,
    start_ms: i64,
    step: i64,
) -> Result<(Vec<Bar>, Option<i64>)> {
    let end = start_ms + 1000 * step;
    let iv = if minute { "1m" } else { "1d" };
    let body = rest
        .post_json(
            "/api/v3/market/kline",
            &format!(
                r#"{{"category":"linear","symbol":"{native}","interval":"{iv}","type":"market","startTime":{end},"limit":1000}}"#
            ),
        )
        .await?;
    let mut bars: Vec<Bar> = lbank_v3_list(&body)?
        .iter()
        .filter_map(|r| {
            Some(Bar {
                time: int(&r["timestamp"])? / 1000,
                open: num(&r["open"])?,
                high: num(&r["high"])?,
                low: num(&r["low"])?,
                close: num(&r["close"])?,
                volume: num(&r["qty"])?,
            })
        })
        .filter(|b| b.time * 1000 >= start_ms && b.time * 1000 < end)
        .collect();
    bars.sort_by_key(|b| b.time);
    Ok((bars, (end < now_ms()).then_some(end)))
}

/// Live `LBank` perp trades arrive within ~50 ms; anything older is the subscribe replay.
const LBANK_TRADE_MAX_AGE_MS: i64 = 3_000;

/// An `LBank` V3 stream message: server pings, trades and 1m/1d klines.
fn lbank_perp_ws(v: &Value) -> Option<WsMsg> {
    if v["op"] == "ping" {
        return Some(WsMsg::Reply(format!(
            r#"{{"op":"pong","ts":{}}}"#,
            v["ts"].as_i64().unwrap_or_else(now_ms)
        )));
    }
    if v["tps"]["t"] == "trade" {
        let d = &v["data"];
        // Subscribing replays the last trades (up to minutes old): they are already in the
        // klines, and would double-count volume and open stale 1s bars.
        let fresh = now_ms() - LBANK_TRADE_MAX_AGE_MS;
        let trades: Vec<Trade> = d["x"]
            .as_array()?
            .iter()
            .filter_map(|t| {
                Some(Trade {
                    price: num(&t["p"])?,
                    qty: num(&t["z"])?,
                    time_ms: int(&t["t"])?,
                })
            })
            .filter(|t| t.time_ms >= fresh)
            .collect();
        if trades.is_empty() {
            return None;
        }
        return Some(WsMsg::Trades {
            native: d["s"].as_str()?.to_owned(),
            trades,
        });
    }
    if v["tps"]["t"] != "kline" {
        return None;
    }
    let k = &v["data"];
    let (interval, step) = match k["pd"].as_str()? {
        "1m" => ("1m", 60),
        "1d" => ("1D", 86_400),
        _ => return None,
    };
    let time = int(&k["t"])? / 1000;
    // The subscribe replays recent closed bars: history is the backfill's job, and
    // publishing old bars would rewind clients' charts.
    if time + 2 * step < now_ms() / 1000 {
        return None;
    }
    Some(WsMsg::Kline {
        native: k["s"].as_str()?.to_owned(),
        interval,
        bar: Bar {
            time,
            open: num(&k["o"])?,
            high: num(&k["h"])?,
            low: num(&k["l"])?,
            close: num(&k["c"])?,
            volume: num(&k["v"])?,
        },
        closed: k["f"].as_bool().unwrap_or(false),
    })
}

const LBANK_TICKERS: &str = "/api/v3/market/tickers-full";
const LBANK_LINEAR: &str = r#"{"category":"linear"}"#;

/// `data.list` of an `LBank` V3 response (`code` 200 on success).
fn lbank_v3_list(body: &str) -> Result<Vec<Value>> {
    let mut v: Value = serde_json::from_str(body)?;
    if v["code"] != 200 {
        bail!("lbank v3: {} {}", v["code"], v["message"]);
    }
    match v["data"]["list"].take() {
        Value::Array(rows) => Ok(rows),
        _ => bail!("lbank v3: no data.list"),
    }
}

/// Tradable `LBank` USDT perpetuals (`GOLDUSDT`, `BTCUSDT`) from the contract instrument list.
fn lbank_perps(v: &Value) -> Result<Vec<SymbolMeta>> {
    Ok(v["data"]
        .as_array()
        .context("lbank perp instruments")?
        .iter()
        .filter(|i| i["clearCurrency"] == QUOTE && i["needSuspend"] != 1)
        .filter_map(|i| {
            let sym = i["symbol"].as_str()?;
            let base = sym.strip_suffix(QUOTE)?;
            // priceTick is a JSON number (0.01, 1e-7): format it so the decimals survive.
            let tick = num(&i["priceTick"]).map_or_else(|| "0.01".into(), |t| format!("{t:.12}"));
            Some(meta(base, sym.to_owned(), precision_from_tick(&tick), ".P"))
        })
        .filter(|m| universe::eligible_base(&m.base))
        .collect())
}

/// OKX candle row. Swap volume (index 5) is in contracts; index 6 is the base coin.
fn okx_bar(r: &Value, perp: bool) -> Option<Bar> {
    Some(Bar {
        time: int(&r[0])? / 1000,
        open: num(&r[1])?,
        high: num(&r[2])?,
        low: num(&r[3])?,
        close: num(&r[4])?,
        volume: num(&r[if perp { 6 } else { 5 }])?,
    })
}

async fn coinbase_klines(
    rest: &Rest,
    native: &str,
    minute: bool,
    start_ms: i64,
    step: i64,
) -> Result<(Vec<Bar>, Option<i64>)> {
    let gran = if minute { 60 } else { 86_400 };
    // Coinbase returns at most 300 candles per request.
    let end = (start_ms + 300 * step).min(now_ms() + step);
    let path = format!(
        "/products/{native}/candles?granularity={gran}&start={}&end={}",
        providers::iso_utc(start_ms / 1000),
        providers::iso_utc(end / 1000)
    );
    let mut bars = providers::coinbase_candles(&rest.get(&path).await?)?;
    bars.retain(|b| b.time * 1000 >= start_ms);
    let next = (end < now_ms()).then_some(end);
    Ok((bars, next))
}

async fn kraken_klines(
    rest: &Rest,
    native: &str,
    minute: bool,
    start_ms: i64,
) -> Result<(Vec<Bar>, Option<i64>)> {
    let interval = if minute { 1 } else { 1440 };
    let body = rest
        .get(&format!("/0/public/OHLC?pair={native}&interval={interval}"))
        .await?;
    let mut bars = providers::kraken_ohlc(&body)?;
    bars.retain(|b| b.time * 1000 >= start_ms);
    // The endpoint only ever returns the latest ~720 bars, so there is no older page.
    Ok((bars, None))
}

async fn yahoo_klines(
    rest: &Rest,
    native: &str,
    minute: bool,
    start_ms: i64,
) -> Result<(Vec<Bar>, Option<i64>)> {
    let now = now_ms();
    // 1-minute history is only about a week.
    let start = if minute {
        start_ms.max(now - 7 * 86_400_000)
    } else {
        start_ms
    };
    let window = if minute { 86_400_000 } else { 800 * 86_400_000 };
    let end = (start + window).min(now + 60_000);
    let mut bars = match yahoo_chart_window(rest, native, minute, start / 1000, end / 1000).await {
        Ok(chart) => chart.bars,
        // The whole window is before the listing (ARM, IBIT): nothing here, go on.
        Err(e) if before_listing(&e) => Vec::new(),
        Err(e) => return Err(e),
    };
    bars.retain(|b| b.time * 1000 >= start_ms);
    let next = (end < now).then_some(end.max(start_ms + 1));
    Ok((bars, next))
}

fn before_listing(e: &anyhow::Error) -> bool {
    let text = e.to_string();
    text.contains("-> 400") && text.contains("Data doesn't exist for startDate")
}

/// One chart request over `[from, to]` (UNIX seconds), regular sessions only.
pub(crate) async fn yahoo_chart_window(
    rest: &Rest,
    native: &str,
    minute: bool,
    from: i64,
    to: i64,
) -> Result<providers::YahooChart> {
    let interval = if minute { "1m" } else { "1d" };
    let path = format!(
        "/v8/finance/chart/{}?interval={interval}&period1={from}&period2={to}&includePrePost=false",
        providers::yahoo_symbol(native),
    );
    providers::yahoo_chart(&rest.get(&path).await?, minute)
}

/// Yahoo answers at most this many symbols in one `spark` request.
const SPARK_SYMBOLS: usize = 20;

async fn yahoo_tickers(rest: &Rest) -> Result<Vec<(String, Stats)>> {
    let mut out = Vec::new();
    let mut failed = None;
    for batch in providers::LISTED.chunks(SPARK_SYMBOLS) {
        let symbols: Vec<String> = batch
            .iter()
            .map(|l| providers::yahoo_symbol(l.native))
            .collect();
        let path = format!(
            "/v7/finance/spark?symbols={}&range=1d&interval=1d",
            symbols.join(",")
        );
        match rest
            .get(&path)
            .await
            .and_then(|body| providers::yahoo_stats(&body))
        {
            Ok(rows) => out.extend(rows.into_iter().filter_map(|(native, stats)| {
                let row = batch.iter().find(|l| l.native == native)?;
                Some((row.symbol.to_owned(), stats))
            })),
            Err(e) => failed = Some(e),
        }
    }
    match failed {
        Some(e) if out.is_empty() => Err(e),
        Some(e) => {
            tracing::warn!(error = %e, "some listed quotes are missing");
            Ok(out)
        }
        None => Ok(out),
    }
}

fn rows(list: &Value, f: impl Fn(&Value) -> Option<Bar>) -> Result<Vec<Bar>> {
    Ok(list
        .as_array()
        .context("kline rows")?
        .iter()
        .filter_map(f)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: i64 = 1_795_958_760; // 2026-11-29 13:26:00 UTC

    #[test]
    fn stored_symbols_keep_their_native_names() {
        let native = |v: Venue, base: &str, quote: &str| {
            v.stream_native(&format!("{base}{quote}{}", v.suffix()), base, quote)
        };
        assert_eq!(native(Venue::Kraken, "BTC", "USD"), "XBTUSD");
        assert_eq!(native(Venue::Kraken, "DOGE", "USD"), "XDGUSD");
        assert_eq!(native(Venue::Kraken, "SOL", "USD"), "SOLUSD");
        assert_eq!(native(Venue::Coinbase, "BTC", "USD"), "BTC-USD");
        assert_eq!(native(Venue::OkxPerp, "BTC", "USDT"), "BTC-USDT-SWAP");
        assert_eq!(native(Venue::Lbank, "BTC", "USDT"), "btc_usdt");
    }

    #[test]
    fn lbank_bars_open_inside_their_range() {
        let text = r#"{"type":"kbar","pair":"a_usdt","kbar":{"slot":"1min","t":"2026-12-17T20:00:00.000","o":"9","h":"12","l":"10","c":"11","v":"3"}}"#;
        let WsMsg::Kline { bar, .. } = Venue::Lbank.parse_ws(text) else {
            panic!("a kline");
        };
        assert_eq!((bar.open, bar.high, bar.low), (10.0, 12.0, 10.0));
    }

    #[test]
    fn lbank_kbar_times_are_utc_plus_8() {
        let text = r#"{"SERVER":"V2","kbar":{"a":1.0,"c":59797.69,"t":"2026-11-29T21:26:00.000","v":3.36828,"h":59859.92,"slot":"1min","l":59764.98,"n":207,"o":59839.28},"type":"kbar","pair":"btc_usdt","TS":"x"}"#;
        let WsMsg::Kline {
            native,
            interval,
            bar,
            closed,
        } = Venue::Lbank.parse_ws(text)
        else {
            panic!()
        };
        assert_eq!(
            (native.as_str(), interval, bar.time, closed),
            ("btc_usdt", "1m", T, false)
        );
        assert_eq!(
            utc8("2026-11-29T00:00:00.000"),
            Some(T - 13 * 3600 - 26 * 60 - 8 * 3600)
        );
        assert_eq!(
            Venue::Lbank.parse_ws(r#"{"action":"ping","ping":"abc"}"#),
            WsMsg::Reply(r#"{"action":"pong","pong":"abc"}"#.into())
        );
    }

    #[test]
    fn bybit_and_okx_klines() {
        let by = r#"{"type":"snapshot","topic":"kline.D.BTCUSDT","data":[{"start":1795910400000,"end":1795996799999,"interval":"D","open":"59373.4","close":"59751.9","high":"60040.9","low":"58237","volume":"6079.5","turnover":"1","confirm":true,"timestamp":1}],"ts":1}"#;
        let WsMsg::Kline {
            native,
            interval,
            bar,
            closed,
        } = Venue::Bybit.parse_ws(by)
        else {
            panic!()
        };
        assert_eq!(
            (native.as_str(), interval, bar.time, closed),
            ("BTCUSDT", "1D", 1_795_910_400, true)
        );
        let okx = r#"{"arg":{"channel":"candle1m","instId":"BTC-USDT"},"data":[["1795958820000","59782.9","59792.2","59701.6","59738.2","3.12","1","1","0"]]}"#;
        let WsMsg::Kline {
            native,
            interval,
            bar,
            closed,
        } = Venue::Okx.parse_ws(okx)
        else {
            panic!()
        };
        assert_eq!(
            (native.as_str(), interval, bar.time, closed),
            ("BTC-USDT", "1m", 1_795_958_820, false)
        );
        assert!((bar.volume - 3.12).abs() < 1e-12);
        assert_eq!(Venue::Okx.parse_ws("pong"), WsMsg::Other);
    }

    #[test]
    fn subscriptions_respect_venue_limits() {
        let natives: Vec<String> = (0..12).map(|i| format!("S{i}USDT")).collect();
        let by = Venue::Bybit.subscribe_messages(&natives, &[]);
        assert_eq!(by.len(), 3);
        assert_eq!(by[0].matches("kline.").count(), 10);
        assert_eq!(Venue::Lbank.subscribe_messages(&natives[..1], &[]).len(), 2);
        assert_eq!(Venue::Okx.subscribe_messages(&natives, &[]).len(), 1);
    }

    #[test]
    fn perpetuals_get_their_own_symbols_volumes_and_funding() {
        assert_eq!(Venue::parse("okx-perp"), Some(Venue::OkxPerp));
        assert_eq!(Venue::BinancePerp.exchange(), "BINANCE");
        assert_eq!(Venue::BinancePerp.key(), "BINANCE_PERP");
        assert_eq!(Venue::BybitPerp.asset_class(), "futures");
        assert_eq!(Venue::Bybit.asset_class(), "crypto");

        let info = serde_json::json!({"symbols": [
            {"symbol":"BTCUSDT","contractType":"PERPETUAL","status":"TRADING","quoteAsset":"USDT","baseAsset":"BTC",
             "filters":[{"filterType":"PRICE_FILTER","tickSize":"0.10"}]},
            {"symbol":"BTCUSDT_261225","contractType":"CURRENT_QUARTER","status":"TRADING","quoteAsset":"USDT","baseAsset":"BTC",
             "filters":[{"filterType":"PRICE_FILTER","tickSize":"0.10"}]},
            {"symbol":"XAUUSDT","contractType":"TRADIFI_PERPETUAL","status":"TRADING","quoteAsset":"USDT","baseAsset":"XAU",
             "filters":[{"filterType":"PRICE_FILTER","tickSize":"0.01"}]},
            {"symbol":"USDCUSDT","contractType":"PERPETUAL","status":"TRADING","quoteAsset":"USDT","baseAsset":"USDC",
             "filters":[{"filterType":"PRICE_FILTER","tickSize":"0.0001"}]}
        ]});
        let metas = binance_perps(&info).unwrap();
        assert_eq!(metas.len(), 2, "quarterlies and stablecoins are skipped");
        assert_eq!(metas[1].symbol, "XAUUSDT.P", "TradFi perps (gold) are kept");
        assert_eq!(
            (
                metas[0].symbol.as_str(),
                metas[0].native.as_str(),
                metas[0].precision
            ),
            ("BTCUSDT.P", "BTCUSDT", 1)
        );

        let swaps = serde_json::json!({"data": [
            {"instId":"ETH-USDT-SWAP","state":"live","settleCcy":"USDT","ctType":"linear","tickSz":"0.01","ctVal":"0.1","ctMult":"1"},
            {"instId":"BTC-USD-SWAP","state":"live","settleCcy":"BTC","ctType":"inverse","tickSz":"0.1"}
        ]});
        let metas = okx_swaps(&swaps).unwrap();
        assert_eq!(metas.len(), 1);
        assert!((metas[0].contract - 0.1).abs() < 1e-12);
        assert_eq!(
            (metas[0].symbol.as_str(), metas[0].base.as_str()),
            ("ETHUSDT.P", "ETH")
        );

        // OKX swaps: volCcy24h is the base coin, so quote volume is derived from the price.
        let t = serde_json::json!({"instId":"SOL-USDT-SWAP","last":"70","open24h":"60","high24h":"71","low24h":"59","vol24h":"1000","volCcy24h":"10"});
        let (sym, st) = Venue::OkxPerp.ticker_row(&t).unwrap();
        assert_eq!(sym, "SOLUSDT.P");
        assert!((st.quote_volume - 700.0).abs() < 1e-9);
        let by = serde_json::json!({"symbol":"BTCUSDT","lastPrice":"1","prevPrice24h":"1","highPrice24h":"1","lowPrice24h":"1","volume24h":"1","turnover24h":"1","fundingRate":"0.0001","nextFundingTime":"1795996800000"});
        assert_eq!(Venue::BybitPerp.ticker_row(&by).unwrap().0, "BTCUSDT.P");
        assert_eq!(
            Venue::BybitPerp.funding_row(&by),
            Some((
                "BTCUSDT.P".into(),
                Funding {
                    rate: 0.0001,
                    next_ms: Some(1_795_996_800_000)
                }
            ))
        );
        let bn = serde_json::json!({"symbol":"ETHUSDT","lastFundingRate":"-0.00002","nextFundingTime":0});
        assert_eq!(
            Venue::BinancePerp.funding_row(&bn),
            Some((
                "ETHUSDT.P".into(),
                Funding {
                    rate: -0.00002,
                    next_ms: None
                }
            ))
        );

        // Swap candles: index 5 is contracts, 6 the base coin.
        let row = serde_json::json!([
            "1795958820000",
            "1",
            "2",
            "0.5",
            "1.5",
            "7712",
            "77.12",
            "1",
            "1"
        ]);
        assert!((okx_bar(&row, true).unwrap().volume - 77.12).abs() < 1e-9);
        assert!((okx_bar(&row, false).unwrap().volume - 7712.0).abs() < 1e-9);
        assert_eq!(
            Venue::BybitPerp
                .subscribe_messages(&["BTCUSDT".into()], &[])
                .len(),
            1
        );
        assert!(
            Venue::BinancePerp
                .ws_url(&["BTCUSDT".into()], &[])
                .contains("btcusdt@kline_1m")
        );
    }

    #[test]
    fn lbank_perp_trades_are_subscribed_and_parsed() {
        assert!(Venue::LbankPerp.trade_streams());
        let msgs = Venue::LbankPerp.subscribe_messages(&["GOLDUSDT".into()], &["GOLDUSDT".into()]);
        assert!(
            msgs.iter()
                .any(|m| m.contains(r#""t":"trade","ch":"linear","p":{"pairs":["GOLDUSDT"]}"#))
        );
        let msg = |t: i64| {
            format!(
                r#"{{"tps":{{"ch":"linear","t":"trade","p":{{"pairs":["GOLDUSDT"]}}}},"data":{{"s":"GOLDUSDT","t":1,"x":[{{"i":"a","d":"s","p":"3649.7","z":"0.01","v":"36.4","t":"{t}"}}]}}}}"#
            )
        };
        let now = now_ms();
        match Venue::LbankPerp.parse_ws(&msg(now)) {
            WsMsg::Trades { native, trades } => {
                assert_eq!(native, "GOLDUSDT");
                assert_eq!(trades.len(), 1);
                assert!(
                    (trades[0].price - 3649.7).abs() < 1e-9 && (trades[0].qty - 0.01).abs() < 1e-9
                );
            }
            _ => panic!("expected trades"),
        }
        // The replay sent on subscribe is dropped.
        assert!(matches!(
            Venue::LbankPerp.parse_ws(&msg(now - 60_000)),
            WsMsg::Other
        ));
    }

    #[test]
    fn lbank_perps_use_the_v3_api() {
        assert_eq!(Venue::parse("lbank-perp"), Some(Venue::LbankPerp));
        assert_eq!(
            (
                Venue::LbankPerp.exchange(),
                Venue::LbankPerp.key(),
                Venue::LbankPerp.timezone()
            ),
            ("LBANK", "LBANK_PERP", "UTC")
        );
        let info = serde_json::json!({"data": [
            {"symbol":"GOLDUSDT","baseCurrency":"GOLD","clearCurrency":"USDT","priceTick":0.01,"needSuspend":0},
            {"symbol":"MOGUSDT","baseCurrency":"MOG","clearCurrency":"USDT","priceTick":1e-10,"needSuspend":0},
            {"symbol":"OLDUSDT","baseCurrency":"OLD","clearCurrency":"USDT","priceTick":0.1,"needSuspend":1}
        ]});
        let got: Vec<_> = lbank_perps(&info)
            .unwrap()
            .into_iter()
            .map(|m| (m.symbol, m.native, m.precision))
            .collect();
        assert_eq!(
            got,
            vec![
                ("GOLDUSDT.P".into(), "GOLDUSDT".into(), 2),
                ("MOGUSDT.P".into(), "MOGUSDT".into(), 10)
            ]
        );

        let now = now_ms();
        let live = format!(
            r#"{{"ts":1,"tps":{{"ch":"linear","t":"kline","p":{{"pd":"1m","pairs":["GOLDUSDT"]}}}},"data":{{"s":"GOLDUSDT","pd":"1m","o":"3681.2","h":"3682","l":"3680","c":"3681","v":"12.5","t":{},"f":false}}}}"#,
            now / 60_000 * 60_000
        );
        let WsMsg::Kline {
            native,
            interval,
            bar,
            closed,
        } = Venue::LbankPerp.parse_ws(&live)
        else {
            panic!()
        };
        assert_eq!(
            (native.as_str(), interval, bar.time, closed),
            ("GOLDUSDT", "1m", now / 60_000 * 60, false)
        );
        assert!((bar.volume - 12.5).abs() < 1e-12);
        // The replay of old closed bars on subscribe is dropped.
        let old = live.replace(&format!("{}", now / 60_000 * 60_000), "1795978680000");
        assert_eq!(Venue::LbankPerp.parse_ws(&old), WsMsg::Other);
        assert_eq!(
            Venue::LbankPerp.parse_ws(r#"{"op":"ping","ts":42}"#),
            WsMsg::Reply(r#"{"op":"pong","ts":42}"#.into())
        );
        assert!(
            Venue::LbankPerp
                .heartbeat()
                .is_some_and(|h| h.contains(r#""ts":"#))
        );

        let natives: Vec<String> = (0..30).map(|i| format!("S{i}USDT")).collect();
        let subs = Venue::LbankPerp.subscribe_messages(&natives, &[]);
        assert_eq!(subs.len(), 6, "10 pair-topics per message at most");
        let v: Value = serde_json::from_str(&subs[0]).unwrap();
        assert_eq!(v["tps"][0]["p"]["pairs"].as_array().unwrap().len(), 5);
        assert_eq!(
            (&v["tps"][0]["p"]["pd"], &v["tps"][1]["p"]["pd"]),
            (&Value::from("1m"), &Value::from("1d"))
        );

        let row = serde_json::json!({"s":"GOLDUSDT","c":"3680","o":"3660","h":"3685","l":"3657","v":"4277","u":"15701877","f":"0.0001","n":"1795982400000"});
        let (sym, st) = Venue::LbankPerp.ticker_row(&row).unwrap();
        assert_eq!(sym, "GOLDUSDT.P");
        assert!((st.quote_volume - 15_701_877.0).abs() < 1e-9);
        assert_eq!(
            Venue::LbankPerp.funding_row(&row),
            Some((
                "GOLDUSDT.P".into(),
                Funding {
                    rate: 0.0001,
                    next_ms: Some(1_795_982_400_000)
                }
            ))
        );
        assert!(
            lbank_v3_list(r#"{"code":1710005,"message":"Timestamp missing","data":null}"#).is_err()
        );
        assert_eq!(
            lbank_v3_list(r#"{"code":200,"data":{"list":[{"s":"X"}]}}"#)
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn tickers_map_to_our_symbols() {
        let lb = serde_json::json!({"symbol":"eth_usdt","ticker":{"high":"2","vol":"10","low":"1","change":"-50","turnover":"15","latest":"1.5"}});
        let (sym, s) = Venue::Lbank.ticker_row(&lb).unwrap();
        assert_eq!(sym, "ETHUSDT");
        assert!((s.open - 3.0).abs() < 1e-12);
        let okx = serde_json::json!({"instId":"SOL-USDT","last":"70","open24h":"60","high24h":"71","low24h":"59","vol24h":"10","volCcy24h":"700"});
        assert_eq!(Venue::Okx.ticker_row(&okx).unwrap().0, "SOLUSDT");
        assert_eq!(Venue::parse(" LBank "), Some(Venue::Lbank));
        assert!(before_listing(&anyhow::anyhow!(
            "GET https://x -> 400 Bad Request: Data doesn't exist for startDate = 1, endDate = 2"
        )));
        assert!(!before_listing(&anyhow::anyhow!(
            "GET https://x -> 404 Not Found"
        )));
        assert_eq!(Venue::parse("dukascopy"), Some(Venue::Dukascopy));
        assert_eq!(Venue::Dukascopy.exchange(), "DUKASCOPY");
        assert!(Venue::Dukascopy.polls_rest());
        assert_eq!(ALL.len(), 12);
    }

    #[test]
    fn trade_streams_are_subscribed_and_parsed() {
        let binance = Venue::Binance.ws_url(&["BTCUSDT".into()], &["BTCUSDT".into()]);
        assert!(
            binance.ends_with("btcusdt@kline_1m/btcusdt@kline_1d/btcusdt@aggTrade"),
            "{binance}"
        );
        let msg = r#"{"stream":"btcusdt@aggTrade","data":{"e":"aggTrade","E":1,"s":"BTCUSDT","a":5,"p":"60000.50","q":"0.25","f":1,"l":2,"T":1700000000123,"m":true,"M":true}}"#;
        assert_eq!(
            Venue::Binance.parse_ws(msg),
            WsMsg::Trades {
                native: "BTCUSDT".into(),
                trades: vec![Trade {
                    price: 60000.5,
                    qty: 0.25,
                    time_ms: 1_700_000_000_123
                }],
            }
        );
        let subs = Venue::Bybit.subscribe_messages(&["BTCUSDT".into()], &["BTCUSDT".into()]);
        assert_eq!(
            subs.last().unwrap(),
            r#"{"op":"subscribe","args":["publicTrade.BTCUSDT"]}"#
        );
        let bybit = r#"{"topic":"publicTrade.BTCUSDT","type":"snapshot","ts":1,"data":[{"T":1700000000001,"s":"BTCUSDT","S":"Buy","v":"0.5","p":"60001","L":"PlusTick","i":"x","BT":false},{"T":1700000000002,"s":"BTCUSDT","S":"Sell","v":"1","p":"60000","L":"MinusTick","i":"y","BT":false}]}"#;
        assert_eq!(
            Venue::BybitPerp.parse_ws(bybit),
            WsMsg::Trades {
                native: "BTCUSDT".into(),
                trades: vec![
                    Trade {
                        price: 60001.0,
                        qty: 0.5,
                        time_ms: 1_700_000_000_001
                    },
                    Trade {
                        price: 60000.0,
                        qty: 1.0,
                        time_ms: 1_700_000_000_002
                    },
                ],
            }
        );
        assert!(!Venue::Yahoo.trade_streams() && Venue::Binance.trade_streams());
        assert!(Venue::Okx.separate_trades() && !Venue::Binance.separate_trades());
        assert!(Venue::BinancePerp.trade_streams());
        let perp = Venue::BinancePerp.ws_url(&["BTCUSDT".into()], &["BTCUSDT".into()]);
        assert!(
            perp.contains("/market/stream?streams=") && perp.ends_with("btcusdt@aggTrade"),
            "{perp}"
        );
        assert_eq!(
            Venue::BinancePerp.parse_ws(msg),
            Venue::Binance.parse_ws(msg)
        );
    }

    #[test]
    fn stream_native_matches_each_venue_spelling() {
        assert_eq!(
            Venue::Bybit.stream_native("BTCUSDT", "BTC", "USDT"),
            "BTCUSDT"
        );
        assert_eq!(
            Venue::BybitPerp.stream_native("BTCUSDT.P", "BTC", "USDT"),
            "BTCUSDT"
        );
        // Listed markets and spot commodities are spelled differently from our tickers.
        for (symbol, native) in [
            ("SPX", "^GSPC"),
            ("EURUSD", "EURUSD=X"),
            ("BRK.B", "BRK-B"),
            ("XAUUSD", "GC=F"),
            ("AAPL", "AAPL"),
        ] {
            assert_eq!(Venue::Yahoo.stream_native(symbol, "", "USD"), native);
        }
        assert_eq!(
            Venue::Dukascopy.stream_native("OIL", "OIL", "USD"),
            "LIGHTCMDUSD"
        );
        assert_eq!(
            Venue::Binance.stream_native("ETHUSDT", "ETH", "USDT"),
            "ETHUSDT"
        );
        assert_eq!(
            Venue::Lbank.stream_native("BTCUSDT", "BTC", "USDT"),
            "btc_usdt"
        );
        assert_eq!(
            Venue::LbankPerp.stream_native("GOLDUSDT.P", "GOLD", "USDT"),
            "GOLDUSDT"
        );
        assert_eq!(
            Venue::OkxPerp.stream_native("BTCUSDT.P", "BTC", "USDT"),
            "BTC-USDT-SWAP"
        );
    }
}
