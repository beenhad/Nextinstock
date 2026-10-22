import assert from "node:assert/strict";
import test from "node:test";
import { durationLabel, ebayItemId, listingState, validPriceInput } from "./tool-state";
import type { RestockTask } from "./types";

test("an armed listing only claims to be watching while its watcher is healthy", () => {
  const task = { status: "active", queuedCopies: [{}] } as RestockTask;
  assert.equal(listingState(task, false).label, "Ready · watcher offline");
  assert.equal(listingState(task, true).label, "Watching for a sale");
  assert.equal(listingState({ ...task, status: "paused" }, true).label, "Paused");
  assert.equal(listingState({ ...task, queuedCopies: [] }, true).label, "Queue empty");
  assert.equal(listingState({ ...task, status: "error" }, true).tone, "is-bad");
});

test("item lookup accepts listing URLs without combining their unrelated digits", () => {
  assert.equal(ebayItemId(" 266994813467 "), "266994813467");
  assert.equal(ebayItemId("https://www.ebay.com/itm/Game-2026/266994813467?var=123456789012"), "266994813467");
  assert.equal(ebayItemId("https://www.ebay.co.uk/itm/266994813467"), "266994813467");
  assert.equal(ebayItemId("https://example.com/itm/266994813467"), null);
  assert.equal(ebayItemId("https://ebay.com.evil.example/itm/266994813467"), null);
  assert.equal(ebayItemId("12345678"), null);
  assert.equal(ebayItemId("1234567890123456"), null);
});

test("the UI describes configured holds without rounding a short hold up to a minute", () => {
  assert.equal(durationLabel(15), "15 sec");
  assert.equal(durationLabel(60), "1 min");
  assert.equal(durationLabel(90), "1 min 30 sec");
  assert.equal(durationLabel(3600), "1 hr");
  assert.equal(durationLabel(86400), "1 day");
});

test("price editing keeps cents explicit and rejects unsupported numeric formats", () => {
  for (const value of ["", " .50 ", "15.", "0.01", "999999.99"]) assert.equal(validPriceInput(value), true, value);
  for (const value of ["0", "-2", "1e2", "0x10", "12.345", "1000000", "NaN", "..5"]) assert.equal(validPriceInput(value), false, value);
});
