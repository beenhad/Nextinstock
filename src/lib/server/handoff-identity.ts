import { createHash } from "node:crypto";
import type { ListingSnapshot, RestockTask } from "@/lib/types";
import { ebayWriteMode, restockDelaySeconds } from "./config";

/** A review is valid only for this sale, copy, content, price, and release policy. */
export function handoffPlanToken(task: RestockTask, listing: ListingSnapshot = task.listing): string {
  const copy = task.queuedCopy;
  const selected = listing.variations.find((variation) => variation.key === task.variationKey) ?? listing;
  return createHash("sha256").update(JSON.stringify({
    taskId: task.id,
    itemId: task.itemId,
    variationKey: task.variationKey,
    writeMode: ebayWriteMode(),
    trigger: [task.armedQuantitySold, selected.quantitySold, selected.quantityAvailable],
    copy: copy ? {
      id: copy.id,
      reference: copy.internalReference,
      conditionId: copy.conditionId ?? listing.conditionId,
      conditionDescription: copy.conditionDescription.trim() || listing.conditionDescription?.trim() || "",
      photos: copy.photos.length ? copy.photos.map((photo) => photo.sha256) : selected.imageUrls,
      targetPrice: copy.targetPrice ?? selected.price,
      currency: selected.currency,
      delaySeconds: restockDelaySeconds(copy.releaseDelaySeconds ?? task.restockDelaySeconds),
      needsApproval: copy.needsApproval,
    } : null,
  })).digest("hex");
}
