import { randomUUID } from "node:crypto";
import { copyAddSchema } from "@/lib/agent-contract";
import { MAX_QUEUED_COPIES, addQueuedCopy, getTask, reorderQueuedCopies } from "@/lib/server/database";
import { beginMutation, formFields } from "@/lib/server/api-mutation";
import { fetchListing } from "@/lib/server/ebay";
import { discardStoredImages, storeTaskImages, type StoredImage } from "@/lib/server/storage";
import { parseTargetPrice } from "@/lib/server/price";
import { errorResponse, OperationError } from "@/lib/server/operation-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ taskId: string }> }) {
  const images: StoredImage[] = [];
  let saved = false;
  try {
    const { taskId } = await context.params;
    const form = await request.formData();
    const input = copyAddSchema.parse(formFields(form));
    const mutation = await beginMutation(request, `copies:add:${taskId}`, form);
    if (mutation.replay) return mutation.replay;
    const current = getTask(taskId);
    if (!current) throw new OperationError("NOT_FOUND", "Task not found", 404);
    const files = form.getAll("photos").filter((file): file is File => file instanceof File);
    const count = input.count ?? 1;
    if (files.length && count !== 1) throw new OperationError("INVALID_INPUT", "A copy with its own photos must be added one at a time");
    if (current.queuedCopies.length + count > MAX_QUEUED_COPIES) throw new OperationError("QUEUE_FULL", `A listing can line up at most ${MAX_QUEUED_COPIES} copies`);
    const conditionDescription = input.conditionDescription?.trim() ?? "";
    if (!current.variationKey && files.length && !conditionDescription) throw new OperationError("INVALID_INPUT", "Add the condition note for this copy");
    const toPrice = (value: string | number | null | undefined) => parseTargetPrice(value === undefined || value === null ? null : String(value));
    const prices = input.prices?.map(toPrice) ?? Array.from({ length: count }, () => toPrice(input.targetPrice));
    if (prices.length !== count) throw new OperationError("INVALID_INPUT", "Send one price per copy");
    const listing = await fetchListing(current.itemId);
    if (!listing.supported) throw new OperationError("UNSUPPORTED_LISTING", listing.unsupportedReasons.join(". "), 422);
    if (!current.variationKey && !files.length && !listing.imageUrls.length) throw new OperationError("INVALID_INPUT", "This listing has no photos to reuse. Add photos for this copy.");
    const entries: Array<{ copyId: string; images: StoredImage[]; internalReference: string; targetPrice: number | null }> = [];
    for (let index = 0; index < count; index += 1) {
      const copyId = randomUUID();
      const stored = files.length ? await storeTaskImages(taskId, copyId, files) : [];
      images.push(...stored);
      entries.push({ copyId, images: stored, internalReference: count > 1 || input.startIndex !== undefined
        ? `${input.internalReference}-${(input.startIndex ?? 1) + index}` : input.internalReference, targetPrice: prices[index] });
    }
    const response = mutation.commit(() => {
      let task = getTask(taskId);
      if (!task) throw new OperationError("NOT_FOUND", "Task not found", 404);
      const existingOrder = task.queuedCopies.map((copy) => copy.id);
      const anchor = input.afterCopyId ? existingOrder.indexOf(input.afterCopyId) : -1;
      if (input.afterCopyId && anchor < 0) throw new OperationError("QUEUE_CHANGED", "That copy is no longer queued. Refresh the listing and try again.", 409);
      for (const entry of entries) task = addQueuedCopy({ taskId, snapshot: listing, ...entry, conditionDescription,
        releaseDelaySeconds: input.releaseDelaySeconds, needsApproval: input.needsApproval, grade: input.grade });
      if (input.afterCopyId) task = reorderQueuedCopies(taskId, [...existingOrder.slice(0, anchor + 1), ...entries.map((entry) => entry.copyId), ...existingOrder.slice(anchor + 1)]);
      return { task };
    }, 201);
    saved = response.headers.get("Idempotency-Replayed") !== "true";
    return response;
  } catch (error) { return errorResponse(error); }
  finally { if (!saved) discardStoredImages(images); }
}
