//! Binance public market-data API: interval mapping, payload parsing, REST client.

use std::time::Duration;

use tokio::sync::Semaphore;

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

/// (our interval, Binance interval) of the streams ingest subscribes to. Every other
/// interval is aggregated from these server-side (`aggregate.rs`), so clients never
/// aggregate live bars themselves.
pub const INTERVALS: &[(&str, &str)] = &[("1m", "1m"), ("1D", "1d")];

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

impl Bar {
    /// Some venues send bars that contradict themselves. `LBank` spot opens a bar at the last
    /// close, though nothing traded there: the open moves into the traded range, never the
    /// other way round, since a wick that did not happen would fire alerts and stops. Yahoo's
    /// daily forex closes can lie outside the range: a close is a price, so the range grows.
    #[must_use]
    pub fn consistent(self) -> Self {
        let high = self.high.max(self.close).max(self.low);
        let low = self.low.min(self.close);
        Self {
            high,
            low,
            open: self.open.max(low).min(high),
            ..self
        }
    }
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

#[derive(Deserialize)]
struct CombinedTrade {
    data: AggTrade,
}

#[derive(Deserialize)]
struct AggTrade {
    #[serde(rename = "s")]
    symbol: String,
    p: String,
    q: String,
    /// Trade time (ms).
    #[serde(rename = "T")]
    time: i64,
}

/// An `@aggTrade` event: (symbol, price, quantity, trade time in ms).
pub fn parse_agg_trade(text: &str) -> Result<(String, f64, f64, i64)> {
    let CombinedTrade { data } = serde_json::from_str(text).context("aggTrade event")?;
    Ok((data.symbol, num(&data.p)?, num(&data.q)?, data.time))
}

/// Aggregate-trade stream names.
pub fn agg_trade_streams(symbols: &[String]) -> Vec<String> {
    symbols
        .iter()
        .map(|s| format!("{}@aggTrade", s.to_lowercase()))
        .collect()
}

/// Kline stream names for every symbol × [`INTERVALS`].
pub fn kline_streams(symbols: &[String]) -> Vec<String> {
    symbols
        .iter()
        .flat_map(|s| {
            let s = s.to_lowercase();
            INTERVALS.iter().map(move |(_, b)| format!("{s}@kline_{b}"))
        })
        .collect()
}

/// Combined-stream URL.
pub fn stream_url(base: &str, streams: &[String]) -> String {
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
    /// Our symbol: base + quote, upper case (`BTCUSDT`).
    pub symbol: String,
    /// The venue's own spelling (`BTCUSDT`, `btc_usdt`, `BTC-USDT`).
    pub native: String,
    pub base: String,
    pub quote: String,
    pub precision: u8,
    /// Display name. Empty means ingest generates `BASE / QUOTE`.
    pub name: String,
    /// Listing exchange. Empty means the venue's own exchange prefix.
    pub exchange: String,
    /// `market.symbols.asset_class`. Empty means the venue default.
    pub asset_class: String,
    /// IANA session zone. Empty means the venue default.
    pub timezone: String,
    /// Base units per traded unit on the trade stream (OKX swaps trade contracts), else 1.
    pub contract: f64,
}

impl SymbolMeta {
    /// A crypto pair whose name, exchange, class and timezone come from the venue.
    #[must_use]
    pub fn crypto(
        symbol: String,
        native: String,
        base: String,
        quote: String,
        precision: u8,
    ) -> Self {
        Self {
            symbol,
            native,
            base,
            quote,
            precision,
            name: String::new(),
            exchange: String::new(),
            asset_class: String::new(),
            timezone: String::new(),
            contract: 1.0,
        }
    }
}

pub struct Rest {
    http: reqwest::Client,
    base: String,
    /// Caps concurrent requests across every backfill task.
    permits: Semaphore,
    /// Minimum spacing between requests (venues with per-second limits), and when the
    /// next one may start.
    pace: Duration,
    next_slot: tokio::sync::Mutex<tokio::time::Instant>,
    /// Files that kept answering an empty 200, and when: not asked for again for a while,
    /// because their retries hold up everything else on this client.
    empty: std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>,
}

const EMPTY_TTL: Duration = Duration::from_secs(3600);

/// Binance allows 6000 request weight per minute per IP; slow down well before it.
const WEIGHT_SOFT_LIMIT: u64 = 4000;

impl Rest {
    pub fn new(base: &str) -> Result<Self> {
        Ok(Self {
            // Honors HTTPS_PROXY / NO_PROXY from the environment.
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(20))
                .user_agent("charting-ingest/0.0")
                .build()?,
            base: base.trim_end_matches('/').to_owned(),
            permits: Semaphore::new(12),
            pace: Duration::ZERO,
            next_slot: tokio::sync::Mutex::new(tokio::time::Instant::now()),
            empty: std::sync::Mutex::default(),
        })
    }

