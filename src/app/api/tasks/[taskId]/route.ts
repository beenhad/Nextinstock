import { NextResponse } from "next/server";
import { taskPatchSchema } from "@/lib/agent-contract";
import { getTask, updateTask } from "@/lib/server/database";
import { beginMutation, readJson } from "@/lib/server/api-mutation";
import { parseTargetPrice } from "@/lib/server/price";
import { errorResponse, OperationError } from "@/lib/server/operation-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ taskId: string }> };

export async function GET(_request: Request, context: Context) {
  try {
    const task = getTask((await context.params).taskId);
    if (!task) throw new OperationError("NOT_FOUND", "Task not found", 404);
    return NextResponse.json({ task }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}

export async function PATCH(request: Request, context: Context) {
  try {
    const { taskId } = await context.params;
    const input = taskPatchSchema.parse(await readJson(request));
    const mutation = await beginMutation(request, `tasks:update:${taskId}`, input);
    if (mutation.replay) return mutation.replay;
    return mutation.commit(() => ({ task: updateTask(taskId, { ...input,
      prices: input.prices?.map((entry) => ({ copyId: entry.copyId, targetPrice: parseTargetPrice(entry.targetPrice === null ? null : String(entry.targetPrice)) })),
    }) }));
  } catch (error) { return errorResponse(error); }
}
