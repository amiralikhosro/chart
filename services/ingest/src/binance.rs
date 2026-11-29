//! Binance public market-data API: interval mapping, payload parsing, REST client.

use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

/// (our interval, Binance interval). Every interval the UI offers is streamed natively,
/// so clients never aggregate live bars themselves.
pub const INTERVALS: &[(&str, &str)] = &[
    ("1m", "1m"),
    ("3m", "3m"),
    ("5m", "5m"),
    ("15m", "15m"),
    ("30m", "30m"),
    ("1h", "1h"),
    ("2h", "2h"),
    ("4h", "4h"),
    ("1D", "1d"),
    ("1W", "1w"),
    ("1M", "1M"),
];

pub fn to_ours(binance: &str) -> Option<&'static str> {
    INTERVALS
        .iter()
        .find(|(_, b)| *b == binance)
        .map(|(o, _)| *o)
}

/// OHLCV bar; `time` is the bar open in UNIX seconds (UTC).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Bar {
    pub time: i64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
}

fn num(s: &str) -> Result<f64> {
    s.parse().with_context(|| format!("invalid number {s:?}"))
}

/// One row of `GET /api/v3/klines`.
type RestKline = (
    i64,
    String,
    String,
    String,
    String,
    String,
    i64,
    String,
    u64,
    String,
    String,
    String,
);

pub fn parse_rest_klines(body: &str) -> Result<Vec<Bar>> {
    let rows: Vec<RestKline> = serde_json::from_str(body).context("klines body")?;
    rows.into_iter()
        .map(|(t, o, h, l, c, v, ..)| {
            Ok(Bar {
                time: t / 1000,
                open: num(&o)?,
                high: num(&h)?,
                low: num(&l)?,
                close: num(&c)?,
                volume: num(&v)?,
            })
        })
        .collect()
}

#[derive(Deserialize)]
struct Combined {
    data: Event,
}

#[derive(Deserialize)]
struct Event {
    #[serde(rename = "s")]
    symbol: String,
    k: WsKline,
}

#[derive(Deserialize)]
struct WsKline {
    t: i64,
    i: String,
    o: String,
    h: String,
    l: String,
    c: String,
    v: String,
    x: bool,
}

/// A live kline update from the combined stream.
#[derive(Debug, PartialEq)]
pub struct LiveKline {
    pub symbol: String,
    pub interval: &'static str,
    pub bar: Bar,
    pub closed: bool,
}

pub fn parse_ws(text: &str) -> Result<LiveKline> {
    let Combined { data } = serde_json::from_str(text).context("ws event")?;
    let k = data.k;
    let interval = to_ours(&k.i).with_context(|| format!("unknown interval {}", k.i))?;
    Ok(LiveKline {
        symbol: data.symbol,
        interval,
        closed: k.x,
        bar: Bar {
            time: k.t / 1000,
            open: num(&k.o)?,
            high: num(&k.h)?,
            low: num(&k.l)?,
            close: num(&k.c)?,
            volume: num(&k.v)?,
        },
    })
}

/// Combined-stream URL for every symbol × interval.
pub fn stream_url(base: &str, symbols: &[String]) -> String {
    let streams: Vec<String> = symbols
        .iter()
        .flat_map(|s| {
            let s = s.to_lowercase();
            INTERVALS.iter().map(move |(_, b)| format!("{s}@kline_{b}"))
        })
        .collect();
    format!("{base}/stream?streams={}", streams.join("/"))
}

/// Number of decimals implied by a tick size such as `"0.01000000"`.
pub fn precision_from_tick(tick: &str) -> u8 {
    tick.split_once('.').map_or(0, |(_, frac)| {
        u8::try_from(frac.trim_end_matches('0').len()).unwrap_or(8)
    })
}

#[derive(Debug, Clone)]
pub struct SymbolMeta {
    pub symbol: String,
    pub base: String,
    pub quote: String,
    pub precision: u8,
}

pub struct Rest {
    http: reqwest::Client,
    base: String,
}

