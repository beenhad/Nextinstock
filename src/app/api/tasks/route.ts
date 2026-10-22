import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { taskCreateSchema } from "@/lib/agent-contract";
import { createTask, listTasks } from "@/lib/server/database";
import { beginMutation, formFields } from "@/lib/server/api-mutation";
import { fetchListing } from "@/lib/server/ebay";
import { discardStoredImages, storeTaskImages, type StoredImage } from "@/lib/server/storage";
import { parseTargetPrice } from "@/lib/server/price";
import { errorResponse, OperationError } from "@/lib/server/operation-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try { return NextResponse.json({ tasks: listTasks() }, { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  let images: StoredImage[] = [];
  let saved = false;
  try {
    const form = await request.formData();
    const input = taskCreateSchema.parse(formFields(form));
    const mutation = await beginMutation(request, "tasks:create", form);
    if (mutation.replay) return mutation.replay;
    if (!input.startEmpty && !input.internalReference) throw new OperationError("INVALID_INPUT", "Add an internal copy reference");
    const targetPrice = parseTargetPrice(input.targetPrice === undefined || input.targetPrice === null ? null : String(input.targetPrice));
    const listing = await fetchListing(input.itemId);
    if (!listing.supported) throw new OperationError("UNSUPPORTED_LISTING", listing.unsupportedReasons.join(". "), 422);
    const variationKey = input.variationKey ?? null;
    if (listing.variations.length && !listing.variations.some((variation) => variation.key === variationKey)) throw new OperationError("INVALID_VARIATION", "Select a valid variation");
    if (!listing.variations.length && variationKey) throw new OperationError("INVALID_VARIATION", "This listing has no variations");
    const files = form.getAll("photos").filter((file): file is File => file instanceof File);
    const conditionDescription = input.conditionDescription?.trim() ?? "";
    if (!input.startEmpty && !variationKey && files.length && !conditionDescription) throw new OperationError("INVALID_INPUT", "Add the condition note for this copy");
    if (!input.startEmpty && !variationKey && !files.length && !listing.imageUrls.length) throw new OperationError("INVALID_INPUT", "This listing has no photos to reuse. Add photos for this copy.");
    const taskId = randomUUID();
    const copyId = input.startEmpty ? null : randomUUID();
    images = copyId && files.length ? await storeTaskImages(taskId, copyId, files) : [];
    const response = mutation.commit(() => ({ task: createTask({ taskId, copyId, snapshot: listing, variationKey,
      internalReference: input.internalReference ?? "", conditionDescription, targetPrice, images }) }), 201);
    saved = response.headers.get("Idempotency-Replayed") !== "true";
    return response;
  } catch (error) { return errorResponse(error); }
  finally { if (!saved) discardStoredImages(images); }
}
