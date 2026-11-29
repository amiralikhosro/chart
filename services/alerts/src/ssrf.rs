//! Webhook destination checks: only http(s), and never an internal address.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};

use anyhow::{Result, bail};
use url::Url;

/// Addresses a webhook must never reach: loopback, private, link-local (incl. the cloud
/// metadata endpoint 169.254.169.254), CGNAT, multicast, unspecified, unique-local.
pub fn is_internal(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_internal_v4(v4),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_internal_v4(v4);
            }
            let s = v6.segments();
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00 // unique local fc00::/7
                || (s[0] & 0xffc0) == 0xfe80 // link-local fe80::/10
        }
    }
}

fn is_internal_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_multicast()
        || ip.is_broadcast()
        || (o[0] == 100 && (o[1] & 0xc0) == 64) // 100.64.0.0/10 CGNAT
        || o[0] == 0
}

/// Validates the URL and resolves it; returns the host and the address to pin the
/// connection to (so a DNS answer can't change between the check and the request).
pub async fn resolve(url: &str, allow_internal: bool) -> Result<(Url, String, SocketAddr)> {
    let parsed = Url::parse(url)?;
    if !matches!(parsed.scheme(), "http" | "https") {
        bail!("webhook scheme must be http or https");
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        bail!("credentials in webhook URLs are not allowed");
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| anyhow::anyhow!("webhook URL has no host"))?;
    let host = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_owned();
    let port = parsed.port_or_known_default().unwrap_or(443);
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), port))
        .await?
        .collect();
    let Some(first) = addrs.first().copied() else {
        bail!("webhook host did not resolve")
    };
    if !allow_internal && addrs.iter().any(|a| is_internal(a.ip())) {
        bail!("webhook host resolves to an internal address");
    }
    Ok((parsed, host, first))
}

#[cfg(test)]
mod tests {
    use std::net::Ipv6Addr;

    use super::*;

    #[test]
    fn classifies_internal_addresses() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "172.20.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "::1",
            "fd00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
        ] {
            assert!(is_internal(ip.parse().unwrap()), "{ip} should be internal");
        }
        for ip in ["1.1.1.1", "93.184.216.34", "2606:4700::1111"] {
            assert!(!is_internal(ip.parse().unwrap()), "{ip} should be public");
        }
        assert!(!is_internal(IpAddr::V6(Ipv6Addr::new(
            0x2001, 0xdb8, 0, 0, 0, 0, 0, 1
        ))));
    }

    #[tokio::test]
    async fn rejects_bad_urls_and_internal_hosts() {
        assert!(resolve("ftp://example.com/x", false).await.is_err());
        assert!(resolve("http://user:pw@example.com/", false).await.is_err());
        assert!(resolve("http://127.0.0.1:9/hook", false).await.is_err());
        assert!(resolve("http://localhost/hook", false).await.is_err());
        assert!(resolve("http://127.0.0.1:9/hook", true).await.is_ok());
    }
}
