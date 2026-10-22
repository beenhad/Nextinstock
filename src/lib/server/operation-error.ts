import { NextResponse } from "next/server";
import { ZodError } from "zod";

export class OperationError extends Error {
  constructor(public code: string, message: string, public status = 400, public retryable = false) {
    super(message);
    this.name = "OperationError";
  }
}

export function operationError(error: unknown): OperationError {
  if (error instanceof OperationError) return error;
  if (error instanceof ZodError) {
    return new OperationError("INVALID_INPUT", error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "));
  }
  const message = error instanceof Error ? error.message : "The operation failed";
  if (error && typeof error === "object" && "code" in error && String(error.code).includes("SQLITE")) {
    return new OperationError("DATABASE_ERROR", "The local database operation failed", 500);
  }
  if (/not found|was not found/i.test(message)) return new OperationError("NOT_FOUND", message, 404);
  if (/already exists/i.test(message)) return new OperationError("ALREADY_EXISTS", message, 409);
  if (/locked|in use|current restock|wait for|lease|queue changed/i.test(message)) return new OperationError("CONFLICT", message, 409, true);
  if (/eBay is not configured/i.test(message)) return new OperationError("EBAY_NOT_CONFIGURED", message, 503);
  if (/timeout|timed out|aborted/i.test(message)) return new OperationError("UPSTREAM_TIMEOUT", "The upstream request timed out. Inspect the task before retrying a write.", 504, true);
  if (/eBay .*failed|eBay did not|eBay returned/i.test(message)) return new OperationError("EBAY_REQUEST_FAILED", message, 502, true);
  if (/price|condition|reference|nothing to update|must |invalid |select |pick |add |a listing can|does not match|no option|no valid/i.test(message)) {
    return new OperationError("INVALID_INPUT", message);
  }
  return new OperationError("INTERNAL_ERROR", "The local operation failed", 500);
}

export function errorResponse(error: unknown) {
  const failure = operationError(error);
  return NextResponse.json(
    { error: failure.message, code: failure.code, retryable: failure.retryable },
    { status: failure.status, headers: { "Cache-Control": "no-store" } },
  );
}
