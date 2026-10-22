import { z } from "zod";
import { pauseTask } from "./database";
import { beginMutation, readJson } from "./api-mutation";
import { errorResponse } from "./operation-error";

export async function controlTask(request: Request, taskId: string, paused: boolean) {
  try {
    const input = z.strictObject({}).parse(await readJson(request));
    const mutation = await beginMutation(request, `tasks:${paused ? "pause" : "resume"}:${taskId}`, input);
    if (mutation.replay) return mutation.replay;
    return mutation.commit(() => ({ task: pauseTask(taskId, paused) }));
  } catch (error) { return errorResponse(error); }
}
