//! Web Push delivery (RFC 8030 + VAPID, aes128gcm payloads) for fired alerts.
//!
//! Subscription endpoints come from browsers, so they are untrusted URLs: only HTTPS
//! endpoints on the known browser push services are ever contacted (the API applies the
//! same rule when a subscription is saved).

use anyhow::{Context, Result, bail};
use serde::Serialize;
use web_push::{
    ContentEncoding, SubscriptionInfo, VapidSignatureBuilder, WebPushMessageBuilder,
    request_builder::build_request,
};

/// Push services operated by the major browsers.
const PUSH_HOSTS: &[&str] = &[
    "fcm.googleapis.com",
    "updates.push.services.mozilla.com",
    "push.services.mozilla.com",
    "notify.windows.com",
    "push.apple.com",
];

/// Is this a browser push service endpoint we may POST to?
pub fn allowed_endpoint(endpoint: &str) -> bool {
    let Ok(url) = url::Url::parse(endpoint) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    url.scheme() == "https"
        && url.port().is_none_or(|p| p == 443)
        && url.username().is_empty()
        && PUSH_HOSTS
            .iter()
            .any(|h| host == *h || host.ends_with(&format!(".{h}")))
}

#[derive(Debug, Clone)]
pub struct Subscription {
    pub id: String,
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
}

/// What the service worker shows.
#[derive(Debug, Serialize, PartialEq)]
pub struct Payload {
    pub title: String,
    pub body: String,
    /// Opened on click (same-origin path).
    pub url: String,
    /// Replaces an earlier notification of the same alert instead of stacking.
    pub tag: String,
}

pub enum Outcome {
    Delivered,
    /// The subscription is gone (unsubscribed, expired): delete it.
    Gone,
    Failed(u16),
}

pub struct Pusher {
    /// VAPID private key: raw P-256 scalar, base64url without padding.
    private_key: String,
    /// VAPID `sub` claim (a mailto: or https: contact for the push service).
    subject: String,
    http: reqwest::Client,
}

impl Pusher {
    /// From `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT`; None (push disabled) without a key.
    pub fn from_env() -> Option<Self> {
        let private_key = std::env::var("VAPID_PRIVATE_KEY").ok()?.trim().to_owned();
        if private_key.is_empty() {
            return None;
        }
        let subject =
            std::env::var("VAPID_SUBJECT").unwrap_or_else(|_| "mailto:alerts@localhost".into());
        // reqwest honours HTTPS_PROXY: push services are ordinary public HTTPS hosts.
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .ok()?;
        Some(Self {
            private_key,
            subject,
            http,
        })
    }

    pub async fn send(&self, sub: &Subscription, payload: &Payload) -> Result<Outcome> {
        if !allowed_endpoint(&sub.endpoint) {
            bail!("push endpoint not on an allowed push service");
        }
        let info = SubscriptionInfo::new(&sub.endpoint, &sub.p256dh, &sub.auth);
        let mut vapid =
            VapidSignatureBuilder::from_base64(&self.private_key, &info).context("VAPID key")?;
        vapid.add_claim("sub", self.subject.as_str());
        let body = serde_json::to_vec(payload)?;
        let mut msg = WebPushMessageBuilder::new(&info);
        msg.set_ttl(3600);
        msg.set_payload(ContentEncoding::Aes128Gcm, &body);
        msg.set_vapid_signature(vapid.build().context("VAPID signature")?);
        let req = build_request::<Vec<u8>>(msg.build().context("push message")?);

        // web-push builds an http 0.2 request; copy it onto reqwest's.
        let mut out = self.http.post(req.uri().to_string());
        for (name, value) in req.headers() {
            out = out.header(name.as_str(), value.as_bytes());
        }
        let status = out.body(req.into_body()).send().await?.status().as_u16();
        Ok(match status {
            200..=299 => Outcome::Delivered,
            404 | 410 => Outcome::Gone,
            s => Outcome::Failed(s),
        })
    }
}

