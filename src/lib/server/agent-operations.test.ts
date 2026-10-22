import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { HandoffApproval, RestockTask, WorkerHeartbeat } from "@/lib/types";

test("agent operations preserve inventory and approval identity across failures and retries", async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "nextinstock-agent-test-"));
  process.env.NEXTINSTOCK_DATA_DIR = directory;
  process.env.NEXTINSTOCK_EBAY_WRITE_MODE = "dry-run";
  process.env.EBAY_APP_ID = "fixture";
  process.env.EBAY_CERT_ID = "fixture";
  process.env.EBAY_REFRESH_TOKEN = "fixture";
  delete process.env.SELLERMAID_ENV_FILE;
  delete process.env.VERCEL;
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("/identity/v1/oauth2/token")) return Response.json({ access_token: "fixture", expires_in: 7200 });
    const call = new Headers(init?.headers).get("X-EBAY-API-CALL-NAME") ?? "unknown";
    calls.push(call);
    if (call === "GetUserPreferences") return new Response("<Response><Ack>Success</Ack><OutOfStockControlPreference>true</OutOfStockControlPreference></Response>");
    if (call !== "GetItem") throw new Error(`Test blocked an unexpected external write: ${call}`);
    const itemId = String(init?.body).match(/<ItemID>(\d+)<\/ItemID>/)?.[1];
    return new Response(`<Response><Ack>Success</Ack><Item><ItemID>${itemId}</ItemID><Title>Fixture copy</Title>
      <ListingType>FixedPriceItem</ListingType><ListingDuration>GTC</ListingDuration><ConditionID>3000</ConditionID>
      <ConditionDescription>Fixture condition</ConditionDescription><Quantity>1</Quantity>
      <PictureDetails><PictureURL>https://i.ebayimg.com/fixture.jpg</PictureURL></PictureDetails>
      <SellingStatus><ListingStatus>Active</ListingStatus><QuantitySold>1</QuantitySold><CurrentPrice currencyID="USD">29.99</CurrentPrice></SellingStatus>
      </Item></Response>`);
  };
  t.after(() => { globalThis.fetch = originalFetch; rmSync(directory, { recursive: true, force: true }); });

  const tasks = await import("../../app/api/tasks/route");
  const copies = await import("../../app/api/tasks/[taskId]/copies/route");
  const edit = await import("../../app/api/tasks/[taskId]/route");
  const approve = await import("../../app/api/tasks/[taskId]/approve/route");
  const check = await import("../../app/api/tasks/[taskId]/check/route");
  const preview = await import("../../app/api/tasks/[taskId]/plan/route");
  const { getTask, listActivity, pauseTask, recordWorkerHeartbeat, workerHealth, updateQueuedCopyPrice } = await import("./database");
  const { processTask } = await import("./restock-worker");
  const { saveLocalEbayGrant } = await import("./config");

  function form(fields: Record<string, string>) {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.set(key, value);
    return body;
  }
  function request(body: unknown, key: string, method = "PATCH") {
    return new Request("http://localhost/api/test", { method, headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body) });
  }
  const created = await tasks.POST(new Request("http://localhost/api/tasks", { method: "POST", headers: { "Idempotency-Key": "create-1" }, body: form({ itemId: "900000000999", startEmpty: "true" }) }));
  assert.equal(created.status, 201);
  const task = (await created.json()).task as RestockTask;
  const context = { params: Promise.resolve({ taskId: task.id }) };
  const add = (key: string, reference = "PHYSICAL-1") => copies.POST(new Request("http://localhost/api/test", { method: "POST", headers: { "Idempotency-Key": key },
    body: form({ internalReference: reference, targetPrice: "29.99", needsApproval: "true" }) }), context);

  await t.test("an additive mutation requires an explicit request identity", async () => {
    const result = await copies.POST(new Request("http://localhost/api/test", { method: "POST", body: form({ internalReference: "missing-key" }) }), context);
    assert.equal(result.status, 400);
    assert.equal((await result.json()).code, "REQUEST_ID_REQUIRED");
    assert.equal(getTask(task.id)!.queuedCopies.length, 0);
  });

  await t.test("repeating a queue request replays its receipt without adding a second copy", async () => {
    assert.equal((await add("copy-1")).status, 201);
    const readCount = calls.length;
    const repeated = await add("copy-1");
    assert.equal(repeated.status, 201);
    assert.equal((await repeated.json()).replayed, true);
    assert.equal(calls.length, readCount, "replay does not require another external read");
    assert.equal(getTask(task.id)!.queuedCopies.length, 1);
    const conflict = await add("copy-1", "DIFFERENT-PHYSICAL-COPY");
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, "IDEMPOTENCY_CONFLICT");
  });

  await t.test("concurrent deliveries of one request commit one copy", async () => {
    const responses = await Promise.all([add("copy-2", "PHYSICAL-2"), add("copy-2", "PHYSICAL-2")]);
    assert.deepEqual(responses.map((response) => response.status), [201, 201]);
    const bodies = await Promise.all(responses.map((response) => response.json()));
    assert.equal(bodies.filter((body) => body.replayed).length, 1);
    assert.equal(getTask(task.id)!.queuedCopies.length, 2);
  });

  await t.test("a failed combined edit rolls back settings, prices, activity, and its receipt", async () => {
    const before = getTask(task.id)!;
    const eventCount = listActivity().length;
    const result = await edit.PATCH(request({ restockDelaySeconds: 120, order: ["missing-copy"] }, "bad-edit"), context);
    assert.equal(result.status, 409);
    assert.equal(getTask(task.id)!.restockDelaySeconds, before.restockDelaySeconds);
    assert.equal(listActivity().length, eventCount);
    const failedPrices = await edit.PATCH(request({ restockDelaySeconds: 180,
      prices: [{ copyId: before.queuedCopy!.id, targetPrice: 79.99 }, { copyId: "missing-copy", targetPrice: 99.99 }] }, "bad-price-batch"), context);
    assert.equal(failedPrices.ok, false);
    assert.equal(getTask(task.id)!.queuedCopy!.targetPrice, before.queuedCopy!.targetPrice);
    assert.equal(getTask(task.id)!.restockDelaySeconds, before.restockDelaySeconds);
    assert.equal(listActivity().length, eventCount);
    const corrected = await edit.PATCH(request({ restockDelaySeconds: 120 }, "bad-edit"), context);
    assert.equal(corrected.status, 200, "a rolled-back request does not consume its request ID");
  });

  let review: HandoffApproval;
  await t.test("inserting copies after an anchor is atomic, ordered, and replayable", async () => {
    const setup = await tasks.POST(new Request("http://localhost/api/tasks", { method: "POST", headers: { "Idempotency-Key": "insert-task" }, body: form({ itemId: "900000000997", startEmpty: "true" }) }));
    const target = (await setup.json()).task as RestockTask;
    const targetContext = { params: Promise.resolve({ taskId: target.id }) };
    const insert = (key: string, fields: Record<string, string>) => copies.POST(new Request("http://localhost/api/test", { method: "POST", headers: { "Idempotency-Key": key }, body: form(fields) }), targetContext);
    await insert("insert-seed", { internalReference: "BASE", count: "2" });
    const anchor = getTask(target.id)!.queuedCopies[0].id;
    const fields = { internalReference: "MIDDLE", count: "2", afterCopyId: anchor };
    const inserted = await insert("insert-middle", fields);
    assert.equal(inserted.status, 201);
    assert.deepEqual(getTask(target.id)!.queuedCopies.map((copy) => copy.internalReference), ["BASE-1", "MIDDLE-1", "MIDDLE-2", "BASE-2"]);
    assert.equal((await (await insert("insert-middle", fields)).json()).replayed, true);
    assert.equal(getTask(target.id)!.queuedCopies.length, 4);
    const eventCount = listActivity().length;
    const stale = await insert("insert-stale", { internalReference: "LOST", afterCopyId: "missing-anchor" });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, "QUEUE_CHANGED");
    assert.equal(getTask(target.id)!.queuedCopies.length, 4);
    assert.equal(listActivity().length, eventCount, "a rejected insertion leaves no copy or activity behind");
  });

  await t.test("reordering after review rejects the stale approval", async () => {
    const checked = await check.POST(request({}, "check-1", "POST"), context);
    const result = (await checked.json()).result;
    assert.equal(result.action, "awaiting_approval");
    review = result.plan.approval;
    const reordered = await edit.PATCH(request({ order: getTask(task.id)!.queuedCopies.map((copy) => copy.id).reverse() }, "reorder-1"), context);
    assert.equal(reordered.status, 200);
    const stale = await approve.POST(request(review, "approve-stale", "POST"), context);
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, "STALE_PLAN");
    const refreshed = await check.POST(request({}, "check-2", "POST"), context);
    review = (await refreshed.json()).result.plan.approval;
    assert.equal(review.copyId, getTask(task.id)!.queuedCopy!.id);
  });

  await t.test("a valid approval is repeatable but cannot authorize a later price change", async () => {
    const approved = await approve.POST(request(review, "approve-valid", "POST"), context);
    assert.equal(approved.status, 200);
    const repeated = await approve.POST(request(review, "approve-valid", "POST"), context);
    assert.equal((await repeated.json()).replayed, true);
    updateQueuedCopyPrice(task.id, review.copyId, 44.99);
    const outcome = await processTask(task.id);
    assert.equal(outcome.action, "awaiting_approval");
    assert.notEqual(outcome.plan!.approval!.planToken, review.planToken);
  });

  await t.test("paused tasks cannot run a manual check or be unpaused by queuing stock", async () => {
    pauseTask(task.id, true);
    const reads = calls.length;
    assert.equal((await processTask(task.id)).action, "skipped");
    assert.equal(calls.length, reads);
    assert.equal((await add("paused-copy", "PAUSED-COPY")).status, 201);
    assert.equal(getTask(task.id)!.status, "paused");
    const emptyResponse = await tasks.POST(new Request("http://localhost/api/tasks", { method: "POST", headers: { "Idempotency-Key": "create-paused-empty" },
      body: form({ itemId: "900000000998", startEmpty: "true" }) }));
    const emptyTask = (await emptyResponse.json()).task as RestockTask;
    pauseTask(emptyTask.id, true);
    const emptyContext = { params: Promise.resolve({ taskId: emptyTask.id }) };
    const queued = await copies.POST(new Request("http://localhost/api/test", { method: "POST", headers: { "Idempotency-Key": "first-paused-copy" },
      body: form({ internalReference: "FIRST-PAUSED-COPY" }) }), emptyContext);
    assert.equal(queued.status, 201);
    assert.equal(getTask(emptyTask.id)!.status, "paused", "adding the first copy must not resume an empty paused task");
    pauseTask(task.id, false);
    assert.equal(getTask(task.id)!.status, "active");
  });

  await t.test("plan reads never revise eBay and live execution requires that exact plan", async () => {
    process.env.NEXTINSTOCK_EBAY_WRITE_MODE = "live";
    saveLocalEbayGrant("fixture", ["https://api.ebay.com/oauth/api_scope/sell.inventory"]);
    const result = await preview.GET(new Request("http://localhost/api/test"), context);
    assert.equal(result.status, 200);
    const plan = (await result.json()).plan;
    assert.ok(plan.planToken);
    const missingConsent = await check.POST(request({}, "live-no-consent", "POST"), context);
    assert.equal(missingConsent.status, 409);
    assert.equal((await missingConsent.json()).code, "LIVE_CONFIRMATION_REQUIRED");
    updateQueuedCopyPrice(task.id, getTask(task.id)!.queuedCopy!.id, 49.99);
    const stale = await check.POST(request({ allowLive: true, planToken: plan.planToken }, "live-stale", "POST"), context);
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, "STALE_PLAN");
    assert.ok(calls.every((call) => ["GetItem", "GetUserPreferences"].includes(call)));
    process.env.NEXTINSTOCK_EBAY_WRITE_MODE = "dry-run";
  });

  await t.test("worker once emits JSON and exits unsuccessfully when a task fails", () => {
    const child = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/restock-worker.ts", "--once", "--json"], {
      cwd: process.cwd(), encoding: "utf8", timeout: 15000,
      env: { ...process.env, NEXTINSTOCK_DATA_DIR: directory, NEXTINSTOCK_EBAY_WRITE_MODE: "dry-run", SELLERMAID_ENV_FILE: "", EBAY_APP_ID: "", EBAY_CERT_ID: "", EBAY_REFRESH_TOKEN: "" },
    });
    assert.equal(child.status, 1, child.stderr);
    const output = JSON.parse(child.stdout);
    assert.equal(output.ok, false);
    assert.equal(output.error.code, "WORKER_TICK_FAILED");
    assert.ok(output.results.some((result: { action: string }) => result.action === "failed"));
    assert.equal(workerHealth().running, false, "one manual tick does not claim there is a continuous watcher");
  });

  await t.test("worker health distinguishes a live watcher from stopped or stale heartbeats", () => {
    const heartbeat: WorkerHeartbeat = { instanceId: "health-test", pid: process.pid, mode: "continuous", state: "running",
      startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(), lastTickStartedAt: null,
      lastTickFinishedAt: null, lastError: null, checkedTasks: 0, failedTasks: 0 };
    recordWorkerHeartbeat(heartbeat);
    assert.equal(workerHealth().healthy, true);
    assert.equal(workerHealth(Date.now() + 21000).running, false);
    recordWorkerHeartbeat({ ...heartbeat, lastError: "A task failed" });
    assert.equal(workerHealth().healthy, false);
    recordWorkerHeartbeat({ ...heartbeat, state: "stopped" });
    assert.equal(workerHealth().running, false);
  });

  await t.test("CLI exposes schemas without a server and rejects ambiguous mutation invocations", () => {
    const command = ["node_modules/tsx/dist/cli.mjs", "scripts/nextinstock.ts"];
    const schema = spawnSync(process.execPath, [...command, "schema"], { encoding: "utf8", timeout: 15000 });
    assert.equal(schema.status, 0, schema.stderr);
    assert.ok(JSON.parse(schema.stdout).contract.operations["task.approve"].inputSchema);
    const invalid = spawnSync(process.execPath, [...command, "task.pause", "--input", JSON.stringify({ taskId: task.id })], { encoding: "utf8", timeout: 15000 });
    assert.equal(invalid.status, 2);
    assert.equal(JSON.parse(invalid.stdout).error.code, "INVALID_INVOCATION");
  });
});
