import { z } from "zod";

const id = z.string().min(1).max(128);
const price = z.union([z.number().positive().max(999999.99), z.string().max(32), z.null()]);
const delay = z.number().int().min(15).max(604800).nullable();
const grade = z.enum(["fair", "good", "great", "new"]).nullable();
const priceRule = z.strictObject({ mode: z.enum(["amount", "percent"]), step: z.number().finite(), cap: z.number().positive().nullable() }).nullable();
const photos = z.array(z.string().min(1)).max(24).optional().describe("Local photo paths; the CLI uploads these as multipart files.");

export const taskCreateSchema = z.strictObject({
  itemId: z.string().regex(/^\d{9,15}$/),
  variationKey: z.string().min(1).nullable().optional(),
  startEmpty: z.boolean().optional(),
  internalReference: z.string().trim().min(1).max(100).optional(),
  conditionDescription: z.string().max(1000).optional(),
  targetPrice: price.optional(),
  photoPaths: photos,
});

export const copyAddSchema = z.strictObject({
  internalReference: z.string().trim().min(1).max(100),
  conditionDescription: z.string().max(1000).optional(),
  targetPrice: price.optional(),
  count: z.number().int().min(1).max(25).optional(),
  prices: z.array(price).max(25).optional(),
  startIndex: z.number().int().positive().optional(),
  afterCopyId: id.optional().describe("Insert after this queued copy atomically; omitted appends to the queue."),
  releaseDelaySeconds: delay.optional(),
  needsApproval: z.boolean().optional(),
  grade: grade.optional(),
  photoPaths: photos,
});

export const taskPatchSchema = z.strictObject({
  restockDelaySeconds: delay.optional(),
  priceRule: priceRule.optional(),
  order: z.array(id).max(25).optional(),
  prices: z.array(z.strictObject({ copyId: id, targetPrice: price })).max(25).optional(),
});

export const copyPatchSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("price"), targetPrice: price }),
  z.strictObject({ action: z.literal("move"), direction: z.enum(["up", "down"]) }),
  z.strictObject({ action: z.literal("details"), internalReference: z.string().trim().min(1).max(100).optional(),
    conditionDescription: z.string().max(1000).optional(), releaseDelaySeconds: delay.optional(),
    needsApproval: z.boolean().optional(), grade: grade.optional() }),
]);

export const approvalSchema = z.strictObject({ runId: id, copyId: id, planToken: z.string().regex(/^[a-f0-9]{64}$/) });
export const checkSchema = z.strictObject({ allowLive: z.boolean().optional(), planToken: z.string().regex(/^[a-f0-9]{64}$/).optional() });

const taskId = { taskId: id };
const copyId = { ...taskId, copyId: id };
const empty = z.strictObject({});
function operation(method: string, path: string, input: z.ZodType, effect: "read" | "local-write" | "ebay-write", multipart = false) {
  return { method, path, input, effect, multipart };
}

export const agentOperations = {
  status: operation("GET", "/api/system/status", empty, "read"),
  "tasks.list": operation("GET", "/api/tasks", empty, "read"),
  "task.get": operation("GET", "/api/tasks/{taskId}", z.strictObject(taskId), "read"),
  "listing.read": operation("GET", "/api/ebay/listings", z.strictObject({ itemId: z.string().regex(/^\d{9,15}$/) }), "read"),
  "task.create": operation("POST", "/api/tasks", taskCreateSchema, "local-write", true),
  "copy.add": operation("POST", "/api/tasks/{taskId}/copies", copyAddSchema.extend(taskId), "local-write", true),
  "copy.update": operation("PATCH", "/api/tasks/{taskId}/copies/{copyId}", z.union([
    copyPatchSchema.options[0].extend(copyId), copyPatchSchema.options[1].extend(copyId), copyPatchSchema.options[2].extend(copyId),
  ]), "local-write"),
  "copy.remove": operation("DELETE", "/api/tasks/{taskId}/copies/{copyId}", z.strictObject(copyId), "local-write"),
  "task.update": operation("PATCH", "/api/tasks/{taskId}", taskPatchSchema.extend(taskId), "local-write"),
  "task.plan": operation("GET", "/api/tasks/{taskId}/plan", z.strictObject(taskId), "read"),
  "task.check": operation("POST", "/api/tasks/{taskId}/check", checkSchema.extend(taskId), "ebay-write"),
  "task.approve": operation("POST", "/api/tasks/{taskId}/approve", approvalSchema.extend(taskId), "local-write"),
  "task.pause": operation("POST", "/api/tasks/{taskId}/pause", z.strictObject(taskId), "local-write"),
  "task.resume": operation("POST", "/api/tasks/{taskId}/resume", z.strictObject(taskId), "local-write"),
  "activity.list": operation("GET", "/api/activity", empty, "read"),
} as const;

export function agentContract() {
  return {
    version: "1.0.0",
    transport: "loopback-http",
    defaultBaseUrl: "http://127.0.0.1:3000",
    mutations: "Send Idempotency-Key on local mutations. Reuse the same ID and payload after uncertain delivery. A different payload with that ID returns IDEMPOTENCY_CONFLICT.",
    checks: "task.plan reads eBay without revising it. task.check may restock in live mode and requires allowLive=true plus the reviewed planToken. Approval does not itself run a check.",
    errors: { shape: { error: "message", code: "stable identifier", retryable: false }, cliExitCodes: { success: 0, operationFailed: 1, invalidInvocation: 2 } },
    operations: Object.fromEntries(Object.entries(agentOperations).map(([name, entry]) => [name, {
      method: entry.method, path: entry.path, effect: entry.effect, multipart: entry.multipart,
      inputSchema: z.toJSONSchema(entry.input),
    }])),
  };
}
