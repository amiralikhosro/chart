//! Public providers beyond the USDT crypto venues: Coinbase and Kraken spot (USD),
//! and a listed universe of stocks, ETFs, forex, indices and commodity futures
//! fetched from Yahoo's chart endpoint (no API key). Yahoo 1-minute history only
//! covers about a week.

use anyhow::{Context, Result, bail};
use serde_json::Value;

use crate::aggregate::civil_from_days;
use crate::binance::{Bar, SymbolMeta, precision_from_tick};
use crate::universe::{self, Stats};

/// Exchanges written by the listed-markets provider. Untracking is scoped to these.
pub const LISTED_EXCHANGES: &[&str] = &[
    "NASDAQ", "NYSE", "AMEX", "ARCA", "BATS", "INDEX", "FOREX", "HKEX", "TSE", "XETRA", "SIX",
    "COMEX", "NYMEX",
];

/// One listed instrument. `native` is the Yahoo symbol.
pub struct Listed {
    pub native: &'static str,
    pub symbol: &'static str,
    pub base: &'static str,
    pub quote: &'static str,
    pub name: &'static str,
    pub exchange: &'static str,
    pub asset_class: &'static str,
    pub timezone: &'static str,
    pub precision: u8,
}

const NY: &str = "America/New_York";

/// Liquid names people expect on a multi-asset chart. Ranked later by Yahoo volume.
pub const LISTED: &[Listed] = &[
    // US stocks
    s("AAPL", "AAPL", "Apple Inc.", "NASDAQ", "stock"),
    s("MSFT", "MSFT", "Microsoft Corporation", "NASDAQ", "stock"),
    s("NVDA", "NVDA", "NVIDIA Corporation", "NASDAQ", "stock"),
    s("AMZN", "AMZN", "Amazon.com, Inc.", "NASDAQ", "stock"),
    s("GOOGL", "GOOGL", "Alphabet Inc.", "NASDAQ", "stock"),
    s("GOOG", "GOOG", "Alphabet Inc. Class C", "NASDAQ", "stock"),
    s("META", "META", "Meta Platforms, Inc.", "NASDAQ", "stock"),
    s("TSLA", "TSLA", "Tesla, Inc.", "NASDAQ", "stock"),
    s("AVGO", "AVGO", "Broadcom Inc.", "NASDAQ", "stock"),
    s("BRK-B", "BRK.B", "Berkshire Hathaway Inc.", "NYSE", "stock"),
    s("JPM", "JPM", "JPMorgan Chase & Co.", "NYSE", "stock"),
    s("V", "V", "Visa Inc.", "NYSE", "stock"),
    s("MA", "MA", "Mastercard Incorporated", "NYSE", "stock"),
    s(
        "UNH",
        "UNH",
        "UnitedHealth Group Incorporated",
        "NYSE",
        "stock",
    ),
    s("XOM", "XOM", "Exxon Mobil Corporation", "NYSE", "stock"),
    s("JNJ", "JNJ", "Johnson & Johnson", "NYSE", "stock"),
    s("WMT", "WMT", "Walmart Inc.", "NYSE", "stock"),
    s("PG", "PG", "The Procter & Gamble Company", "NYSE", "stock"),
    s("HD", "HD", "The Home Depot, Inc.", "NYSE", "stock"),
    s(
        "COST",
        "COST",
        "Costco Wholesale Corporation",
        "NASDAQ",
        "stock",
    ),
    s("NFLX", "NFLX", "Netflix, Inc.", "NASDAQ", "stock"),
    s(
        "AMD",
        "AMD",
        "Advanced Micro Devices, Inc.",
        "NASDAQ",
        "stock",
    ),
    s("CRM", "CRM", "Salesforce, Inc.", "NYSE", "stock"),
    s("ORCL", "ORCL", "Oracle Corporation", "NYSE", "stock"),
    s("ADBE", "ADBE", "Adobe Inc.", "NASDAQ", "stock"),
    s("CSCO", "CSCO", "Cisco Systems, Inc.", "NASDAQ", "stock"),
    s("INTC", "INTC", "Intel Corporation", "NASDAQ", "stock"),
    s("QCOM", "QCOM", "QUALCOMM Incorporated", "NASDAQ", "stock"),
    s(
        "TXN",
        "TXN",
        "Texas Instruments Incorporated",
        "NASDAQ",
        "stock",
    ),
    s("AMAT", "AMAT", "Applied Materials, Inc.", "NASDAQ", "stock"),
    s("MU", "MU", "Micron Technology, Inc.", "NASDAQ", "stock"),
    s(
        "IBM",
        "IBM",
        "International Business Machines",
        "NYSE",
        "stock",
    ),
    s("NOW", "NOW", "ServiceNow, Inc.", "NYSE", "stock"),
    s("INTU", "INTU", "Intuit Inc.", "NASDAQ", "stock"),
    s("UBER", "UBER", "Uber Technologies, Inc.", "NYSE", "stock"),
    s("SHOP", "SHOP", "Shopify Inc.", "NYSE", "stock"),
    s("PYPL", "PYPL", "PayPal Holdings, Inc.", "NASDAQ", "stock"),
    s("DIS", "DIS", "The Walt Disney Company", "NYSE", "stock"),
    s("BA", "BA", "The Boeing Company", "NYSE", "stock"),
    s("CAT", "CAT", "Caterpillar Inc.", "NYSE", "stock"),
    s("GE", "GE", "GE Aerospace", "NYSE", "stock"),
    s(
        "HON",
        "HON",
        "Honeywell International Inc.",
        "NYSE",
        "stock",
    ),
    s("GS", "GS", "The Goldman Sachs Group, Inc.", "NYSE", "stock"),
    s("MS", "MS", "Morgan Stanley", "NYSE", "stock"),
    s("BAC", "BAC", "Bank of America Corporation", "NYSE", "stock"),
    s("C", "C", "Citigroup Inc.", "NYSE", "stock"),
    s("WFC", "WFC", "Wells Fargo & Company", "NYSE", "stock"),
    s(
        "SCHW",
        "SCHW",
        "The Charles Schwab Corporation",
        "NYSE",
        "stock",
    ),
    s("AXP", "AXP", "American Express Company", "NYSE", "stock"),
    s("BLK", "BLK", "BlackRock, Inc.", "NYSE", "stock"),
    s("KO", "KO", "The Coca-Cola Company", "NYSE", "stock"),
    s("PEP", "PEP", "PepsiCo, Inc.", "NASDAQ", "stock"),
    s("MCD", "MCD", "McDonald's Corporation", "NYSE", "stock"),
    s("NKE", "NKE", "NIKE, Inc.", "NYSE", "stock"),
    s("SBUX", "SBUX", "Starbucks Corporation", "NASDAQ", "stock"),
    s("TGT", "TGT", "Target Corporation", "NYSE", "stock"),
    s("LOW", "LOW", "Lowe's Companies, Inc.", "NYSE", "stock"),
    s("CVX", "CVX", "Chevron Corporation", "NYSE", "stock"),
    s("COP", "COP", "ConocoPhillips", "NYSE", "stock"),
    s("PFE", "PFE", "Pfizer Inc.", "NYSE", "stock"),
    s("MRK", "MRK", "Merck & Co., Inc.", "NYSE", "stock"),
    s("ABBV", "ABBV", "AbbVie Inc.", "NYSE", "stock"),
    s("LLY", "LLY", "Eli Lilly and Company", "NYSE", "stock"),
    s(
        "TMO",
        "TMO",
        "Thermo Fisher Scientific Inc.",
        "NYSE",
        "stock",
    ),
    s("ABT", "ABT", "Abbott Laboratories", "NYSE", "stock"),
    s("DHR", "DHR", "Danaher Corporation", "NYSE", "stock"),
    s("NEE", "NEE", "NextEra Energy, Inc.", "NYSE", "stock"),
    s("LIN", "LIN", "Linde plc", "NASDAQ", "stock"),
    s(
        "PM",
        "PM",
        "Philip Morris International Inc.",
        "NYSE",
        "stock",
    ),
    s("T", "T", "AT&T Inc.", "NYSE", "stock"),
    s("VZ", "VZ", "Verizon Communications Inc.", "NYSE", "stock"),
    s("CMCSA", "CMCSA", "Comcast Corporation", "NASDAQ", "stock"),
    s("TMUS", "TMUS", "T-Mobile US, Inc.", "NASDAQ", "stock"),
    s(
        "PLTR",
        "PLTR",
        "Palantir Technologies Inc.",
        "NASDAQ",
        "stock",
    ),
    s("COIN", "COIN", "Coinbase Global, Inc.", "NASDAQ", "stock"),
    s("MSTR", "MSTR", "Strategy Inc", "NASDAQ", "stock"),
    s("HOOD", "HOOD", "Robinhood Markets, Inc.", "NASDAQ", "stock"),
    s("XYZ", "XYZ", "Block, Inc.", "NYSE", "stock"),
    s("SNOW", "SNOW", "Snowflake Inc.", "NYSE", "stock"),
    s(
        "PANW",
        "PANW",
        "Palo Alto Networks, Inc.",
        "NASDAQ",
        "stock",
    ),
    s(
        "CRWD",
        "CRWD",
        "CrowdStrike Holdings, Inc.",
        "NASDAQ",
        "stock",
    ),
    s("NET", "NET", "Cloudflare, Inc.", "NYSE", "stock"),
    s("DDOG", "DDOG", "Datadog, Inc.", "NASDAQ", "stock"),
    s(
        "SMCI",
        "SMCI",
        "Super Micro Computer, Inc.",
        "NASDAQ",
        "stock",
    ),
    s("ARM", "ARM", "Arm Holdings plc", "NASDAQ", "stock"),
    s("ASML", "ASML", "ASML Holding N.V.", "NASDAQ", "stock"),
    s(
        "TSM",
        "TSM",
        "Taiwan Semiconductor Manufacturing",
        "NYSE",
        "stock",
    ),
    s(
        "BABA",
        "BABA",
        "Alibaba Group Holding Limited",
        "NYSE",
        "stock",
    ),
    s("NVO", "NVO", "Novo Nordisk A/S", "NYSE", "stock"),
    s("SAP", "SAP", "SAP SE", "NYSE", "stock"),
    s("SONY", "SONY", "Sony Group Corporation", "NYSE", "stock"),
    s("TM", "TM", "Toyota Motor Corporation", "NYSE", "stock"),
    // ETFs
    e("SPY", "SPDR S&P 500 ETF Trust", "ARCA"),
    e("QQQ", "Invesco QQQ Trust", "NASDAQ"),
    e("IWM", "iShares Russell 2000 ETF", "ARCA"),
    e("DIA", "SPDR Dow Jones Industrial Average ETF", "ARCA"),
    e("VOO", "Vanguard S&P 500 ETF", "ARCA"),
    e("VTI", "Vanguard Total Stock Market ETF", "ARCA"),
    e("VEA", "Vanguard FTSE Developed Markets ETF", "ARCA"),
    e("VWO", "Vanguard FTSE Emerging Markets ETF", "ARCA"),
    e("EFA", "iShares MSCI EAFE ETF", "ARCA"),
    e("EEM", "iShares MSCI Emerging Markets ETF", "ARCA"),
    e("GLD", "SPDR Gold Shares", "ARCA"),
    e("SLV", "iShares Silver Trust", "ARCA"),
    e("USO", "United States Oil Fund", "ARCA"),
    e("TLT", "iShares 20+ Year Treasury Bond ETF", "NASDAQ"),
    e("IEF", "iShares 7-10 Year Treasury Bond ETF", "NASDAQ"),
    e("HYG", "iShares iBoxx High Yield Corporate Bond ETF", "ARCA"),
    e(
        "LQD",
        "iShares iBoxx Investment Grade Corporate Bond ETF",
        "ARCA",
    ),
    e("XLF", "Financial Select Sector SPDR Fund", "ARCA"),
    e("XLK", "Technology Select Sector SPDR Fund", "ARCA"),
    e("XLE", "Energy Select Sector SPDR Fund", "ARCA"),
    e("XLV", "Health Care Select Sector SPDR Fund", "ARCA"),
    e("XLI", "Industrial Select Sector SPDR Fund", "ARCA"),
    e("XLY", "Consumer Discretionary Select Sector SPDR", "ARCA"),
    e("XLP", "Consumer Staples Select Sector SPDR Fund", "ARCA"),
    e("XLU", "Utilities Select Sector SPDR Fund", "ARCA"),
    e("XLB", "Materials Select Sector SPDR Fund", "ARCA"),
    e("XLRE", "Real Estate Select Sector SPDR Fund", "ARCA"),
    e("ARKK", "ARK Innovation ETF", "ARCA"),
    e("SMH", "VanEck Semiconductor ETF", "NASDAQ"),
    e("IBIT", "iShares Bitcoin Trust", "NASDAQ"),
    e("BITO", "ProShares Bitcoin Strategy ETF", "ARCA"),
    e("TQQQ", "ProShares UltraPro QQQ", "NASDAQ"),
    e("SQQQ", "ProShares UltraPro Short QQQ", "NASDAQ"),
    // Indices
    i("^GSPC", "SPX", "S&P 500"),
    i("^DJI", "DJI", "Dow Jones Industrial Average"),
    i("^IXIC", "IXIC", "NASDAQ Composite"),
    i("^NDX", "NDX", "NASDAQ-100"),
    i("^RUT", "RUT", "Russell 2000"),
    i("^VIX", "VIX", "CBOE Volatility Index"),
    i("^FTSE", "UKX", "FTSE 100"),
    i("^GDAXI", "DAX", "DAX"),
    i("^N225", "NI225", "Nikkei 225"),
    i("^HSI", "HSI", "Hang Seng Index"),
    // Forex
    fx("EURUSD=X", "EURUSD", "EUR", "USD", "Euro / US Dollar", 5),
    fx(
        "GBPUSD=X",
        "GBPUSD",
        "GBP",
        "USD",
        "British Pound / US Dollar",
        5,
    ),
    fx(
        "USDJPY=X",
        "USDJPY",
        "USD",
        "JPY",
        "US Dollar / Japanese Yen",
        3,
    ),
    fx(
        "USDCHF=X",
        "USDCHF",
        "USD",
        "CHF",
        "US Dollar / Swiss Franc",
        5,
    ),
    fx(
        "AUDUSD=X",
        "AUDUSD",
        "AUD",
        "USD",
        "Australian Dollar / US Dollar",
        5,
    ),
    fx(
        "USDCAD=X",
        "USDCAD",
        "USD",
        "CAD",
        "US Dollar / Canadian Dollar",
        5,
    ),
    fx(
        "NZDUSD=X",
        "NZDUSD",
        "NZD",
        "USD",
        "New Zealand Dollar / US Dollar",
        5,
    ),
    fx(
        "EURGBP=X",
        "EURGBP",
        "EUR",
        "GBP",
        "Euro / British Pound",
        5,
    ),
    fx("EURJPY=X", "EURJPY", "EUR", "JPY", "Euro / Japanese Yen", 3),
    fx(
        "GBPJPY=X",
        "GBPJPY",
        "GBP",
        "JPY",
        "British Pound / Japanese Yen",
        3,
    ),
    fx(
        "AUDJPY=X",
        "AUDJPY",
        "AUD",
        "JPY",
        "Australian Dollar / Japanese Yen",
        3,
    ),
    fx("EURCHF=X", "EURCHF", "EUR", "CHF", "Euro / Swiss Franc", 5),
    fx(
        "USDCNH=X",
        "USDCNH",
        "USD",
        "CNH",
        "US Dollar / Chinese Yuan",
        5,
    ),
    fx(
        "USDMXN=X",
        "USDMXN",
        "USD",
        "MXN",
        "US Dollar / Mexican Peso",
        4,
    ),
    // Commodity futures. Spot gold and silver are `DUKASCOPY:XAUUSD` / `XAGUSD`;
    // these rows stay the COMEX contracts and keep the tickers people search for.
    c("GC=F", "XAUUSD", "XAU", "Gold XAU", "COMEX", 1),
    c("SI=F", "XAGUSD", "XAG", "Silver XAG", "COMEX", 3),
    c("HG=F", "HG", "HG", "Copper HG", "COMEX", 3),
    c("CL=F", "OIL", "OIL", "WTI Crude Oil CL", "NYMEX", 2),
    c("BZ=F", "BRENT", "BRENT", "Brent Crude Oil BZ", "NYMEX", 2),
    c("NG=F", "NG", "NG", "Natural Gas NG", "NYMEX", 3),
    // International listings
    Listed {
        native: "0700.HK",
        symbol: "0700.HK",
        base: "0700",
        quote: "HKD",
        name: "Tencent Holdings",
        exchange: "HKEX",
        asset_class: "stock",
        timezone: "Asia/Hong_Kong",
        precision: 2,
    },
    Listed {
        native: "7203.T",
        symbol: "7203.T",
        base: "7203",
        quote: "JPY",
        name: "Toyota Motor Corporation",
        exchange: "TSE",
        asset_class: "stock",
        timezone: "Asia/Tokyo",
        precision: 1,
    },
    Listed {
        native: "SAP.DE",
        symbol: "SAP.DE",
        base: "SAP",
        quote: "EUR",
        name: "SAP SE",
        exchange: "XETRA",
        asset_class: "stock",
        timezone: "Europe/Berlin",
        precision: 2,
    },
    Listed {
        native: "NESN.SW",
        symbol: "NESN.SW",
        base: "NESN",
        quote: "CHF",
        name: "Nestle S.A.",
        exchange: "SIX",
        asset_class: "stock",
        timezone: "Europe/Zurich",
        precision: 2,
    },
];

