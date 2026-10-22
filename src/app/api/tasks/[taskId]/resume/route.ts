import { controlTask } from "@/lib/server/task-control";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ taskId: string }> }) {
  return controlTask(request, (await context.params).taskId, false);
}
