---
name: Autonomous market synchronization
description: Durable constraints for refreshing the PC-backed market universe from the cloud agent
---

Market synchronization must run as a backend worker through the configured AEGIS bridge, not as a frontend action. It should refresh the complete discovered universe, tolerate individual symbol failures, expose only aggregate/safe status, and persist a result in agent logs.

**Why:** The bridge and its market folder can be unavailable independently of the browser, and the autonomous trading loop needs fresh history even when no user has the dashboard open.

**How to apply:** Keep the worker on its own timer, use bounded concurrency, avoid logging credentials or market secrets, and preserve a manual trigger/status endpoint for diagnostics.