const fn s(
    native: &'static str,
    symbol: &'static str,
    name: &'static str,
    exchange: &'static str,
    asset_class: &'static str,
) -> Listed {
    Listed {
        native,
        symbol,
        base: symbol,
        quote: "USD",
        name,
        exchange,
        asset_class,
        timezone: NY,
        precision: 2,
    }
}

const fn e(symbol: &'static str, name: &'static str, exchange: &'static str) -> Listed {
    s(symbol, symbol, name, exchange, "etf")
}

const fn i(native: &'static str, symbol: &'static str, name: &'static str) -> Listed {
    Listed {
        native,
        symbol,
        base: symbol,
        quote: "USD",
        name,
        exchange: "INDEX",
        asset_class: "index",
        timezone: NY,
        precision: 2,
    }
}

const fn c(
    native: &'static str,
    symbol: &'static str,
    base: &'static str,
    name: &'static str,
    exchange: &'static str,
    precision: u8,
) -> Listed {
    Listed {
        native,
        symbol,
        base,
        quote: "USD",
        name,
        exchange,
        asset_class: "commodity",
        timezone: NY,
        precision,
    }
}

const fn fx(
    native: &'static str,
    symbol: &'static str,
    base: &'static str,
    quote: &'static str,
    name: &'static str,
    precision: u8,
) -> Listed {
    Listed {
        native,
        symbol,
        base,
        quote,
        name,
        exchange: "FOREX",
        asset_class: "forex",
        timezone: "UTC",
        precision,
    }
}

fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.parse().ok(),
        _ => None,
    }
}

fn int(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n
            .as_i64()
            .or_else(|| n.as_u64().and_then(|x| i64::try_from(x).ok()))
            .or_else(|| {
                let x = n.as_f64()?;
                (x.fract() == 0.0)
                    .then(|| format!("{x:.0}").parse().ok())
                    .flatten()
            }),
        Value::String(s) => s.parse().ok(),
        _ => None,
    }
}

/// Percent-encode a Yahoo symbol (`^GSPC`, `BRK-B`, `EURUSD=X`).
#[must_use]
pub fn yahoo_symbol(native: &str) -> String {
    native
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// `2026-12-01T00:00:00Z` for Coinbase candle windows.
#[must_use]
pub fn iso_utc(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let tod = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    let hh = tod / 3600;
    let mm = (tod % 3600) / 60;
    let ss = tod % 60;
    format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}Z")
}

pub fn listed_universe() -> Vec<SymbolMeta> {
    LISTED
        .iter()
        .map(|row| SymbolMeta {
            symbol: row.symbol.to_owned(),
            native: row.native.to_owned(),
            base: row.base.to_owned(),
            quote: row.quote.to_owned(),
            precision: row.precision,
            name: row.name.to_owned(),
            exchange: row.exchange.to_owned(),
            asset_class: row.asset_class.to_owned(),
            timezone: row.timezone.to_owned(),
            contract: 1.0,
        })
        .collect()
}

