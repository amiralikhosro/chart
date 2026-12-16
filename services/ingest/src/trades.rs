//! Trade-only connections for venues whose trades are not on their kline socket: OKX (another
//! endpoint), Coinbase and Kraken (klines are polled over REST) and `LBank` spot (its klines
//! carry no "closed" flag, so trades must not move the 1m bar). They build 1s bars and
//! nothing else; 1m/1D stay with the kline group.

use std::collections::HashMap;
use std::time::Duration;

use anyhow::Result;
use futures_util::{SinkExt, StreamExt};
use redis::aio::ConnectionManager;
use serde_json::Value;
use sqlx::PgPool;
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::Message;

use crate::live::{FLUSH_EVERY, HEARTBEAT_EVERY, PUBLISH_EVERY};
use crate::seconds::Seconds;
use crate::venue::{Trade, Venue, WsMsg, int, num, utc_ms, utc8_ms};
use crate::{Instrument, proxy};

/// A connection that lived this long was healthy: reconnect quickly.
const HEALTHY: Duration = Duration::from_secs(60);

impl Venue {
    /// Trades come over their own connection (a [`TradeFeed`]).
    pub fn separate_trades(self) -> bool {
        matches!(
            self,
            Self::Lbank | Self::Okx | Self::OkxPerp | Self::Coinbase | Self::Kraken
        )
    }

    /// Symbols per trade connection.
    pub fn trade_group_size(self) -> usize {
        if self == Self::Lbank { 50 } else { 100 }
    }

    fn trade_url(self) -> String {
        let env = |k: &str, d: &str| std::env::var(k).unwrap_or_else(|_| d.to_owned());
        match self {
            Self::Okx | Self::OkxPerp => env("OKX_TRADES_WS_URL", "wss://ws.okx.com/ws/v5/public"),
            Self::Coinbase => env("COINBASE_WS_URL", "wss://ws-feed.exchange.coinbase.com"),
            Self::Kraken => env("KRAKEN_WS_URL", "wss://ws.kraken.com/v2"),
            _ => self.ws_base(),
        }
    }

    /// The symbol's spelling on the trade stream. Kraken's v2 socket wants `BTC/USD` where
    /// REST says `XBTUSD`.
    fn trade_native(self, native: &str) -> String {
        if self != Self::Kraken {
            return native.to_owned();
        }
        let base = native.strip_suffix("USD").unwrap_or(native);
        let base = match base.trim_end_matches('-') {
            "XBT" => "BTC",
            "XDG" => "DOGE",
            other => other,
        };
        format!("{base}/USD")
    }

