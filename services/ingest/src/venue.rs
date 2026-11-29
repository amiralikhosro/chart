//! Exchanges ingest can track. Each venue maps the same four needs onto its public API:
//! the tradable USDT universe, 24h statistics, kline history (paged forward from a start
//! time) and live 1m + 1D klines over a WebSocket.
//!
//! Venue quirks worth knowing:
//! - `LBank`'s daily bars and stream timestamps are in UTC+8 (its trading day); its stream
//!   has no "closed" flag, so closes are inferred when the next bar starts (see live.rs).
//! - Bybit and OKX page klines newest-first inside a window; history is walked window by
//!   window so gaps in illiquid markets never end a backfill early.

use anyhow::{Context, Result, bail};
use serde_json::Value;

use crate::aggregate::days_from_civil;
use crate::binance::{self, Bar, Rest, SymbolMeta, precision_from_tick};
use crate::store::Table;
use crate::universe::{self, QUOTE, Stats};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Venue {
    Binance,
    Lbank,
    Bybit,
    Okx,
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
    /// Send this text back (protocol ping).
    Reply(String),
    Other,
}

pub const ALL: [Venue; 4] = [Venue::Binance, Venue::Lbank, Venue::Bybit, Venue::Okx];

fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.parse().ok(),
        _ => None,
    }
}

fn int(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n.as_i64(),
        Value::String(s) => s.parse().ok(),
        _ => None,
    }
}

/// `2026-11-29T21:26:00.000` in UTC+8 → UNIX seconds.
#[allow(clippy::many_single_char_names)]
fn utc8(s: &str) -> Option<i64> {
    let (date, time) = s.split_once('T')?;
    let mut d = date.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, day) = (d.next()??, d.next()??, d.next()??);
    let mut t = time.split(':');
    let (hh, mm) = (
        t.next()?.parse::<i64>().ok()?,
        t.next()?.parse::<i64>().ok()?,
    );
    let ss = t
        .next()
        .and_then(|x| x.split('.').next()?.parse::<i64>().ok())
        .unwrap_or(0);
    let days = days_from_civil(y, u32::try_from(m).ok()?, u32::try_from(day).ok()?);
    Some(days * 86_400 + hh * 3600 + mm * 60 + ss - 8 * 3600)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

fn meta(base: &str, native: String, precision: u8) -> SymbolMeta {
    let base = base.to_uppercase();
    SymbolMeta {
        symbol: format!("{base}{QUOTE}"),
        native,
        base,
        quote: QUOTE.into(),
        precision,
    }
}