pub fn coinbase_universe(body: &str) -> Result<Vec<SymbolMeta>> {
    let rows: Vec<Value> = serde_json::from_str(body).context("coinbase products")?;
    Ok(rows
        .iter()
        .filter(|p| {
            p["status"] == "online" && p["quote_currency"] == "USD" && p["trading_disabled"] != true
        })
        .filter_map(|p| {
            let base = p["base_currency"].as_str()?.to_uppercase();
            if !universe::eligible_base(&base) {
                return None;
            }
            let native = p["id"].as_str()?.to_owned();
            let tick = p["quote_increment"].as_str().unwrap_or("0.01");
            Some(SymbolMeta::crypto(
                format!("{base}USD"),
                native,
                base,
                "USD".into(),
                precision_from_tick(tick),
            ))
        })
        .collect())
}

pub fn coinbase_stats(body: &str) -> Result<Vec<(String, Stats)>> {
    let v: Value = serde_json::from_str(body).context("coinbase stats")?;
    let obj = v.as_object().context("coinbase stats object")?;
    Ok(obj
        .iter()
        .filter_map(|(id, row)| {
            let base = id.strip_suffix("-USD")?;
            let s = &row["stats_24hour"];
            let price = num(&s["last"])?;
            let volume = num(&s["volume"]).unwrap_or(0.0);
            Some((
                format!("{}USD", base.to_uppercase()),
                Stats {
                    price,
                    open: num(&s["open"]).unwrap_or(price),
                    high: num(&s["high"]).unwrap_or(price),
                    low: num(&s["low"]).unwrap_or(price),
                    volume,
                    quote_volume: volume * price,
                },
            ))
        })
        .collect())
}