    fn trade_subscriptions(self, names: &[String]) -> Vec<String> {
        if self == Self::Lbank {
            return names
                .iter()
                .map(|p| format!(r#"{{"action":"subscribe","subscribe":"trade","pair":"{p}"}}"#))
                .collect();
        }
        names
            .chunks(25)
            .map(|c| {
                let quoted = || {
                    c.iter()
                        .map(|s| format!("\"{s}\""))
                        .collect::<Vec<_>>()
                        .join(",")
                };
                match self {
                    Self::Coinbase => format!(
                        r#"{{"type":"subscribe","channels":["matches"],"product_ids":[{}]}}"#,
                        quoted()
                    ),
                    Self::Kraken => format!(
                        r#"{{"method":"subscribe","params":{{"channel":"trade","snapshot":false,"symbol":[{}]}}}}"#,
                        quoted()
                    ),
                    _ => {
                        let args: Vec<String> = c
                            .iter()
                            .map(|s| format!(r#"{{"channel":"trades","instId":"{s}"}}"#))
                            .collect();
                        format!(r#"{{"op":"subscribe","args":[{}]}}"#, args.join(","))
                    }
                }
            })
            .collect()
    }

    fn parse_trades(self, text: &str) -> WsMsg {
        serde_json::from_str::<Value>(text)
            .ok()
            .and_then(|v| match self {
                Self::Lbank => lbank_trade(&v),
                Self::Coinbase => coinbase_trade(&v),
                Self::Kraken => kraken_trades(&v),
                _ => okx_trades(&v),
            })
            .unwrap_or(WsMsg::Other)
    }
}

fn lbank_trade(v: &Value) -> Option<WsMsg> {
    if v["action"] == "ping" {
        let id = v["ping"].as_str().unwrap_or_default();
        return Some(WsMsg::Reply(format!(
            r#"{{"action":"pong","pong":"{id}"}}"#
        )));
    }
    if v["type"] != "trade" {
        return None;
    }
    let t = &v["trade"];
    Some(WsMsg::Trades {
        native: v["pair"].as_str()?.to_owned(),
        trades: vec![Trade {
            price: num(&t["price"])?,
            qty: num(&t["volume"])?,
            time_ms: utc8_ms(t["TS"].as_str()?)?,
        }],
    })
}

/// `last_match` (sent on subscribe) is an old trade and is left out.
fn coinbase_trade(v: &Value) -> Option<WsMsg> {
    if v["type"] != "match" {
        return None;
    }
    Some(WsMsg::Trades {
        native: v["product_id"].as_str()?.to_owned(),
        trades: vec![Trade {
            price: num(&v["price"])?,
            qty: num(&v["size"])?,
            time_ms: utc_ms(v["time"].as_str()?)?,
        }],
    })
}

fn kraken_trades(v: &Value) -> Option<WsMsg> {
    if v["channel"] != "trade" || v["type"] != "update" {
        return None;
    }
    let rows = v["data"].as_array()?;
    // One message carries the trades of one symbol.
    let native = rows.first()?["symbol"].as_str()?.to_owned();
    let trades = rows
        .iter()
        .filter(|t| t["symbol"] == native.as_str())
        .filter_map(|t| {
            Some(Trade {
                price: num(&t["price"])?,
                qty: num(&t["qty"])?,
                time_ms: utc_ms(t["timestamp"].as_str()?)?,
            })
        })
        .collect();
    Some(WsMsg::Trades { native, trades })
}

fn okx_trades(v: &Value) -> Option<WsMsg> {
    if v["arg"]["channel"] != "trades" {
        return None;
    }
    let trades = v["data"]
        .as_array()?
        .iter()
        .filter_map(|t| {
            Some(Trade {
                price: num(&t["px"])?,
                qty: num(&t["sz"])?,
                time_ms: int(&t["ts"])?,
            })
        })
        .collect();
    Some(WsMsg::Trades {
        native: v["arg"]["instId"].as_str()?.to_owned(),
        trades,
    })
}

/// One trade connection and the 1s bars it builds.
pub struct TradeFeed {
    name: String,
    venue: Venue,
    pool: PgPool,
    redis: ConnectionManager,
    /// Instrument id and contract size by the stream's symbol spelling.
    by_name: HashMap<String, (i32, f64)>,
    tickers: HashMap<i32, String>,
    seconds: Seconds,
}

impl TradeFeed {
    pub fn new(
        name: String,
        venue: Venue,
        pool: PgPool,
        redis: ConnectionManager,
        instruments: &[Instrument],
    ) -> Self {
        Self {
            name,
            venue,
            pool,
            redis,
            by_name: instruments
                .iter()
                .map(|i| (venue.trade_native(&i.native), (i.id, i.contract)))
                .collect(),
            tickers: instruments
                .iter()
                .map(|i| (i.id, i.ticker.clone()))
                .collect(),
            seconds: Seconds::default(),
        }
    }

    pub async fn run(mut self) {
        let names: Vec<String> = self.by_name.keys().cloned().collect();
        let subscribe = self.venue.trade_subscriptions(&names);
        let url = self.venue.trade_url();
        let mut backoff = Duration::from_secs(1);
        loop {
            let started = Instant::now();
            if let Err(e) = self.stream(&url, &subscribe).await {
                tracing::warn!(group = %self.name, error = %e, "trade stream ended");
            }
            // Trades up to the disconnect are real: store them.
            self.seconds.flush(&self.pool, &self.name).await;
            self.seconds.reset();
            if started.elapsed() > HEALTHY {
                backoff = Duration::from_secs(1);
            }
            tokio::time::sleep(backoff).await;
            backoff = (backoff * 2).min(Duration::from_secs(60));
        }
    }

    async fn stream(&mut self, url: &str, subscribe: &[String]) -> Result<()> {
        let mut ws = proxy::connect(url).await?;
        for m in subscribe {
            ws.send(Message::Text(m.clone().into())).await?;
            // Venues cap client messages per second.
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        tracing::info!(group = %self.name, symbols = self.by_name.len(), "trade stream connected");
        let mut flush = tokio::time::interval(FLUSH_EVERY);
        let mut publish = tokio::time::interval(PUBLISH_EVERY);
        publish.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let (mut last_msg, mut last_beat) = (Instant::now(), Instant::now());
        let mut unparsed = 0;
        loop {
            tokio::select! {
                msg = ws.next() => {
                    last_msg = Instant::now();
                    match msg {
                        Some(Ok(Message::Text(text))) => match self.venue.parse_trades(&text) {
                            WsMsg::Trades { native, trades } => self.on_trades(&native, &trades),
                            WsMsg::Reply(reply) => ws.send(Message::Text(reply.into())).await?,
                            _ if unparsed < 5 => {
                                unparsed += 1;
                                tracing::debug!(group = %self.name, msg = %text.chars().take(300).collect::<String>(), "unrecognized message");
                            }
                            _ => {}
                        },
                        Some(Ok(Message::Close(frame))) => anyhow::bail!("closed by server: {frame:?}"),
                        Some(Ok(_)) => {}
                        Some(Err(e)) => return Err(e.into()),
                        None => anyhow::bail!("stream ended"),
                    }
                }
                _ = publish.tick(), if self.seconds.needs_publish() => {
                    self.seconds.publish(&mut self.redis, &self.tickers).await;
                }
                _ = flush.tick() => {
                    let idle = self.venue.idle_timeout();
                    if last_msg.elapsed() > idle {
                        anyhow::bail!("idle for {idle:?}");
                    }
                    if let Some(beat) = self.venue.heartbeat()
                        && last_beat.elapsed() >= HEARTBEAT_EVERY
                    {
                        last_beat = Instant::now();
                        ws.send(Message::Text(beat.into())).await?;
                    }
                    self.seconds.flush(&self.pool, &self.name).await;
                }
            }
        }
    }

    fn on_trades(&mut self, native: &str, trades: &[Trade]) {
        let Some(&(id, contract)) = self.by_name.get(native) else {
            return;
        };
        for t in trades {
            let qty = t.qty * contract;
            self.seconds.apply(id, &Trade { qty, ..*t });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(venue: Venue, text: &str) -> (String, Trade) {
        match venue.parse_trades(text) {
            WsMsg::Trades { native, trades } => (native, trades[0]),
            other => panic!("expected trades, got {other:?}"),
        }
    }

    #[test]
    fn every_venue_parses_its_trades() {
        // 2026-12-16T14:18:45.542Z in each venue's own spelling.
        const MS: i64 = 1_797_430_725_542;
        let t = |price, qty| Trade {
            price,
            qty,
            time_ms: MS,
        };
        assert_eq!(
            one(
                Venue::Lbank,
                r#"{"trade":{"volume":4.0E-5,"amount":1.7,"price":43608.22,"direction":"buy","TS":"2026-12-16T22:18:45.542"},"SERVER":"V2","type":"trade","pair":"btc_usdt","TS":"2026-12-16T22:18:45.589"}"#
            ),
            ("btc_usdt".into(), t(43608.22, 4.0e-5))
        );
        assert_eq!(
            one(
                Venue::OkxPerp,
                r#"{"arg":{"channel":"trades","instId":"BTC-USDT-SWAP"},"data":[{"instId":"BTC-USDT-SWAP","px":"43579.3","sz":"2.5","side":"buy","ts":"1797430725542"}]}"#
            ),
            ("BTC-USDT-SWAP".into(), t(43579.3, 2.5))
        );
        assert_eq!(
            one(
                Venue::Coinbase,
                r#"{"type":"match","size":"0.5","price":"43547.97","product_id":"BTC-USD","time":"2026-12-16T14:18:45.542263Z"}"#
            ),
            ("BTC-USD".into(), t(43547.97, 0.5))
        );
        assert_eq!(
            one(
                Venue::Kraken,
                r#"{"channel":"trade","type":"update","data":[{"symbol":"BTC/USD","side":"sell","price":43541.8,"qty":0.25,"timestamp":"2026-12-16T14:18:45.542671Z"}]}"#
            ),
            ("BTC/USD".into(), t(43541.8, 0.25))
        );
        // An old trade replayed on subscribe is not live.
        assert_eq!(
            Venue::Coinbase.parse_trades(
                r#"{"type":"last_match","size":"1","price":"1","product_id":"BTC-USD","time":"2026-12-16T14:18:45.542263Z"}"#
            ),
            WsMsg::Other
        );
    }

    #[test]
    fn kraken_streams_use_the_v2_names() {
        let name = |n| Venue::Kraken.trade_native(n);
        assert_eq!(name("XBTUSD"), "BTC/USD");
        assert_eq!(name("XDGUSD"), "DOGE/USD");
        assert_eq!(name("ETHUSD"), "ETH/USD");
        assert_eq!(name("SOL-USD"), "SOL/USD"); // cached universe
        assert_eq!(Venue::Okx.trade_native("BTC-USDT"), "BTC-USDT");
    }

    #[test]
    fn subscriptions_cover_every_symbol() {
        let names: Vec<String> = (0..60).map(|i| format!("S{i}-USD")).collect();
        for venue in [Venue::Okx, Venue::Coinbase, Venue::Kraken, Venue::Lbank] {
            let msgs = venue.trade_subscriptions(&names);
            assert!(
                msgs.iter()
                    .all(|m| serde_json::from_str::<Value>(m).is_ok())
            );
            let all = msgs.concat();
            assert!(names.iter().all(|n| all.contains(&format!("\"{n}\""))));
        }
        assert_eq!(Venue::Coinbase.trade_subscriptions(&names).len(), 3);
    }
}
