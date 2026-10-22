import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

test("accepted restocks reconcile after a lost confirmation without issuing another revision", async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "nextinstock-recovery-test-"));
  process.env.NEXTINSTOCK_DATA_DIR = directory;
  process.env.NEXTINSTOCK_EBAY_WRITE_MODE = "live";
  process.env.EBAY_APP_ID = "fixture";
  process.env.EBAY_CERT_ID = "fixture";
  process.env.EBAY_REFRESH_TOKEN = "fixture";
  delete process.env.SELLERMAID_ENV_FILE;
  delete process.env.VERCEL;
  const originalFetch = globalThis.fetch;
  const state = new Map<string, { variation: boolean; available: number; sold: number; price: number; writes: number; loseConfirmation: boolean }>();
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("/identity/v1/oauth2/token")) return Response.json({ access_token: "fixture", expires_in: 7200 });
    const call = new Headers(init?.headers).get("X-EBAY-API-CALL-NAME");
    if (call === "GetUserPreferences") return new Response("<Response><Ack>Success</Ack><OutOfStockControlPreference>true</OutOfStockControlPreference></Response>");
    const xml = String(init?.body);
    const itemId = xml.match(/<ItemID>(\d+)<\/ItemID>/)?.[1] ?? "";
    const item = state.get(itemId);
    assert.ok(item, `Unexpected fixture item ${itemId}`);
    assert.ok(init?.signal, "every eBay request has a bounded cancellation signal");
    if (call === "ReviseFixedPriceItem") {
      item.writes += 1;
      item.available = Number(xml.match(/<Quantity>(\d+)<\/Quantity>/)?.[1]);
      const price = xml.match(/<StartPrice[^>]*>([\d.]+)<\/StartPrice>/)?.[1];
      if (price) item.price = Number(price);
      item.loseConfirmation = item.available === 1;
      return new Response("<Response><Ack>Success</Ack></Response>");
    }
    assert.equal(call, "GetItem", "fixtures block all other outbound operations");
    if (item.loseConfirmation) { item.loseConfirmation = false; throw new Error("Fixture lost the post-revision confirmation"); }
    const variation = item.variation ? `<Variations><Variation><SKU>FIXTURE</SKU><StartPrice currencyID="USD">${item.price}</StartPrice>
      <Quantity>${item.sold + item.available}</Quantity><SellingStatus><QuantitySold>${item.sold}</QuantitySold></SellingStatus>
      <VariationSpecifics><NameValueList><Name>Color</Name><Value>Orange</Value></NameValueList></VariationSpecifics></Variation></Variations>` : "";
    return new Response(`<Response><Ack>Success</Ack><Item><ItemID>${itemId}</ItemID><Title>Recovery fixture</Title>
      <ListingType>FixedPriceItem</ListingType><ListingDuration>GTC</ListingDuration><ConditionID>3000</ConditionID>
      <ConditionDescription>Fixture condition</ConditionDescription><Quantity>${item.sold + item.available}</Quantity>
      <PictureDetails><PictureURL>https://i.ebayimg.com/fixture.jpg</PictureURL></PictureDetails>
      <SellingStatus><ListingStatus>Active</ListingStatus><QuantitySold>${item.sold}</QuantitySold><CurrentPrice currencyID="USD">${item.price}</CurrentPrice></SellingStatus>
      ${variation}</Item></Response>`);
  };
  t.after(() => { globalThis.fetch = originalFetch; rmSync(directory, { recursive: true, force: true }); });
  const { saveLocalEbayGrant } = await import("./config");
  const { fetchListing } = await import("./ebay");
  const { createTask, addQueuedCopy, getOrCreateHandoffRun, getTask, scheduleHandoffRun, updateQueuedCopyPrice, reorderQueuedCopies, pauseTask } = await import("./database");
  const { processTask } = await import("./restock-worker");
  saveLocalEbayGrant("fixture", ["https://api.ebay.com/oauth/api_scope/sell.inventory"]);

  for (const variation of [false, true]) {
    await t.test(variation ? "variation handoff" : "single-item handoff", async () => {
      const itemId = variation ? "900000000802" : "900000000801";
      state.set(itemId, { variation, available: 0, sold: 3, price: 29.99, writes: 0, loseConfirmation: false });
      const snapshot = await fetchListing(itemId);
      assert.equal(snapshot.supported, true);
      const task = createTask({ taskId: `task-${itemId}`, copyId: `first-${itemId}`, snapshot,
        variationKey: snapshot.variations[0]?.key, internalReference: "FIRST", conditionDescription: "Fixture condition", targetPrice: 34.99, images: [] });
      addQueuedCopy({ taskId: task.id, copyId: `second-${itemId}`, snapshot, internalReference: "SECOND", conditionDescription: "Fixture condition", targetPrice: 39.99, images: [] });
      const run = getOrCreateHandoffRun(task.id, 3);
      assert.equal((await processTask(task.id, { allowLive: false })).action, "dry_run_ready");
      assert.equal(state.get(itemId)!.writes, 0, "the caller's read-only constraint survives live configuration");
      scheduleHandoffRun(run.id, "2000-01-01T00:00:00.000Z");
      const first = await processTask(task.id);
      assert.equal(first.action, "failed");
      const writes = state.get(itemId)!.writes;
      assert.equal(writes, variation ? 1 : 2);
      assert.equal(state.get(itemId)!.available, 1, "the external fixture accepted the revision");
      assert.equal(getTask(task.id)!.queuedCopy!.internalReference, "FIRST", "an unconfirmed copy is not consumed");
      assert.throws(() => updateQueuedCopyPrice(task.id, `first-${itemId}`, 40), /unconfirmed/);
      assert.throws(() => reorderQueuedCopies(task.id, [`second-${itemId}`, `first-${itemId}`]), /unconfirmed/);
      pauseTask(task.id, true);
      assert.equal((await processTask(task.id)).action, "skipped");
      pauseTask(task.id, false);
      const recovered = await processTask(task.id);
      assert.equal(recovered.action, "restocked");
      assert.equal(state.get(itemId)!.writes, writes, "reconciliation must not publish a duplicate unit");
      assert.equal(getTask(task.id)!.queuedCopy!.internalReference, "SECOND");
      assert.equal((await processTask(task.id)).action, "waiting_for_sale");
      assert.equal(state.get(itemId)!.writes, writes);
    });
  }
});
