# Skills map

Project skills live in `.claude/skills/` (pinned in `skills-lock.json`; restore with `npx skills experimental_install`).

| Area                        | Skill                                                         | Source                                    |
| --------------------------- | ------------------------------------------------------------- | ----------------------------------------- |
| React / Next.js perf        | `vercel-react-best-practices`                                 | vercel-labs/agent-skills                  |
| Next.js App Router          | `nextjs-app-router-patterns`                                  | wshobson/agents                           |
| TypeScript                  | `typescript-advanced-types`                                   | wshobson/agents                           |
| Design system               | `tailwind-design-system`                                      | wshobson/agents                           |
| **UI/UX build (combined)**  | `design-builder`                                              | project (orchestrates four sources below) |
| **UI/UX review (combined)** | `design-reviewer`                                             | project (impeccable + Emil + tasteskill)  |
| Monorepo                    | `turborepo-monorepo`                                          | giuseppe-trisciuoglio/developer-kit       |
| Realtime                    | `websocket-engineer`                                          | jeffallan/claude-skills                   |
| Postgres                    | `supabase-postgres-best-practices`                            | supabase/agent-skills                     |
| OHLCV storage               | `setup-timescaledb-hypertables`, `timescaledb-hyperfunctions` | timescale/pg-aiguide (official)           |
| Cache / pub-sub             | `redis-core`                                                  | redis/agent-skills (official)             |
| Rust services / engine      | `rust-best-practices`, `rust-async-patterns`                  | apollographql/skills, wshobson/agents     |
| E2E / visual tests          | `playwright-best-practices`                                   | currents-dev                              |
| Billing                     | `stripe-best-practices`                                       | stripe/ai (official)                      |

### Design stack (global, Cursor + Claude Code)

Installed under `~/.agents/skills/` and linked into Cursor. Prefer the **combined** skills for product UI:

| Role                             | Skill                                         | Source                               |
| -------------------------------- | --------------------------------------------- | ------------------------------------ |
| Orchestrator — build             | `design-builder` (project `.claude/skills/`)  | local                                |
| Orchestrator — review            | `design-reviewer` (project `.claude/skills/`) | local                                |
| Mode / craft / polish            | `impeccable`                                  | pbakaus/impeccable                   |
| UX rules / palettes / charts     | `ui-ux-pro-max`                               | nextlevelbuilder/ui-ux-pro-max-skill |
| Visual direction / anti-defaults | `frontend-design`                             | anthropics/skills                    |
| Anti-slop copy & layout          | `design-taste-frontend`                       | leonxlnx/taste-skill                 |
| Motion / interaction feel        | `emil-design-eng`, `review-animations`        | emilkowalski/skills                  |

**When to load what:** product UI edits → `design-builder`; critique only → `design-reviewer`. Do not load all four source skills raw for routine work — the combiners already route by mode (Operate vs Persuade).

Other globals: `web-design-guidelines`, `ux-heuristics`, `find-skills`, `design-flow`.

Gaps with no good registry skill (write our own with `skill-creator` when we reach them): script-language compiler/VM, technical-indicator golden testing, market-data vendor adapters.
