//! Redis and Postgres are used from the loops that read the venue sockets: while one of them
//! is down, waiting for it on every message would stop the sockets, and the other one, too.

use std::time::Duration;

use redis::aio::{ConnectionManager, ConnectionManagerConfig};
use tokio::time::Instant;

/// When to try a failing dependency again: after `first`, then twice as long each time.
pub struct Outage {
    first: Duration,
    longest: Duration,
    /// Failures in a row that are taken for hiccups.
    tolerated: u32,
    failures: u32,
    until: Option<Instant>,
}

impl Outage {
    #[must_use]
    pub const fn new(first: Duration, longest: Duration, tolerated: u32) -> Self {
        Self {
            first,
            longest,
            tolerated,
            failures: 0,
            until: None,
        }
    }

    /// Database writes: rows wait in memory meanwhile.
    #[must_use]
    pub const fn database() -> Self {
        Self::new(Duration::from_secs(5), Duration::from_secs(30), 0)
    }

    #[must_use]
    pub fn over(&self) -> bool {
        self.until.is_none_or(|t| Instant::now() >= t)
    }

    pub fn record(&mut self, ok: bool) {
        if ok {
            self.failures = 0;
            self.until = None;
            return;
        }
        self.failures += 1;
        if self.failures > self.tolerated {
            let doubled = self.failures - self.tolerated - 1;
            let wait = self.first * 2_u32.pow(doubled.min(10));
            self.until = Some(Instant::now() + wait.min(self.longest));
        }
    }
}

/// Publishes live bars. Best effort: during an outage messages are dropped, not queued (the
/// gateway tells clients to reload once its own connection is back).
pub struct Publisher {
    redis: ConnectionManager,
    outage: Outage,
}

impl Clone for Publisher {
    fn clone(&self) -> Self {
        Self::new(self.redis.clone())
    }
}

impl Publisher {
    #[must_use]
    pub const fn new(redis: ConnectionManager) -> Self {
        Self {
            redis,
            // A single timeout is usually this machine being busy, with the message delivered.
            outage: Outage::new(Duration::from_secs(1), Duration::from_secs(5), 1),
        }
    }

    /// One attempt to connect per message: the default retries hold a publish for ten seconds.
    #[must_use]
    pub fn config() -> ConnectionManagerConfig {
        ConnectionManagerConfig::new()
            .set_number_of_retries(0)
            .set_connection_timeout(Some(Duration::from_millis(500)))
            .set_response_timeout(Some(Duration::from_secs(2)))
    }

    pub async fn send(&mut self, pipe: &redis::Pipeline) {
        if pipe.is_empty() || !self.outage.over() {
            return;
        }
        let sent: redis::RedisResult<()> = pipe.query_async(&mut self.redis).await;
        if let Err(e) = &sent {
            tracing::warn!(error = %e, "redis publish failed");
        }
        self.outage.record(sent.is_ok());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn waits_longer_after_every_failure_and_not_at_all_after_a_success() {
        let secs = Duration::from_secs;
        let mut o = Outage::new(secs(5), secs(12), 1);
        o.record(false);
        assert!(o.over(), "one failure is a hiccup");
        for wait in [5, 10, 12, 12] {
            o.record(false);
            tokio::time::advance(secs(wait - 1)).await;
            assert!(!o.over());
            tokio::time::advance(secs(1)).await;
            assert!(o.over());
        }
        o.record(false);
        o.record(true);
        assert!(o.over());
    }

    /// A server that answers once and then is gone, as when Redis restarts.
    #[tokio::test]
    async fn publishing_into_a_dead_redis_does_not_hold_the_caller() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("redis://{}", server.local_addr().unwrap());
        let alive = tokio::spawn(async move {
            let (mut s, _) = server.accept().await.unwrap();
            let mut buf = [0; 4096];
            loop {
                match s.read(&mut buf).await {
                    Ok(n) if n > 0 => {
                        let commands = String::from_utf8_lossy(&buf[..n]).matches('*').count();
                        s.write_all("+OK\r\n".repeat(commands).as_bytes())
                            .await
                            .unwrap();
                    }
                    _ => return,
                }
            }
        });
        let redis = redis::Client::open(url)
            .unwrap()
            .get_connection_manager_with_config(Publisher::config())
            .await
            .unwrap();
        alive.abort();
        let mut p = Publisher::new(redis);
        let mut pipe = redis::pipe();
        pipe.cmd("PUBLISH").arg("bars:X:1m").arg("{}").ignore();
        let started = std::time::Instant::now();
        for _ in 0..50 {
            p.send(&pipe).await;
        }
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}