impl Rest {
    pub fn new(base: &str) -> Result<Self> {
        Ok(Self {
            // Honors HTTPS_PROXY / NO_PROXY from the environment.
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(20))
                .user_agent("charting-ingest/0.0")
                .build()?,
            base: base.trim_end_matches('/').to_owned(),
        })
    }

    async fn get(&self, path_and_query: &str) -> Result<String> {
        let url = format!("{}{path_and_query}", self.base);
        for attempt in 0..5u32 {
            let res = self.http.get(&url).send().await;
            match res {
                Ok(r) if r.status().is_success() => return Ok(r.text().await?),
                Ok(r) if r.status().as_u16() == 429 || r.status().as_u16() == 418 => {
                    let wait = r
                        .headers()
                        .get("retry-after")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(30);
                    tracing::warn!(wait, "binance rate limit; backing off");
                    tokio::time::sleep(Duration::from_secs(wait)).await;
                }
                Ok(r) => bail!(
                    "GET {url} -> {}: {}",
                    r.status(),
                    r.text().await.unwrap_or_default()
                ),
                Err(e) if attempt < 4 => {
                    tracing::warn!(error = %e, attempt, "request failed; retrying");
                    tokio::time::sleep(Duration::from_secs(2u64.pow(attempt))).await;
                }
                Err(e) => return Err(e.into()),
            }
        }
        bail!("GET {url}: retries exhausted")
    }

    pub async fn klines(&self, symbol: &str, interval: &str, start_ms: i64) -> Result<Vec<Bar>> {
        let body = self
            .get(&format!(
                "/api/v3/klines?symbol={symbol}&interval={interval}&startTime={start_ms}&limit=1000"
            ))
            .await?;
        parse_rest_klines(&body)
    }

    pub async fn exchange_info(&self, symbols: &[String]) -> Result<Vec<SymbolMeta>> {
        #[derive(Deserialize)]
        struct Info {
            symbols: Vec<Sym>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Sym {
            symbol: String,
            base_asset: String,
            quote_asset: String,
            filters: Vec<serde_json::Value>,
        }
        let list = serde_json::to_string(symbols)?;
        let body = self
            .get(&format!(
                "/api/v3/exchangeInfo?symbols={}",
                url::form_urlencoded::byte_serialize(list.as_bytes()).collect::<String>()
            ))
            .await?;
        let info: Info = serde_json::from_str(&body).context("exchangeInfo body")?;
        Ok(info
            .symbols
            .into_iter()
            .map(|s| {
                let tick = s
                    .filters
                    .iter()
                    .find(|f| f["filterType"] == "PRICE_FILTER")
                    .and_then(|f| f["tickSize"].as_str())
                    .unwrap_or("0.01");
                SymbolMeta {
                    precision: precision_from_tick(tick),
                    symbol: s.symbol,
                    base: s.base_asset,
                    quote: s.quote_asset,
                }
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rest_rows() {
        let body = r#"[[1795943400000,"58730.77","58765.61","58720.27","58765.60","9.57686",1795943459999,"562475.66",2772,"8.63","507019.70","0"]]"#;
        let bars = parse_rest_klines(body).unwrap();
        assert_eq!(
            bars,
            vec![Bar {
                time: 1_795_943_400,
                open: 58730.77,
                high: 58765.61,
                low: 58720.27,
                close: 58765.60,
                volume: 9.57686
            }]
        );
    }

    #[test]
    fn parses_ws_event_and_maps_interval() {
        let text = r#"{"stream":"btcusdt@kline_1d","data":{"e":"kline","E":1,"s":"BTCUSDT","k":{"t":1795910400000,"T":1795996799999,"s":"BTCUSDT","i":"1d","o":"1","h":"3","l":"0.5","c":"2","v":"10","x":false}}}"#;
        let k = parse_ws(text).unwrap();
        assert_eq!(k.symbol, "BTCUSDT");
        assert_eq!(k.interval, "1D");
        assert!(!k.closed);
        assert_eq!(k.bar.time, 1_795_910_400);
        assert!((k.bar.volume - 10.0).abs() < f64::EPSILON);
    }

    #[test]
    fn builds_stream_url_for_all_intervals() {
        let url = stream_url("wss://x", &["BTCUSDT".into()]);
        assert!(url.starts_with("wss://x/stream?streams=btcusdt@kline_1m/"));
        assert!(url.ends_with("btcusdt@kline_1M"));
        assert_eq!(url.matches("@kline_").count(), INTERVALS.len());
    }

    #[test]
    fn precision_from_tick_size() {
        assert_eq!(precision_from_tick("0.01000000"), 2);
        assert_eq!(precision_from_tick("0.00001000"), 5);
        assert_eq!(precision_from_tick("1.00000000"), 0);
    }
}