impl Venue {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s.trim().to_ascii_lowercase().as_str() {
            "binance" => Self::Binance,
            "lbank" => Self::Lbank,
            "bybit" => Self::Bybit,
            "okx" => Self::Okx,
            _ => return None,
        })
    }

    /// Exchange prefix of tickers (`LBANK:BTCUSDT`).
    pub fn exchange(self) -> &'static str {
        match self {
            Self::Binance => "BINANCE",
            Self::Lbank => "LBANK",
            Self::Bybit => "BYBIT",
            Self::Okx => "OKX",
        }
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
            Self::Lbank => env("LBANK_REST_URL", "https://api.lbkex.com"),
            Self::Bybit => env("BYBIT_REST_URL", "https://api.bybit.com"),
            Self::Okx => env("OKX_REST_URL", "https://www.okx.com"),
        }
    }

    fn ws_base(self) -> String {
        let env = |k: &str, d: &str| std::env::var(k).unwrap_or_else(|_| d.to_owned());
        match self {
            Self::Binance => env("BINANCE_WS_URL", "wss://data-stream.binance.vision"),
            Self::Lbank => env("LBANK_WS_URL", "wss://www.lbkex.net/ws/V2/"),
            Self::Bybit => env("BYBIT_WS_URL", "wss://stream.bybit.com/v5/public/spot"),
            Self::Okx => env("OKX_WS_URL", "wss://ws.okx.com/ws/v5/business"),
        }
    }

    /// Request spacing that keeps backfill inside the venue's public rate limits
    /// (Binance is paced by its request-weight header instead).
    pub fn pace(self) -> std::time::Duration {
        std::time::Duration::from_millis(match self {
            Self::Binance => 0,
            Self::Lbank => 80, // 200 requests / 10 s
            Self::Bybit => 60, // 600 requests / 5 s per IP, kept well below
            Self::Okx => 120,  // history candles: 20 requests / 2 s
        })
    }

    /// Default universe size and top-tier size (deeper 1m history).
    pub fn default_sizes(self) -> (usize, usize) {
        if self == Self::Binance {
            (300, 50)
        } else {
            (100, 20)
        }
    }

    /// Symbols per WebSocket connection.
    pub fn group_size(self) -> usize {
        match self {
            Self::Binance | Self::Okx => 100,
            Self::Lbank | Self::Bybit => 50,
        }
    }

    // ------------------------------------------------------------------ REST

    pub async fn universe(self, rest: &Rest) -> Result<Vec<SymbolMeta>> {
        Ok(match self {
            Self::Binance => rest.universe().await?,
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
                        Some(meta(base, native.to_owned(), prec))
                    })
                    .filter(|m| universe::eligible_base(&m.base))
                    .collect()
            }
            Self::Bybit => {
                let v: Value = serde_json::from_str(
                    &rest
                        .get("/v5/market/instruments-info?category=spot&limit=1000")
                        .await?,
                )?;
                v["result"]["list"]
                    .as_array()
                    .context("bybit instruments")?
                    .iter()
                    .filter(|i| i["status"] == "Trading" && i["quoteCoin"] == QUOTE)
                    .filter_map(|i| {
                        let tick = i["priceFilter"]["tickSize"].as_str().unwrap_or("0.01");
                        Some(meta(
                            i["baseCoin"].as_str()?,
                            i["symbol"].as_str()?.to_owned(),
                            precision_from_tick(tick),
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
                        ))
                    })
                    .filter(|m| universe::eligible_base(&m.base))
                    .collect()
            }
        })
    }

    /// 24h statistics keyed by our symbol (`BTCUSDT`).
    pub async fn tickers(self, rest: &Rest) -> Result<Vec<(String, Stats)>> {
        if self == Self::Binance {
            return rest.tickers_24h().await;
        }
        let (path, list) = match self {
            Self::Lbank => ("/v2/ticker/24hr.do?symbol=all", "/data"),
            Self::Bybit => ("/v5/market/tickers?category=spot", "/result/list"),
            _ => ("/api/v5/market/tickers?instType=SPOT", "/data"),
        };
        let v: Value = serde_json::from_str(&rest.get(path).await?)?;
        let rows = v
            .pointer(list)
            .and_then(Value::as_array)
            .context("tickers")?;
        Ok(rows.iter().filter_map(|r| self.ticker_row(r)).collect())
    }

    fn ticker_row(self, r: &Value) -> Option<(String, Stats)> {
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
            Self::Bybit => Some((
                r["symbol"].as_str()?.to_owned(),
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
            Self::Binance => None,
        }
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
            Self::Bybit => {
                let end = start_ms + 1000 * step - 1;
                let iv = if minute { "1" } else { "D" };
                let body = rest
                    .get(&format!(
                        "/v5/market/kline?category=spot&symbol={native}&interval={iv}&start={start_ms}&end={end}&limit=1000"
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
            Self::Okx => {
                let end = start_ms + 100 * step;
                let bar = if minute { "1m" } else { "1Dutc" };
                let body = rest
                    .get(&format!("/api/v5/market/history-candles?instId={native}&bar={bar}&after={end}&limit=100"))
                    .await?;
                let v: Value = serde_json::from_str(&body)?;
                if v["code"] != "0" {
                    bail!("okx candles: {}", v["msg"]);
                }
                let mut bars = rows(&v["data"], okx_bar)?;
                bars.retain(|b| b.time * 1000 >= start_ms);
                bars.reverse();
                Ok((bars, (end < now_ms()).then_some(end)))
            }
        }
    }

    // ------------------------------------------------------------------ WebSocket

    /// URL to connect to (Binance subscribes through the URL itself).
    pub fn ws_url(self, natives: &[String]) -> String {
        match self {
            Self::Binance => binance::stream_url(&self.ws_base(), &binance::kline_streams(natives)),
            _ => self.ws_base(),
        }
    }

    /// Subscription messages to send after connecting.
    pub fn subscribe_messages(self, natives: &[String]) -> Vec<String> {
        match self {
            Self::Binance => Vec::new(),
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
        }
    }

    /// Client keepalive to send every ~20 s, if the venue wants one.
    pub fn heartbeat(self) -> Option<&'static str> {
        match self {
            Self::Bybit => Some(r#"{"op":"ping"}"#),
            Self::Okx => Some("ping"),
            Self::Binance | Self::Lbank => None,
        }
    }

    pub fn parse_ws(self, text: &str) -> WsMsg {
        if self == Self::Binance {
            return binance::parse_ws(text).map_or(WsMsg::Other, |k| WsMsg::Kline {
                native: k.symbol,
                interval: k.interval,
                bar: k.bar,
                closed: k.closed,
            });
        }
        let Ok(v) = serde_json::from_str::<Value>(text) else {
            return WsMsg::Other;
        };
        self.parse_value(&v).unwrap_or(WsMsg::Other)
    }

    fn parse_value(self, v: &Value) -> Option<WsMsg> {
        match self {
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
                    bar: okx_bar(row)?,
                    closed: row[8] == "1",
                })
            }
            Self::Binance => None,
        }
    }
}

fn okx_bar(r: &Value) -> Option<Bar> {
    Some(Bar {
        time: int(&r[0])? / 1000,
        open: num(&r[1])?,
        high: num(&r[2])?,
        low: num(&r[3])?,
        close: num(&r[4])?,
        volume: num(&r[5])?,
    })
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
        let by = Venue::Bybit.subscribe_messages(&natives);
        assert_eq!(by.len(), 3);
        assert_eq!(by[0].matches("kline.").count(), 10);
        assert_eq!(Venue::Lbank.subscribe_messages(&natives[..1]).len(), 2);
        assert_eq!(Venue::Okx.subscribe_messages(&natives).len(), 1);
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
    }
}
