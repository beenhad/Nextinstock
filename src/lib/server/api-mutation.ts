import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { mutationReceipt, recordMutation } from "./database";
import { OperationError } from "./operation-error";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}

async function payloadHash(payload: unknown): Promise<string> {
  let value = payload;
  if (payload instanceof FormData) {
    const fields = [];
    for (const [key, item] of payload.entries()) {
      if (typeof item === "string") fields.push([key, item]);
      else {
        if (item.size > 20 * 1024 * 1024) throw new OperationError("INVALID_INPUT", "Photos must be no larger than 20 MB");
        fields.push([key, { name: item.name, type: item.type, size: item.size,
          sha256: createHash("sha256").update(Buffer.from(await item.arrayBuffer())).digest("hex") }]);
      }
    }
    value = fields.sort(([a], [b]) => String(a).localeCompare(String(b)));
  }
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

type Receipt = { body: Record<string, unknown>; status: number };

export async function beginMutation(request: Request, scope: string, payload: unknown) {
  const key = request.headers.get("Idempotency-Key")?.trim();
  if (!key || !/^[a-zA-Z0-9._:-]{1,128}$/.test(key)) {
    throw new OperationError("REQUEST_ID_REQUIRED", "Send an Idempotency-Key of 1–128 letters, digits, dots, underscores, colons, or hyphens");
  }
  const hash = await payloadHash(payload);
  const response = (receipt: Receipt, replayed: boolean) => NextResponse.json({ ...receipt.body, requestId: key, replayed }, {
    status: receipt.status,
    headers: { "Cache-Control": "no-store", "Idempotency-Replayed": String(replayed) },
  });
  const replay = mutationReceipt<Receipt>(scope, key, hash);
  return {
    replay: replay ? response(replay, true) : null,
    commit(action: () => Record<string, unknown>, status = 200) {
      const result = recordMutation(scope, key, hash, () => ({ body: action(), status }));
      return response(result.value, result.replayed);
    },
  };
}

export async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch { throw new OperationError("INVALID_JSON", "Send a valid JSON object"); }
}

/** Multipart scalars keep their wire representation; explicit conversion precedes schema validation. */
export function formFields(form: FormData): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of form.entries()) {
    if (typeof value !== "string") continue;
    if (["startEmpty", "needsApproval"].includes(key)) {
      if (value !== "true" && value !== "false") throw new OperationError("INVALID_INPUT", `${key} must be true or false`);
      fields[key] = value === "true";
    } else if (["count", "startIndex", "releaseDelaySeconds"].includes(key)) {
      fields[key] = value === "" ? null : Number(value);
    } else if (key === "prices") {
      try { fields[key] = JSON.parse(value); } catch { throw new OperationError("INVALID_INPUT", "prices must be a JSON array"); }
    } else fields[key] = value;
  }
  return fields;
}
