# Skills map

Project skills live in `.claude/skills/` (pinned in `skills-lock.json`; restore with `npx skills experimental_install`).

| Area                          | Skill                                                         | Source                                    |
| ----------------------------- | ------------------------------------------------------------- | ----------------------------------------- |
| Chart rendering               | `lightweight-charts`                                          | tradingview/lightweight-charts (official) |
| Drawing tools / custom series | `lightweight-charts-plugin-authoring`                         | tradingview/lightweight-charts (official) |
| React / Next.js perf          | `vercel-react-best-practices`                                 | vercel-labs/agent-skills                  |
| Next.js App Router            | `nextjs-app-router-patterns`                                  | wshobson/agents                           |
| TypeScript                    | `typescript-advanced-types`                                   | wshobson/agents                           |
| Design system                 | `tailwind-design-system`                                      | wshobson/agents                           |
| Monorepo                      | `turborepo-monorepo`                                          | giuseppe-trisciuoglio/developer-kit       |
| Realtime                      | `websocket-engineer`                                          | jeffallan/claude-skills                   |
| Postgres                      | `supabase-postgres-best-practices`                            | supabase/agent-skills                     |
| OHLCV storage                 | `setup-timescaledb-hypertables`, `timescaledb-hyperfunctions` | timescale/pg-aiguide (official)           |
| Cache / pub-sub               | `redis-core`                                                  | redis/agent-skills (official)             |
| Rust services / engine        | `rust-best-practices`, `rust-async-patterns`                  | apollographql/skills, wshobson/agents     |
| E2E / visual tests            | `playwright-best-practices`                                   | currents-dev                              |
| Billing                       | `stripe-best-practices`                                       | stripe/ai (official)                      |

Global (already installed): `impeccable`, `frontend-design`, `ui-ux-pro-max`, `emil-design-eng`, `design-reviewer`, `design-taste-frontend`, `dataviz`, `web-design-guidelines`, `find-skills`.

Gaps with no good registry skill (write our own with `skill-creator` when we reach them): script-language compiler/VM, technical-indicator golden testing, market-data vendor adapters.