    /// At most one request per `pace` (e.g. 100 ms = 10 requests/s).
    #[must_use]
    pub fn paced(mut self, pace: Duration) -> Self {
        self.pace = pace;
        self
    }

    async fn wait_turn(&self) {
        if self.pace.is_zero() {
            return;
        }
        let at = {
            let mut next = self.next_slot.lock().await;
            let now = tokio::time::Instant::now();
            let at = (*next).max(now);
            *next = at + self.pace;
            at
        };
        tokio::time::sleep_until(at).await;
    }

    /// `GET` a path on the base URL, or an absolute `https://` URL (a venue whose
    /// endpoints span hosts).
    pub async fn get(&self, path_and_query: &str) -> Result<String> {
        self.request(path_and_query, None).await
    }

    /// `GET` a binary body. `Ok(None)` is a missing file: HTTP 404, or an empty 200
    /// after retries (Dukascopy omits hours that have not been published, and some
    /// unpublished hours answer 200 with zero bytes instead of 404).
    pub async fn get_bytes(&self, path_and_query: &str) -> Result<Option<Vec<u8>>> {
        let url = if path_and_query.starts_with("https://") || path_and_query.starts_with("http://")
        {
            path_and_query.to_owned()
        } else {
            format!("{}{path_and_query}", self.base)
        };
        if let Ok(mut empty) = self.empty.lock() {
            empty.retain(|_, at| at.elapsed() < EMPTY_TTL);
            if empty.contains_key(&url) {
                return Ok(None);
            }
        }
        let _permit = self.permits.acquire().await?;
        for attempt in 0..5u32 {
            self.wait_turn().await;
            match self.http.get(&url).send().await {
                Ok(r) if r.status().is_success() => {
                    let bytes = r.bytes().await?.to_vec();
                    // Dukascopy sometimes answers 200 with an HTML or JSON error page.
                    // Those are not LZMA (`0x5d` properties); retry instead of decoding them.
                    match lzma_or_missing(&bytes) {
                        Ok(true) => return Ok(Some(bytes)),
                        other if attempt < 4 => {
                            tracing::warn!(
                                attempt,
                                len = bytes.len(),
                                empty = matches!(other, Ok(false)),
                                "non-lzma body; retrying"
                            );
                            tokio::time::sleep(Duration::from_secs(2u64.pow(attempt))).await;
                        }
                        Ok(false) => {
                            tracing::warn!(url = %url, "empty body; treating as unpublished");
                            if let Ok(mut empty) = self.empty.lock() {
                                empty.insert(url, std::time::Instant::now());
                            }
                            return Ok(None);
                        }
                        Err(_) => bail!(
                            "GET {url}: expected an LZMA body, got {} bytes",
                            bytes.len()
                        ),
                    }
                }
                Ok(r) if r.status().as_u16() == 404 => return Ok(None),
                Ok(r) if r.status().as_u16() == 429 || r.status().as_u16() == 418 => {
                    let wait = r
                        .headers()
                        .get("retry-after")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(30);
                    tracing::warn!(wait, host = %self.base, "rate limited; backing off");
                    tokio::time::sleep(Duration::from_secs(wait)).await;
                }
                Ok(r) if r.status().is_server_error() && attempt < 4 => {
                    tracing::warn!(status = %r.status(), attempt, "server error; retrying");
                    tokio::time::sleep(Duration::from_secs(2u64.pow(attempt))).await;
                }
                Ok(r) => bail!("GET {url} -> {}", r.status()),
                Err(e) if attempt < 4 => {
                    tracing::warn!(error = %e, attempt, "request failed; retrying");
                    tokio::time::sleep(Duration::from_secs(2u64.pow(attempt))).await;
                }
                Err(e) => return Err(e.into()),
            }
        }
        bail!("GET {url}: retries exhausted")
    }

    /// `POST` a JSON body (`LBank`'s V3 API: market data is POST and wants an `ex-timestamp`
    /// header in nanoseconds).
    pub async fn post_json(&self, path: &str, body: &str) -> Result<String> {
        self.request(path, Some(body)).await
    }

