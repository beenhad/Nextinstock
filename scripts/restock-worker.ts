import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { pollSeconds, systemStatus } from "../src/lib/server/config";
import { processAllTasks } from "../src/lib/server/restock-worker";
import { recordWorkerHeartbeat } from "../src/lib/server/database";
import { operationError } from "../src/lib/server/operation-error";
import { setEbayWorkerShutdownSignal } from "../src/lib/server/ebay";
import type { WorkerHeartbeat, WorkerResult } from "../src/lib/types";

const runOnce = process.argv.includes("--once");
const json = process.argv.includes("--json");
const shutdown = new AbortController();
setEbayWorkerShutdownSignal(shutdown.signal);
const heartbeat: WorkerHeartbeat = {
  instanceId: randomUUID(), pid: process.pid, mode: runOnce ? "once" : "continuous", state: "running",
  startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(),
  lastTickStartedAt: null, lastTickFinishedAt: null, lastError: null, checkedTasks: 0, failedTasks: 0,
};

function beat() {
  heartbeat.heartbeatAt = new Date().toISOString();
  recordWorkerHeartbeat(heartbeat);
}

async function tick() {
  heartbeat.lastTickStartedAt = new Date().toISOString();
  beat();
  let results: WorkerResult[] = [];
  try {
    results = await processAllTasks(() => shutdown.signal.aborted);
    heartbeat.checkedTasks = results.length;
    heartbeat.failedTasks = results.filter((result) => result.action === "failed").length;
    heartbeat.lastError = results.filter((result) => result.action === "failed").map((result) => result.message).join("; ") || null;
  } catch (error) {
    heartbeat.failedTasks = 1;
    heartbeat.lastError = operationError(error).message;
  }
  heartbeat.lastTickFinishedAt = new Date().toISOString();
  beat();
  const ok = heartbeat.failedTasks === 0;
  if (json) console.log(JSON.stringify({ ok, results, error: ok ? null : { code: "WORKER_TICK_FAILED", message: heartbeat.lastError, retryable: true } }));
  else if (ok) console.log(`[${heartbeat.lastTickStartedAt}] checked ${results.length} task(s) ${results.map((result) => `${result.taskId}:${result.action}`).join(", ")}`);
  else console.error(`[${heartbeat.lastTickStartedAt}] worker tick failed: ${heartbeat.lastError}`);
  return ok;
}

async function main() {
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    const status = systemStatus();
    if (!json) console.log(`Nextinstock worker started (${status.writeMode}, ${status.pollSeconds}s, ${status.storagePath})`);
    beat();
    timer = setInterval(() => { try { beat(); } catch (error) { heartbeat.lastError = operationError(error).message; } }, 5000);
    do {
      const ok = await tick();
      if (runOnce) { if (!ok) process.exitCode = 1; break; }
      await sleep(pollSeconds() * 1000, undefined, { signal: shutdown.signal }).catch(() => undefined);
    } while (!shutdown.signal.aborted);
  } catch (error) {
    const failure = operationError(error);
    if (json) console.log(JSON.stringify({ ok: false, error: { code: failure.code, message: failure.message, retryable: failure.retryable } }));
    else console.error(failure.message);
    process.exitCode = 1;
  } finally {
    if (timer) clearInterval(timer);
    heartbeat.state = "stopped";
    try { beat(); } catch { /* The last heartbeat still expires after a crash. */ }
  }
}

process.on("SIGINT", () => shutdown.abort());
process.on("SIGTERM", () => shutdown.abort());
void main();