/// Coinbase candles are `[time, low, high, open, close, volume]`, newest first.
pub fn coinbase_candles(body: &str) -> Result<Vec<Bar>> {
    let rows: Vec<Value> = serde_json::from_str(body).context("coinbase candles")?;
    let mut bars: Vec<Bar> = rows
        .iter()
        .filter_map(|r| {
            Some(Bar {
                time: int(&r[0])?,
                open: num(&r[3])?,
                high: num(&r[2])?,
                low: num(&r[1])?,
                close: num(&r[4])?,
                volume: num(&r[5]).unwrap_or(0.0),
            })
        })
        .collect();
    bars.sort_by_key(|b| b.time);
    Ok(bars)
}

/// Kraken's legacy asset codes carry an X (crypto) or Z (cash) prefix. An explicit list:
/// newer assets such as XAUT or ZAMA start with those letters by name.
fn kraken_base(raw: &str) -> String {
    match raw {
        "XBT" | "XXBT" => "BTC".into(),
        "XDG" | "XXDG" => "DOGE".into(),
        "XETC" | "XETH" | "XLTC" | "XMLN" | "XREP" | "XXLM" | "XXMR" | "XXRP" | "XZEC" | "ZAUD"
        | "ZCAD" | "ZEUR" | "ZGBP" | "ZJPY" => raw[1..].into(),
        other => other.to_uppercase(),
    }
}

