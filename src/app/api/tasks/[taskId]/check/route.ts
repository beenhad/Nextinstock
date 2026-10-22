import { NextResponse } from "next/server";
import { processTask } from "@/lib/server/restock-worker";
import { checkSchema } from "@/lib/agent-contract";
import { readJson } from "@/lib/server/api-mutation";
import { systemStatus } from "@/lib/server/config";
import { errorResponse, OperationError } from "@/lib/server/operation-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await context.params;
    const input = checkSchema.parse(await readJson(request));
    if ((systemStatus().liveWritesAuthorized || input.allowLive) && (!input.allowLive || !input.planToken)) {
      throw new OperationError("LIVE_CONFIRMATION_REQUIRED", "Live checks require allowLive=true and the reviewed planToken. Use the plan endpoint for a read-only preview.", 409);
    }
    const result = await processTask(taskId, { expectedPlanToken: input.planToken, allowLive: input.allowLive === true });
    return NextResponse.json(result.action === "failed"
      ? { result, error: result.message, code: "RESTOCK_FAILED", retryable: true }
      : { result }, { status: result.action === "failed" ? 502 : 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
