import { NextResponse } from "next/server";
import { getTask } from "@/lib/server/database";
import { buildRestockPlan } from "@/lib/server/restock-worker";
import { fetchListing } from "@/lib/server/ebay";
import { errorResponse, OperationError } from "@/lib/server/operation-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await context.params;
    const task = getTask(taskId);
    if (!task) throw new OperationError("NOT_FOUND", "Task not found", 404);
    const listing = await fetchListing(task.itemId);
    return NextResponse.json({ plan: buildRestockPlan(task, listing), listing }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