pub fn kraken_universe(body: &str) -> Result<Vec<SymbolMeta>> {
    let v: Value = serde_json::from_str(body).context("kraken pairs")?;
    if v["error"].as_array().is_some_and(|e| !e.is_empty()) {
        bail!("kraken pairs: {}", v["error"]);
    }
    let pairs = v["result"].as_object().context("kraken result")?;
    Ok(pairs
        .values()
        .filter(|p| {
            let quote = p["quote"].as_str().unwrap_or("");
            let status = p["status"].as_str().unwrap_or("online");
            (quote == "ZUSD" || quote == "USD") && status == "online"
        })
        .filter_map(|p| {
            let base = kraken_base(p["base"].as_str()?);
            if !universe::eligible_base(&base) {
                return None;
            }
            let native = p["altname"].as_str()?.to_owned();
            let precision = p["pair_decimals"]
                .as_u64()
                .and_then(|n| u8::try_from(n).ok())
                .unwrap_or(2);
            Some(SymbolMeta::crypto(
                format!("{base}USD"),
                native,
                base,
                "USD".into(),
                precision,
            ))
        })
        .collect())
}

/// Kraken ticker keys are pair ids; `pairs` maps those ids and altnames to our symbol.
pub fn kraken_tickers(pairs_body: &str, ticker_body: &str) -> Result<Vec<(String, Stats)>> {
    let pairs: Value = serde_json::from_str(pairs_body)?;
    let tick: Value = serde_json::from_str(ticker_body)?;
    if tick["error"].as_array().is_some_and(|e| !e.is_empty()) {
        bail!("kraken ticker: {}", tick["error"]);
    }
    let mut alias = std::collections::HashMap::new();
    if let Some(obj) = pairs["result"].as_object() {
        for (id, p) in obj {
            let quote = p["quote"].as_str().unwrap_or("");
            if quote != "ZUSD" && quote != "USD" {
                continue;
            }
            let Some(base) = p["base"].as_str() else {
                continue;
            };
            let symbol = format!("{}USD", kraken_base(base));
            alias.insert(id.clone(), symbol.clone());
            if let Some(alt) = p["altname"].as_str() {
                alias.insert(alt.to_owned(), symbol);
            }
        }
    }
    let rows = tick["result"].as_object().context("kraken ticker result")?;
    Ok(rows
        .iter()
        .filter_map(|(id, r)| {
            let symbol = alias.get(id)?.clone();
            let price = num(&r["c"][0])?;
            let volume = num(&r["v"][1]).unwrap_or(0.0);
            Some((
                symbol,
                Stats {
                    price,
                    open: num(&r["o"]).unwrap_or(price),
                    high: num(&r["h"][1]).or_else(|| num(&r["h"][0])).unwrap_or(price),
                    low: num(&r["l"][1]).or_else(|| num(&r["l"][0])).unwrap_or(price),
                    volume,
                    quote_volume: volume * price,
                },
            ))
        })
        .collect())
}

/// Kraken OHLC rows: `[time, open, high, low, close, vwap, volume, count]`.
/// The public endpoint only returns the latest ~720 bars.
pub fn kraken_ohlc(body: &str) -> Result<Vec<Bar>> {
    let v: Value = serde_json::from_str(body).context("kraken ohlc")?;
    if v["error"].as_array().is_some_and(|e| !e.is_empty()) {
        bail!("kraken ohlc: {}", v["error"]);
    }
    let result = v["result"].as_object().context("kraken ohlc result")?;
    let rows = result
        .iter()
        .find(|(k, _)| k.as_str() != "last")
        .map(|(_, rows)| rows)
        .context("kraken ohlc rows")?;
    let mut bars: Vec<Bar> = rows
        .as_array()
        .context("kraken ohlc list")?
        .iter()
        .filter_map(|r| {
            Some(Bar {
                time: int(&r[0])?,
                open: num(&r[1])?,
                high: num(&r[2])?,
                low: num(&r[3])?,
                close: num(&r[4])?,
                volume: num(&r[6]).unwrap_or(0.0),
            })
        })
        .collect();
    bars.sort_by_key(|b| b.time);
    Ok(bars)
}

pub struct YahooChart {
    pub bars: Vec<Bar>,
    /// The current (or next) regular session, UNIX seconds.
    pub session: Option<(i64, i64)>,
}

