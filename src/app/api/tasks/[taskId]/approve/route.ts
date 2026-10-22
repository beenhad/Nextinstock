import { approvalSchema } from "@/lib/agent-contract";
import { approveHandoffRun, getTask } from "@/lib/server/database";
import { beginMutation, readJson } from "@/lib/server/api-mutation";
import { errorResponse } from "@/lib/server/operation-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ taskId: string }> }) {
  try {
    const { taskId } = await context.params;
    const review = approvalSchema.parse(await readJson(request));
    const mutation = await beginMutation(request, `tasks:approve:${taskId}`, review);
    if (mutation.replay) return mutation.replay;
    return mutation.commit(() => {
      approveHandoffRun(taskId, review);
      return { approved: true, task: getTask(taskId) };
    });
  } catch (error) { return errorResponse(error); }
}
