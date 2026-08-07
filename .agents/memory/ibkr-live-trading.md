---
name: IBKR live trading architecture
description: How the IBKR Client Portal Gateway connects to this cloud-hosted app for live trading.
---

**The constraint:** This app runs on Replit (cloud). The IBKR Client Portal Gateway runs on the user's local machine at `https://localhost:5000`. They can't communicate directly.

**Why:** IBKR's Client Portal API is a locally-running Java gateway that handles authentication and forwards API calls to IBKR's servers. There is no cloud-hosted IBKR API equivalent for retail accounts.

**Solutions:**
1. **ngrok tunnel (easiest):** User runs `ngrok http https://localhost:5000` on their machine → gets a public URL → enters that as Gateway URL in Config. Free tier works.
2. **VPS deploy (most stable):** Deploy this app to a VPS (DigitalOcean, AWS, etc.) and install the IBKR gateway on the same server. No tunnel needed.

**How to apply:**
- The Config page already has a step-by-step guide (tap "Ver guía" in the amber panel)
- `artifacts/api-server/src/lib/ibkr-client.ts` — real IBKR Client Portal API client (IBKRClient class)
- `artifacts/api-server/src/routes/config.ts` — `/config/ibkr/test` endpoint: paper mode = simulated, live mode = real IBKR gateway call
- The IBKR gateway uses self-signed certs; `ibkr-client.ts` disables TLS verification for localhost calls via a custom `https.Agent`
- Session auth: user must log in to the gateway URL in their browser; the test endpoint checks `POST /iserver/auth/status` and tells the user if not authenticated
