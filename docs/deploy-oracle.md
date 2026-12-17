# Deploy on Oracle Cloud (Docker)

Public stack: Next.js `:3000`, API `:4000`, gateway WebSocket `:4100`, TimescaleDB, Redis, ingest (+ alerts/broker in prod).

## 1. Oracle Cloud free VM

1. Create an account at [cloud.oracle.com](https://cloud.oracle.com) (Always Free eligible).
2. Create a **Compute → Instance**:
   - Image: **Ubuntu 22.04** (or 24.04)
   - Shape: **VM.Standard.A1.Flex** (Ampere) with ≥2 OCPU / 12 GB RAM if available, else an AMD micro
   - Assign a **public IP**
3. **Networking → VCN → Security List** (or NSG): ingress TCP **22**, **3000**, **4000**, **4100** from `0.0.0.0/0` (or your IP). Egress: allow all.
4. SSH in: `ssh -i <key> ubuntu@<PUBLIC_IP>`

On the VM, allow the same ports in `iptables`/`ufw` if enabled (`ufw allow 3000,4000,4100/tcp`).

## 2. Resend (account email)

1. Sign up at [resend.com](https://resend.com) → **API Keys** → create a key (`re_…`).
2. For real inboxes, **Domains** → add and verify your domain, then set `MAIL_FROM` to e.g. `Charting <noreply@yourdomain.com>`.
3. Until a domain is verified, `MAIL_FROM=Charting <onboarding@resend.dev>` only delivers to the Resend account owner’s email.

Production API **requires** `RESEND_API_KEY` (`NODE_ENV=production`).

## 3. Put the repo on the VM

```bash
sudo apt-get update && sudo apt-get install -y git curl
git clone <your-repo-url> chart && cd chart
```

Build `packages/engine-wasm/pkg` once (on this VM or copy from your machine):

```bash
# Option A — build on the VM (needs Node 24, pnpm, Rust, wasm-pack)
curl -fsSL https://get.pnpm.io/install.sh | sh -
# install rustup + wasm-pack, then:
pnpm install && pnpm wasm

# Option B — from your PC after pnpm wasm:
rsync -avz packages/engine-wasm/pkg/ ubuntu@<PUBLIC_IP>:~/chart/packages/engine-wasm/pkg/
```

## 4. Configure `.env`

```bash
cp .env.production.example .env
nano .env   # set PUBLIC_HOST, BETTER_AUTH_SECRET, RESEND_API_KEY
```

| Variable             | Value                                                            |
| -------------------- | ---------------------------------------------------------------- |
| `PUBLIC_HOST`        | VM public IP or DNS name (no `http://`)                          |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32`                                        |
| `RESEND_API_KEY`     | `re_…` from Resend                                               |
| `MAIL_FROM`          | Verified sender, or `Charting <onboarding@resend.dev>` for tests |

`WEB_ORIGIN` / `BETTER_AUTH_URL` / `NEXT_PUBLIC_*` use `${PUBLIC_HOST}` — Compose expands them.

## 5. Start the stack

```bash
bash scripts/oci-bootstrap.sh
```

Or manually:

```bash
docker compose --env-file .env -f docker-compose.yml -f docker-compose.prod.yml --profile full up -d --build
```

The API image runs Drizzle migrations on start (`RUN_DB_MIGRATE=1`). Open **http://\<PUBLIC_HOST\>:3000**.

## 6. Checks

```bash
curl -sS "http://127.0.0.1:4000/health"
curl -sS "http://127.0.0.1:4000/v1/quote?ticker=BINANCE:BTCUSDT" | head
docker compose --env-file .env logs -f api ingest gateway web
```

Sign up on the public URL — the OTP should arrive via Resend.

## Notes

- Rebuild the **web** image after changing `NEXT_PUBLIC_*` (they are baked in at build time).
- Local Docker without the prod file stays `NODE_ENV=development` (OTP logged as `123456`, Resend optional).
- Iran / Hub blocks: the Dockerfiles already prefer Arvan/DaoCloud mirrors; bootstrap retags `rust`/`node` from DaoCloud when needed.
- HTTPS is needed before real users sign up: see [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md#tls). It changes `WEB_ORIGIN`, `BETTER_AUTH_URL`, `NEXT_PUBLIC_*` and `TRUST_PROXY`.
- The API refuses to start on a public address without `NODE_ENV=production`.
