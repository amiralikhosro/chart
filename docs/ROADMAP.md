# Roadmap

Order of the work left after the audit of 2026-12-17. Ids refer to the audit report, which the owner keeps outside this public repository. Missing features are in [FEATURES.md](FEATURES.md).

Size: **S** up to a day · **M** a few days · **L** a week or more. These are rough estimates for one developer.

## P0

None open. One action remains on machines that ran the old compose file: recreate the Postgres and Redis containers, so that they leave the network (data stays in its volume).

## P1 — before any public user

| Order | Item                                        | Size | Needs                      |
| ----- | ------------------------------------------- | ---- | -------------------------- |
| 1     | O1 TLS through a reverse proxy              | S    | A domain                   |
| 2     | O2 Daily backup and a rehearsed restore     | S    | Storage outside the server |
| 3     | O3 Alarm when a venue's last bar is too old | M    | Somewhere to send alarms   |
| 4     | Check the market-data providers' terms      | —    | A decision by the owner    |

## P2 — next

| Order | Item                                            | Size | Depends on              |
| ----- | ----------------------------------------------- | ---- | ----------------------- |
| 1     | O5 Close derived bars without a last minute     | M    | —                       |
| 2     | O4 Seed watched symbols first after a reconnect | M    | O5 (same code)          |
| 3     | O9 Show alerts whose script no longer compiles  | S    | —                       |
| 4     | O11 Show webhook failures                       | S    | —                       |
| 5     | O14 Decide how long to keep 1-minute bars       | S    | A decision by the owner |
| 6     | O10 Pin images                                  | S    | —                       |
| 7     | O6 Refresh the symbol list daily                | M    | —                       |
| 8     | O8 Run scripts in a Web Worker                  | L    | —                       |
| 9     | O7 Currency conversion in paper trading         | M    | Schema change           |
| 10    | O12 Content-Security-Policy                     | M    | O1                      |
| 11    | Load test with 1,000 and 10,000 clients         | M    | O3, to see the results  |

## P3 — when convenient

The audit's P3 list. Best value first: an error boundary per chart, keyboard movement, public script list without sources, ending event streams on sign-out.

## Growth

Do these when measurements ask for them, not before.

| At about           | Change                                                                                    |
| ------------------ | ----------------------------------------------------------------------------------------- |
| 5,000 users online | Second gateway; move rate limits and code limits from memory to Redis; second API process |
| 20,000             | Connection pooler and a read replica for history                                          |
| 100,000            | Split the live fan-out over several Redis instances; split alerts by user                 |
