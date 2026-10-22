# Agent operations

Nextinstock exposes a local JSON API and a CLI suitable for a tool call. Start the app and watcher with `npm run start:local`; the service binds to loopback. The public hosted site blocks operational routes.

```bash
npm run --silent agent -- schema
npm run --silent agent -- status
npm run --silent agent -- tasks.list
npm run --silent agent -- task.plan --input '{"taskId":"TASK_ID"}'
```

`schema` emits versioned JSON input schemas, HTTP mappings, and side-effect categories without requiring a running server. The same contract is available at `GET /api/system/schema`. CLI input is validated with the schemas used by the HTTP handlers. Use `--input-file` or `--input -` for larger payloads. Use `--base-url` or `NEXTINSTOCK_API_URL` for another loopback port; remote origins and redirects are rejected.

The [operations skill](../skills/nextinstock-operations/SKILL.md) contains the operating workflow. To make it discoverable in a local agent, install or link that folder in the agent's skills directory. Installation guidance remains in [INSTALL_WITH_AI.md](../INSTALL_WITH_AI.md).

## Safe retries

Local mutation endpoints require `Idempotency-Key`; the CLI accepts it as `--request-id`. Repeated deliveries of the same ID and payload replay the original result. Different input with the same ID returns `409 IDEMPOTENCY_CONFLICT`. Changes and the completed receipt are committed in one SQLite transaction, including multi-copy additions and combined task edits. A failed mutation leaves neither partial edits nor a completed receipt. Receipts are retained with the task ledger, so retain that ledger during updates.

Generate one ID per intended operation and retain it after a timeout. Do not generate a replacement ID for an uncertain delivery. Read task state after a replay because its receipt describes the original result.

## Review and execution

`task.plan` reads the current eBay listing and does not revise it. The response includes a `planToken` describing the sale, physical copy, content, price, write mode, and effective release timing.

`task.check` processes a task and may write to eBay when live writes are authorized. Live calls require `allowLive: true` and that exact `planToken`; changed inputs return `409 STALE_PLAN` before a revision. The background worker still requires both live mode and a locally saved eBay write grant.

For copies requiring seller approval, the check returns `awaiting_approval` and an approval object containing `runId`, `copyId`, and `planToken`. Send those exact values to `task.approve`. Approval only records consent. The next worker check validates that the approved plan still matches. A changed queue or listing cannot transfer approval to another copy.

Pause and resume use `POST /api/tasks/{taskId}/pause` and `/resume`. Paused tasks cannot be executed by a manual check and adding stock does not unpause them. An active handoff must finish or release its lease before monitoring can be changed. An unconfirmed handoff must be reconciled before editing the affected copy or queue; it can still be paused.

## Worker health and failures

`GET /api/system/status` includes `worker.running`, `worker.healthy`, and instance heartbeats. A continuous worker updates its heartbeat every five seconds; a heartbeat expires after twenty seconds or when its process is gone. One-off ticks and stopped workers never claim continuous monitoring. Last tick times and task failures are reported separately.

```bash
npm run --silent worker:once -- --json
```

The worker returns nonzero if any task fails. The CLI emits one JSON object and uses exit codes 0 (success), 1 (operation failure or uncertain delivery), and 2 (invalid invocation). API failures include `error`, `code`, and `retryable`. A network timeout during a live check does not prove eBay rejected the revision: inspect the listing and ledger before retrying. eBay calls have a bounded timeout, and subsequent worker checks reconcile accepted revisions before reissuing them.

The CLI does not install a daemon, enable live writes, or claim the Mac remains awake. Agents starting the service should keep its process alive and verify the heartbeat. Local tests and a clean build do not prove a live eBay handoff.
