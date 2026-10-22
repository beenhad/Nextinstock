import { copyPatchSchema } from "@/lib/agent-contract";
import { moveQueuedCopy, removeQueuedCopy, updateQueuedCopyDetails, updateQueuedCopyPrice } from "@/lib/server/database";
import { beginMutation, readJson } from "@/lib/server/api-mutation";
import { parseTargetPrice } from "@/lib/server/price";
import { errorResponse } from "@/lib/server/operation-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Params = { params: Promise<{ taskId: string; copyId: string }> };

export async function PATCH(request: Request, context: Params) {
  try {
    const { taskId, copyId } = await context.params;
    const input = copyPatchSchema.parse(await readJson(request));
    const mutation = await beginMutation(request, `copies:update:${taskId}:${copyId}`, input);
    if (mutation.replay) return mutation.replay;
    return mutation.commit(() => {
      const task = input.action === "price" ? updateQueuedCopyPrice(taskId, copyId, parseTargetPrice(input.targetPrice === null ? null : String(input.targetPrice)))
        : input.action === "move" ? moveQueuedCopy(taskId, copyId, input.direction)
          : updateQueuedCopyDetails(taskId, copyId, input);
      return { task };
    });
  } catch (error) { return errorResponse(error); }
}

export async function DELETE(request: Request, context: Params) {
  try {
    const { taskId, copyId } = await context.params;
    const mutation = await beginMutation(request, `copies:remove:${taskId}:${copyId}`, {});
    if (mutation.replay) return mutation.replay;
    return mutation.commit(() => ({ task: removeQueuedCopy(taskId, copyId) }));
  } catch (error) { return errorResponse(error); }
}