/// Bars of a chart response on our grid: minutes start on the minute, days at UTC midnight of
/// the exchange's calendar day. The running bar comes as an extra row stamped with the last
/// trade's time (21:48:45): stored as it is, every poll would add another bar to the same
/// minute or day, so rows of one slot become one bar.
pub fn yahoo_chart(body: &str, minute: bool) -> Result<YahooChart> {
    let v: Value = serde_json::from_str(body).context("yahoo chart")?;
    if let Some(err) = v.pointer("/chart/error").filter(|e| !e.is_null()) {
        bail!("yahoo chart: {err}");
    }
    let result = v.pointer("/chart/result/0").context("yahoo chart result")?;
    let meta = &result["meta"];
    let zone: chrono_tz::Tz = meta["exchangeTimezoneName"]
        .as_str()
        .and_then(|z| z.parse().ok())
        .unwrap_or(chrono_tz::Tz::UTC);
    let ts = result["timestamp"].as_array().cloned().unwrap_or_default();
    let q = &result["indicators"]["quote"][0];
    let mut bars = Vec::new();
    for (i, t) in ts.iter().enumerate() {
        let Some(time) = int(t) else { continue };
        // A price of exactly 0 is a missing one (VIX rows after its session).
        let price = |k: &str| num(&q[k][i]).filter(|p| *p != 0.0);
        let (Some(open), Some(high), Some(low), Some(close)) =
            (price("open"), price("high"), price("low"), price("close"))
        else {
            continue;
        };
        bars.push(Bar {
            time,
            open,
            high,
            low,
            close,
            volume: num(&q["volume"][i]).unwrap_or(0.0),
        });
    }
    bars.sort_by_key(|b| b.time);
    let mut out: Vec<Bar> = Vec::with_capacity(bars.len());
    for mut bar in bars {
        bar.time = if minute {
            bar.time - bar.time.rem_euclid(60)
        } else {
            crate::listed::day_of(zone, bar.time)
        };
        match out.last_mut().filter(|p| p.time == bar.time) {
            Some(p) => {
                p.high = p.high.max(bar.high);
                p.low = p.low.min(bar.low);
                p.close = bar.close;
                p.volume = p.volume.max(bar.volume);
            }
            None => out.push(bar),
        }
    }
    let regular = &meta["currentTradingPeriod"]["regular"];
    Ok(YahooChart {
        bars: out.into_iter().map(Bar::consistent).collect(),
        session: int(&regular["start"]).zip(int(&regular["end"])),
    })
}

