---
name: AI provider guardrails
description: How market analysis behaves when the user's external AI provider is unavailable or out of credit.
---

The market analyst is advisory only: it receives quantitative context, has no trading tools, and returns a neutral contribution when the provider is unavailable. Authentication or credit failures trigger a temporary cooldown rather than repeated calls.

**Why:** A provider outage must not block market reads or create noisy repeated failures, and an LLM must never be able to place orders.

**How to apply:**
- Keep broker/risk logic authoritative over any AI score.
- Treat missing credentials, 401, and 429 as unavailable analysis.
- Preserve technical signals and safe read-only behavior during the cooldown.