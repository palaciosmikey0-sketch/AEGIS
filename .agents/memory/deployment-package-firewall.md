---
name: Deployment package firewall
description: Replit publication installs the workspace dependency graph and can fail on an unused codegen tool blocked by the package firewall.
---

Keep tools used only for local code generation out of the dependencies installed during publication; invoke them explicitly when codegen is requested instead.

**Why:** Replit publication installs workspace packages before building artifacts. A blocked or unavailable codegen package can fail publication even when the runtime frontend and backend build successfully.

**How to apply:** When a publish build fails during package installation for a non-runtime tool, separate that tool from the workspace install graph before changing application code.