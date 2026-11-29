//! Signed webhook delivery.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::Result;
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;

use crate::ssrf;

/// `sha256=<hex>` over `"{timestamp}.{body}"` — the timestamp is signed too, so a
/// captured delivery can't be replayed later with a fresh `X-Timestamp`.
///
/// # Panics
/// Never: HMAC accepts keys of any length.
pub fn signature(secret: &str, timestamp: u64, body: &str) -> String {
    let mut mac =
        Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(format!("{timestamp}.{body}").as_bytes());
    format!("sha256={}", hex::encode(mac.finalize().into_bytes()))
}

pub struct Webhooks {
    allow_internal: bool,
    use_proxy: bool,
}

impl Webhooks {
    pub fn new(allow_internal: bool, use_proxy: bool) -> Self {
        Self {
            allow_internal,
            use_proxy,
        }
    }

    /// Delivers `body`; returns the HTTP status (or an error for refused/failed sends).
    pub async fn deliver(&self, url: &str, secret: &str, body: &str) -> Result<u16> {
        let (parsed, host, addr) = ssrf::resolve(url, self.allow_internal).await?;
        let mut builder = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent("charting-alerts/0.0");
        // Pin DNS to the checked address. A proxy would resolve the host itself, so it is
        // only used when explicitly enabled (and then the proxy is trusted).
        if self.use_proxy {
            builder = builder.resolve(&host, addr);
        } else {
            builder = builder.no_proxy().resolve(&host, addr);
        }
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let res = builder
            .build()?
            .post(parsed)
            .header("content-type", "application/json")
            .header("x-timestamp", ts.to_string())
            .header("x-signature", signature(secret, ts, body))
            .body(body.to_owned())
            .send()
            .await?;
        Ok(res.status().as_u16())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signature_is_stable_and_covers_the_timestamp() {
        let a = signature("k", 1, "{}");
        assert_eq!(a, signature("k", 1, "{}"));
        assert_ne!(a, signature("k", 2, "{}"));
        assert_ne!(a, signature("other", 1, "{}"));
        assert!(a.starts_with("sha256=") && a.len() == 7 + 64);
    }
}
