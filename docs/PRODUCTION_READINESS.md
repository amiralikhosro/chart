# Production readiness

State on 2026-12-17: **ready for a private test, not for public users.** Missing: TLS, backups and monitoring. Installing the server is described in [deploy-oracle.md](deploy-oracle.md).

## Blockers

- [ ] TLS in front of web, API and gateway
- [ ] Daily backup to another machine, and one rehearsed restore
- [ ] An alarm when prices stop arriving
- [ ] Permission from the data providers for your use (Yahoo, Swissquote and Dukascopy are public but not licensed feeds)
- [ ] A verified sender domain at Resend

## Security

- [x] Fixed sign-in codes are impossible on a public address
- [x] Placeholder secrets are refused
- [x] Postgres and Redis listen on loopback only (recreate containers made before this change)
- [x] Limits per address, per user and per connection
- [x] Webhooks cannot reach internal addresses
- [x] Limits for scripts from other users
- [ ] Change the default Postgres password `app`
- [ ] Content-Security-Policy for scripts
- [ ] Pinned images
- [ ] `cargo audit` in CI

### TLS

Example for Caddy, which obtains certificates itself. This has not been tried on a server yet.

```
chart.example.com { reverse_proxy 127.0.0.1:3000 }
api.example.com   { reverse_proxy 127.0.0.1:4000 }
live.example.com  { reverse_proxy 127.0.0.1:4100 }
```

In `.env`, then rebuild the web image:

```
WEB_ORIGIN=https://chart.example.com
BETTER_AUTH_URL=https://api.example.com
NEXT_PUBLIC_API_URL=https://api.example.com
NEXT_PUBLIC_GATEWAY_URL=wss://live.example.com/ws
TRUST_PROXY=1
```

Use subdomains of one domain, or the browser will not send the session cookie. Close ports 3000, 4000 and 4100 to the outside by binding them to `127.0.0.1` in compose: with `TRUST_PROXY=1`, anybody who reaches the API directly can fake their address. Docker's port rules bypass `ufw`.

`TRUST_PROXY=1` trusts one proxy. With a CDN in front of Caddy, use `2`.

## Data reliability

- [x] Finished bars are never overwritten by live snapshots
- [x] Gaps are filled after a restart (exceptions below)
- [x] Missed price alerts are found after an outage of up to 24 hours, or a venue's disconnect
- [x] An outage of Redis or Postgres does not stop the other (tested in parts, not under load)
- [x] History that failed to load is tried again without a restart
- [x] Paper orders fill only at fresh prices
- [ ] Regular comparison of stored bars with the venues

Known gaps:

- 1-second bars exist only for the time ingest was running.
- Bybit, and Binance futures for the current day, cannot be filled where their REST refuses the server's location. Choose a location that both accept.
- Commodity futures are about 10 minutes late, Brent up to an hour.

## Backups

Accounts, layouts, scripts, alerts and paper trading fit in a small file. These commands were tried against a copy:

```bash
docker compose exec -T postgres pg_dump -U app -d app -Fc -n public -n drizzle > app-$(date +%F).dump
docker compose exec -T postgres pg_restore -U app -d NEW_EMPTY_DATABASE --no-owner < app-2026-12-17.dump
```

The restore reports that schema `public` already exists; that one message is harmless. Market data is left out: ingest fetches it again, except for 1-second bars.

## Monitoring

| Available                                               | Missing                                     |
| ------------------------------------------------------- | ------------------------------------------- |
| `GET :4000/health` (database, Redis)                    | Health for ingest, alerts and broker        |
| `GET :4100/health` (503 without Redis)                  | Age of the last bar per venue               |
| Compose health checks for API, gateway, Postgres, Redis | Metrics, dashboards, alarms, error tracking |

Until there is monitoring, this query shows providers that have stopped answering: every age should be well under five minutes. It does not show how old the last trade is.

```sql
SELECT s.exchange, s.asset_class, now() - max(st.updated_at) AS age
FROM market.symbol_stats st JOIN market.symbols s ON s.id = st.symbol_id
WHERE s.tier IS NOT NULL GROUP BY 1, 2 ORDER BY 3 DESC;
```

## Deployment

- [x] Services stop cleanly on `docker stop`
- [x] API migrations run at start; ingest applies the market migrations
- [x] CI installs, tests, and runs the database tests (not yet run on GitHub)
- [ ] Images built by CI; today the Rust programs are built on the server
- [ ] A written way back: migrations only go forward, so take a backup first

Start with the `full` profile. Without it, alerts and paper trading do not run.

**First start after this change:** migration `0009` runs (about 2 seconds on a 12 GB database), and ingest fetches the last 6 days again for some futures markets. Expect more disk and network use for a while.

**After the second pass** ([ENGINEERING_IMPROVEMENTS.md](ENGINEERING_IMPROVEMENTS.md)): the API adds two columns to `alert` (`0011`) at start. Start the API before the alerts service, which needs them. Ingest opens 8 more database connections.

### Settings added

| Variable                  | Meaning                                   | Default      |
| ------------------------- | ----------------------------------------- | ------------ |
| `TRUST_PROXY`             | Number or addresses of reverse proxies    | None trusted |
| `GATEWAY_MAX_CONNECTIONS` | Clients per gateway; further ones get 503 | 10000        |

## Resources

Measured with about 3,100 symbols on a development machine, with unoptimised builds:

|                         |                                                                               |
| ----------------------- | ----------------------------------------------------------------------------- |
| Ingest                  | About half a CPU core, 230 MB memory                                          |
| Gateway, alerts, broker | Under 5% of a core and 20 MB each                                             |
| Database                | 13 GB; 1-minute bars grow by roughly 35 GB a year                             |
| Disk writes             | About 120 MB a minute                                                         |
| Once a day              | Compression of one week of 1-minute bars: about 5 minutes of heavier disk use |

To use less, lower `INGEST_MAX_SYMBOLS` or leave venues out of `INGEST_VENUES`.
