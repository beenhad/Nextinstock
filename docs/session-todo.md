# Session Todo

Updated: 2026-10-22 EDT

## Current state

- Branch `codex/agent-readiness` starts at current `origin/main`; the original checkout and its dirty files are preserved.
- Duplicate queue requests replay a persistent receipt; combined task edits and multi-copy additions commit atomically.
- Approval binds the reviewed sale and copy to its content, price, timing, and write mode. Changed plans are rejected.
- Pause/resume works through the API, CLI, and UI. Paused tasks cannot be checked manually or resumed by adding stock.
- Worker ticks report JSON and exit nonzero on failure. Continuous worker health includes fresh heartbeats, process liveness, last tick times, and failures; shutdown interrupts polling and bounded upstream requests.
- The schema-backed JSON CLI and `skills/nextinstock-operations` provide agent operation and retry guidance. Root `AGENTS.md` points agents to that entrypoint.
- Next.js is updated to 16.4.2. Existing explicitly configured SellerMaid credential reuse remains compatible.
- Changes are local to this worktree; the original checkout is preserved. No live eBay listing was revised.

## Verified

- 41 tests pass, including retry/concurrent delivery, rollback, approval invalidation, paused stock, worker exit codes/health, and recovery from accepted-but-unconfirmed single-item and variation revisions without duplicate writes.
- TypeScript, the production build, both skill validators, and `git diff --check` pass. The full dependency audit reports zero vulnerabilities.
- The built-server CLI passed status/list/get, pause/resume, replay, and failed-edit rollback checks with isolated fixture data.
- Browser checks confirmed the pause/resume controls and disabled checks on a paused listing. No console errors were captured.
- The combined app/worker launcher started successfully and stopped promptly; shutdown left the heartbeat stopped with no running worker.
- A hosted-mode simulation returned 404 for tool/API routes, including the new schema and pause routes, while the homepage returned 200.
- A read-only request using the existing credentials still succeeds. Configured listing `266994813467` is Completed with zero available and is correctly unsupported.

## Remaining operational proof

- Independently verify quantity, price, every ordered photo, and condition after a controlled live handoff.
- Verify seller-owned OAuth onboarding and Discord delivery before claiming those integrations are proven on a new installation.