/// Day statistics of up to 20 symbols from one `/v7/finance/spark` response, by Yahoo symbol.
pub fn yahoo_stats(body: &str) -> Result<Vec<(String, Stats)>> {
    let v: Value = serde_json::from_str(body).context("yahoo spark")?;
    let rows = v
        .pointer("/spark/result")
        .and_then(Value::as_array)
        .context("yahoo spark result")?;
    Ok(rows
        .iter()
        .filter_map(|row| {
            let meta = row.pointer("/response/0/meta")?;
            let price = num(&meta["regularMarketPrice"])?;
            let volume = num(&meta["regularMarketVolume"]).unwrap_or(0.0);
            let stats = Stats {
                price,
                // With a one-day range this is the previous session's close.
                open: num(&meta["chartPreviousClose"]).unwrap_or(price),
                high: num(&meta["regularMarketDayHigh"]).unwrap_or(price),
                low: num(&meta["regularMarketDayLow"]).unwrap_or(price),
                volume,
                quote_volume: volume * price,
            };
            Some((row["symbol"].as_str()?.to_owned(), stats))
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kraken_legacy_codes_become_plain_bases() {
        for (raw, base) in [
            ("XETH", "ETH"),
            ("XXRP", "XRP"),
            ("ZEUR", "EUR"),
            ("XXBT", "BTC"),
            ("XAUT", "XAUT"),
            ("ZAMA", "ZAMA"),
        ] {
            assert_eq!(kraken_base(raw), base);
        }
    }

    #[test]
    fn coinbase_usd_products_and_candles() {
        let products = r#"[
          {"id":"BTC-USD","base_currency":"BTC","quote_currency":"USD","quote_increment":"0.01","status":"online","trading_disabled":false},
          {"id":"USDC-USD","base_currency":"USDC","quote_currency":"USD","quote_increment":"0.0001","status":"online","trading_disabled":false},
          {"id":"BTC-EUR","base_currency":"BTC","quote_currency":"EUR","quote_increment":"0.01","status":"online","trading_disabled":false}
        ]"#;
        let u = coinbase_universe(products).unwrap();
        assert_eq!(u.len(), 1);
        assert_eq!(u[0].symbol, "BTCUSD");
        assert_eq!(u[0].native, "BTC-USD");
        let candles = r"[[200, 2.0, 4.0, 3.0, 3.5, 8.0],[100, 1.0, 2.0, 1.5, 1.8, 5.0]]";
        let bars = coinbase_candles(candles).unwrap();
        assert_eq!(bars[0].time, 100);
        assert!((bars[0].open - 1.5).abs() < 1e-9);
        assert!((bars[1].close - 3.5).abs() < 1e-9);
    }

    #[test]
    fn kraken_maps_xbt_and_reads_ohlc() {
        let pairs = r#"{"error":[],"result":{"XXBTZUSD":{"altname":"XBTUSD","base":"XBT","quote":"ZUSD","pair_decimals":1,"status":"online"},"ETHUSD":{"altname":"ETHUSD","base":"ETH","quote":"ZUSD","pair_decimals":2,"status":"online"}}}"#;
        let u = kraken_universe(pairs).unwrap();
        assert!(
            u.iter()
                .any(|m| m.symbol == "BTCUSD" && m.native == "XBTUSD")
        );
        let ticker = r#"{"error":[],"result":{"XXBTZUSD":{"c":["100","1"],"o":"90","h":["80","110"],"l":["70","85"],"v":["1","4"]}}}"#;
        let rows = kraken_tickers(pairs, ticker).unwrap();
        assert_eq!(rows[0].0, "BTCUSD");
        assert!((rows[0].1.quote_volume - 400.0).abs() < 1e-9);
        let ohlc = r#"{"error":[],"result":{"XXBTZUSD":[[100,"1","2","0.5","1.5","1.2","9",3]],"last":100}}"#;
        let bars = kraken_ohlc(ohlc).unwrap();
        assert_eq!(bars[0].time, 100);
        assert!((bars[0].volume - 9.0).abs() < 1e-9);
    }

    #[test]
    fn yahoo_rows_of_one_slot_become_one_bar() {
        // 14:30 UTC session start plus the running bar stamped at its last trade.
        let body = r#"{"chart":{"result":[{"meta":{"exchangeTimezoneName":"America/New_York","currentTradingPeriod":{"regular":{"start":1797517800,"end":1797541200}}},"timestamp":[1797517800,1797517860,1797517877,1797517920],"indicators":{"quote":[{"open":[10.0,10.1,10.4,null],"high":[10.2,10.3,10.4,null],"low":[9.8,10.0,10.4,null],"close":[10.1,10.2,10.4,null],"volume":[50,20,0,null]}]}}],"error":null}}"#;
        let minutes = yahoo_chart(body, true).unwrap();
        assert_eq!(minutes.session, Some((1_797_517_800, 1_797_541_200)));
        assert_eq!(minutes.bars.len(), 2);
        let last = minutes.bars[1];
        assert_eq!(last.time, 1_797_517_860);
        assert!((last.open - 10.1).abs() < 1e-9 && (last.close - 10.4).abs() < 1e-9);
        assert!((last.high - 10.4).abs() < 1e-9 && (last.volume - 20.0).abs() < 1e-9);
        let days = yahoo_chart(body, false).unwrap().bars;
        assert_eq!(days.len(), 1);
        assert_eq!(days[0].time, 1_797_465_600); // 2026-12-17 00:00 UTC
        assert_eq!(yahoo_symbol("^GSPC"), "%5EGSPC");
        assert_eq!(iso_utc(0), "1970-01-01T00:00:00Z");
    }

    #[test]
    fn yahoo_stats_compare_with_the_previous_close() {
        let body = r#"{"spark":{"result":[{"symbol":"AAPL","response":[{"meta":{"regularMarketPrice":326.57,"chartPreviousClose":327.68,"regularMarketDayHigh":328.48,"regularMarketDayLow":323.2,"regularMarketVolume":1000}}]},{"symbol":"GONE","response":[{"meta":{}}]}],"error":null}}"#;
        let rows = yahoo_stats(body).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].0, "AAPL");
        assert!((rows[0].1.change_pct() + 0.338_745).abs() < 1e-4);
        assert!((rows[0].1.quote_volume - 326_570.0).abs() < 1e-6);
    }

    #[test]
    fn listed_catalog_covers_stock_etf_forex_index_and_commodities() {
        let metas = listed_universe();
        assert!(
            metas
                .iter()
                .any(|m| m.symbol == "AAPL" && m.exchange == "NASDAQ")
        );
        assert!(
            metas
                .iter()
                .any(|m| m.asset_class == "etf" && m.symbol == "SPY")
        );
        assert!(
            metas
                .iter()
                .any(|m| m.symbol == "EURUSD" && m.asset_class == "forex")
        );
        assert!(
            metas
                .iter()
                .any(|m| m.symbol == "SPX" && m.native == "^GSPC")
        );
        assert!(metas.iter().any(|m| {
            m.symbol == "XAUUSD" && m.native == "GC=F" && m.asset_class == "commodity"
        }));
        assert!(
            metas
                .iter()
                .any(|m| { m.symbol == "OIL" && m.native == "CL=F" && m.name.contains("Oil") })
        );
        assert!(
            metas
                .iter()
                .all(|m| LISTED_EXCHANGES.contains(&m.exchange.as_str()))
        );
    }
}
