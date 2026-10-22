---
name: nextinstock-operations
description: Inspect and manage a local Nextinstock eBay restock queue through its JSON CLI, including plans, copy edits, approvals, pause/resume, and worker health.
---

# Nextinstock operations

Use the seller's Nextinstock checkout as the working directory. Read `INSTALL_WITH_AI.md` for installation or updates; use this skill for ongoing operation. The tool runs locally and the public marketing site blocks operational endpoints.

## Discover and inspect

Run `npm run --silent agent -- schema` to obtain current operation names, JSON input schemas, side effects, and error semantics. This works without a running server. Run other operations against the local app started with `npm run start:local`. Use `--base-url http://127.0.0.1:<port>` for a different local port.

```bash
npm run --silent agent -- status
npm run --silent agent -- tasks.list
npm run --silent agent -- task.get --input '{"taskId":"TASK_ID"}'
npm run --silent agent -- task.plan --input '{"taskId":"TASK_ID"}'
```

Inspect write mode, live authorization, listing eligibility, the exact variation, the first physical copy, and worker health before changing a queue. `task.plan` reads the current listing without revising eBay. `status` alone does not prove eBay credentials are valid; use `listing.read` or a plan read. A successful manual worker tick does not prove a continuous watcher is running: check `status.worker.running` and `healthy` separately.

## Mutations and retries

For every mutation choose a unique `--request-id` and keep it with the exact input until delivery is confirmed. Pass JSON with `--input`, `--input-file`, or `--input -` for stdin. For photos, provide `photoPaths` in the operation's input; the CLI uploads local files.

```bash
npm run --silent agent -- copy.add --request-id 'COPY_OPERATION_UUID' \
  --input '{"taskId":"TASK_ID","internalReference":"COPY-007","count":1,"needsApproval":true}'
npm run --silent agent -- task.pause --request-id 'PAUSE_OPERATION_UUID' --input '{"taskId":"TASK_ID"}'
npm run --silent agent -- task.resume --request-id 'RESUME_OPERATION_UUID' --input '{"taskId":"TASK_ID"}'
```

After uncertain delivery of a local mutation, retry with the **same** request ID and input. A completed request replays its original receipt; query the task for its latest state afterward. `IDEMPOTENCY_CONFLICT` means that ID already belongs to different input. Do not invent a new ID to evade it.

`STALE_PLAN` requires reading and reviewing the changed plan. A task may be busy while a worker owns its execution lease; inspect status and retry later. `RECONCILIATION_REQUIRED` means a handoff is unconfirmed: inspect the plan and activity, then run an authorized check before editing the affected queue. A failed batch edit rolls back the entire edit.

Paused tasks stay paused when copies are added. Resume only when the seller's instruction authorizes monitoring again; an overdue restock can become eligible after resuming.

## Approval and live execution

Keep writes in dry-run during setup and verification. A request to fix or install the tool does not authorize changing a live eBay listing or enabling live mode. Preserve any existing, explicit authorization within its actual scope.

When a copy waits for approval, review its plan and use the returned `approval.runId`, `copyId`, and `planToken` as input to `task.approve`, together with `taskId`. Approval records the reviewed copy; it does not itself execute a handoff. The worker checks it next. A change to the sale, copy, content, price, write mode, or timing invalidates that approval. Do not approve a replacement plan merely to clear an error.

`task.check` can revise eBay when live writes are authorized. Such a call requires `allowLive: true` and the reviewed `planToken`. After an uncertain live execution, read eBay and activity before attempting another check. Do not substitute `task.check` for a read-only status or plan request.

Never request eBay credentials or Discord webhook URLs in chat, print them, or include them in CLI input. Those belong in the private local file or Settings UI.

## Report the result

Report the operation, returned task/copy identity, write mode, whether the worker is running, and any remaining blockers. CLI output is one JSON object; exit 0 means the operation succeeded, 1 means it failed or delivery is unconfirmed, and 2 means the invocation is invalid. `npm run --silent worker:once -- --json` also exits nonzero when any task fails.

A passed fixture test, dry-run plan, accepted revision, and independently confirmed live restock are separate evidence. Read back quantity, price, ordered photos, and condition on the exact listing or variation before claiming a live handoff succeeded.