    async fn request(&self, path_and_query: &str, body: Option<&str>) -> Result<String> {
        let url = if path_and_query.starts_with("https://") {
            path_and_query.to_owned()
        } else {
            format!("{}{path_and_query}", self.base)
        };
        let method = if body.is_some() { "POST" } else { "GET" };
        let _permit = self.permits.acquire().await?;
        for attempt in 0..5u32 {
            self.wait_turn().await;
            let req = match body {
                Some(b) => {
                    let ns = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map_or(0, |d| d.as_nanos());
                    self.http
                        .post(&url)
                        .header("content-type", "application/json")
                        .header("ex-timestamp", ns.to_string())
                        .body(b.to_owned())
                }
                None => self.http.get(&url),
            };
            let res = req.send().await;
            match res {
                Ok(r) if r.status().is_success() => {
                    let used = r
                        .headers()
                        .get("x-mbx-used-weight-1m")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(0);
                    let body = match r.text().await {
                        Ok(body) => body,
                        // Cut off mid-body: as transient as a failed connection.
                        Err(e) if attempt < 4 => {
                            tracing::warn!(error = %e, attempt, "response cut off; retrying");
                            tokio::time::sleep(Duration::from_secs(2u64.pow(attempt))).await;
                            continue;
                        }
                        Err(e) => return Err(e.into()),
                    };
                    if used > WEIGHT_SOFT_LIMIT {
                        // The window is a calendar minute: wait for the next one.
                        let secs = 61
                            - (std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .map_or(0, |d| d.as_secs())
                                % 60);
                        tracing::info!(used, secs, "request weight high; pausing");
                        tokio::time::sleep(Duration::from_secs(secs)).await;
                    }
                    return Ok(body);
                }
                Ok(r) if r.status().as_u16() == 429 || r.status().as_u16() == 418 => {
                    let wait = r
                        .headers()
                        .get("retry-after")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(30);
                    tracing::warn!(wait, host = %self.base, "rate limited; backing off");
                    tokio::time::sleep(Duration::from_secs(wait)).await;
                }
                Ok(r) => bail!(
                    "{method} {url} -> {}: {}",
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
        bail!("{method} {url}: retries exhausted")
    }

    pub async fn klines(&self, symbol: &str, interval: &str, start_ms: i64) -> Result<Vec<Bar>> {
        let body = self
            .get(&format!(
                "/api/v3/klines?symbol={symbol}&interval={interval}&startTime={start_ms}&limit=1000"
            ))
            .await?;
        parse_rest_klines(&body)
    }

    /// Every eligible USDT spot pair (`universe::parse_exchange_info`).
    pub async fn universe(&self) -> Result<Vec<SymbolMeta>> {
        let body = self
            .get("/api/v3/exchangeInfo?permissions=SPOT&symbolStatus=TRADING&showPermissionSets=false")
            .await?;
        crate::universe::parse_exchange_info(&body)
    }

    /// 24h statistics for every symbol (weight 80).
    pub async fn tickers_24h(&self) -> Result<Vec<(String, crate::universe::Stats)>> {
        crate::universe::parse_tickers(&self.get("/api/v3/ticker/24hr").await?)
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
                SymbolMeta::crypto(
                    s.symbol.clone(),
                    s.symbol,
                    s.base_asset,
                    s.quote_asset,
                    precision_from_tick(tick),
                )
            })
            .collect())
    }
}

/// Successful Dukascopy bodies are LZMA (`0x5d`). An empty 200 is an unpublished
/// file. Anything else is an HTML or JSON error page.
fn lzma_or_missing(bytes: &[u8]) -> Result<bool> {
    if bytes.first() == Some(&0x5d) {
        Ok(true)
    } else if bytes.is_empty() {
        Ok(false)
    } else {
        bail!("non-lzma body")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contradicting_bars_are_made_consistent_without_inventing_wicks() {
        let bar = |open, high, low, close| Bar {
            time: 0,
            open,
            high,
            low,
            close,
            volume: 1.0,
        };
        // Opened at the last close (9), though all trades were between 10 and 12.
        assert_eq!(
            bar(9.0, 12.0, 10.0, 11.0).consistent(),
            bar(10.0, 12.0, 10.0, 11.0)
        );
        assert_eq!(
            bar(10.0, 12.0, 10.0, 13.0).consistent(),
            bar(10.0, 13.0, 10.0, 13.0)
        );
        let fine = bar(10.0, 12.0, 9.0, 11.0);
        assert_eq!(fine.consistent(), fine);
    }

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
    fn builds_stream_url_for_native_intervals() {
        let url = stream_url(
            "wss://x",
            &kline_streams(&["BTCUSDT".into(), "ETHUSDT".into()]),
        );
        assert_eq!(
            url,
            "wss://x/stream?streams=btcusdt@kline_1m/btcusdt@kline_1d/ethusdt@kline_1m/ethusdt@kline_1d"
        );
    }

    #[test]
    fn precision_from_tick_size() {
        assert_eq!(precision_from_tick("0.01000000"), 2);
        assert_eq!(precision_from_tick("0.00001000"), 5);
        assert_eq!(precision_from_tick("1.00000000"), 0);
    }

    #[test]
    fn lzma_or_missing_accepts_lzma_properties() {
        assert!(lzma_or_missing(&[0x5d, 0x00]).unwrap());
    }

    #[test]
    fn lzma_or_missing_treats_empty_body_as_unpublished() {
        assert!(!lzma_or_missing(&[]).unwrap());
    }

    #[test]
    fn lzma_or_missing_rejects_html_error_page() {
        assert!(lzma_or_missing(b"<html>503</html>").is_err());
    }
}
