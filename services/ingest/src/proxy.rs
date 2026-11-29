//! WebSocket connect that honors `HTTPS_PROXY` via an HTTP CONNECT tunnel
//! (tokio-tungstenite has no proxy support; reqwest handles proxies for REST).

use anyhow::{Context, Result, bail};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};
use url::Url;

pub type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

fn proxy_for(target: &Url) -> Option<Url> {
    let host = target.host_str()?;
    let no_proxy = std::env::var("NO_PROXY")
        .or_else(|_| std::env::var("no_proxy"))
        .unwrap_or_default();
    if no_proxy.split(',').map(str::trim).any(|n| {
        !n.is_empty() && (host == n || host.ends_with(&format!(".{}", n.trim_start_matches('.'))))
    }) {
        return None;
    }
    ["HTTPS_PROXY", "https_proxy"]
        .iter()
        .find_map(|k| std::env::var(k).ok())
        .and_then(|p| Url::parse(&p).ok())
        .filter(|p| p.scheme() == "http")
}

pub async fn connect(url: &str) -> Result<Ws> {
    let target = Url::parse(url)?;
    let Some(proxy) = proxy_for(&target) else {
        return Ok(tokio_tungstenite::connect_async(url).await?.0);
    };
    let host = target.host_str().context("ws url has no host")?;
    let port = target.port_or_known_default().unwrap_or(443);
    let mut tcp = TcpStream::connect((
        proxy.host_str().context("proxy has no host")?,
        proxy.port_or_known_default().unwrap_or(80),
    ))
    .await
    .context("connect to proxy")?;
    tcp.write_all(
        format!("CONNECT {host}:{port} HTTP/1.1\r\nHost: {host}:{port}\r\n\r\n").as_bytes(),
    )
    .await?;

    // Read the proxy response header byte-by-byte so no TLS bytes are consumed.
    let mut head = Vec::with_capacity(256);
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() > 8192 {
            bail!("proxy response header too large");
        }
        head.push(tcp.read_u8().await.context("proxy closed during CONNECT")?);
    }
    let status = String::from_utf8_lossy(&head);
    if status.split_whitespace().nth(1) != Some("200") {
        bail!(
            "proxy CONNECT failed: {}",
            status.lines().next().unwrap_or_default()
        );
    }
    tracing::debug!(proxy = %proxy, "tunnel established");
    Ok(tokio_tungstenite::client_async_tls(url, tcp).await?.0)
}