/// Notification text for a fired alert.
pub fn payload(
    alert_id: &str,
    ticker: &str,
    condition: Option<&str>,
    level: Option<f64>,
    price: f64,
    message: &str,
) -> Payload {
    let symbol = ticker.split_once(':').map_or(ticker, |(_, s)| s);
    let what = match (condition, level) {
        (Some(c), Some(l)) => format!(
            "{symbol} {} {} (now {})",
            match c {
                "crossing_up" => "crossed up",
                "crossing_down" => "crossed down",
                "greater_than" => "is above",
                "less_than" => "is below",
                _ => "crossed",
            },
            fmt(l),
            fmt(price)
        ),
        _ => format!("{symbol} at {}", fmt(price)),
    };
    Payload {
        title: format!("Alert · {symbol}"),
        body: if message.is_empty() {
            what
        } else {
            format!("{message}\n{what}")
        },
        url: format!("/?symbol={}", ticker.replace(':', "%3A")),
        tag: format!("alert-{alert_id}"),
    }
}

/// Price with sensible precision for any magnitude.
fn fmt(v: f64) -> String {
    let a = v.abs();
    let digits = if a >= 1000.0 {
        2
    } else if a >= 1.0 {
        4
    } else {
        8
    };
    let s = format!("{v:.digits$}");
    if s.contains('.') {
        s.trim_end_matches('0').trim_end_matches('.').to_owned()
    } else {
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_browser_push_services_are_allowed() {
        assert!(allowed_endpoint("https://fcm.googleapis.com/fcm/send/abc"));
        assert!(allowed_endpoint(
            "https://updates.push.services.mozilla.com/wpush/v2/x"
        ));
        assert!(allowed_endpoint(
            "https://wns2-db5p.notify.windows.com/w/?token=1"
        ));
        assert!(allowed_endpoint("https://web.push.apple.com/QGx"));
        for bad in [
            "http://fcm.googleapis.com/fcm/send/abc",
            "https://fcm.googleapis.com.evil.test/x",
            "https://evilfcm.googleapis.com.attacker.io/",
            "https://localhost/push",
            "https://10.0.0.1/push",
            "https://fcm.googleapis.com:8443/x",
            "https://user@fcm.googleapis.com/x",
            "not a url",
        ] {
            assert!(!allowed_endpoint(bad), "{bad}");
        }
    }

    #[test]
    fn payload_reads_like_a_sentence_and_links_to_the_chart() {
        let p = payload(
            "a1",
            "BINANCE:BTCUSDT.P",
            Some("crossing_down"),
            Some(60_123.456_7),
            60_100.0,
            "Support broke",
        );
        assert_eq!(p.title, "Alert · BTCUSDT.P");
        assert_eq!(
            p.body,
            "Support broke\nBTCUSDT.P crossed down 60123.46 (now 60100)"
        );
        assert_eq!(p.url, "/?symbol=BINANCE%3ABTCUSDT.P");
        assert_eq!(p.tag, "alert-a1");
        assert_eq!(
            payload("a", "X:DOGEUSDT", None, None, 0.123_45, "").body,
            "DOGEUSDT at 0.12345"
        );
    }

    #[tokio::test]
    async fn refuses_disallowed_endpoints_before_any_request() {
        let p = Pusher {
            private_key: "IQ9Ur0ykXoHS9gzfYX0aBjy9lvdrjx_PFUXmie9YRcY".into(),
            subject: "mailto:alerts@localhost".into(),
            http: reqwest::Client::new(),
        };
        let sub = Subscription {
            id: "1".into(),
            endpoint: "https://127.0.0.1/steal".into(),
            p256dh: "x".into(),
            auth: "y".into(),
        };
        let pl = payload("a", "X:Y", None, None, 1.0, "");
        assert!(p.send(&sub, &pl).await.is_err());
    }
}
