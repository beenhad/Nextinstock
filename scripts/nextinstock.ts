import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { parseArgs } from "node:util";
import { agentContract, agentOperations } from "../src/lib/agent-contract";

class InvocationError extends Error {}

async function main() {
  let operation: string | undefined;
  let requestId: string | undefined;
  let sent = false;
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, strict: true, options: {
      input: { type: "string" }, "input-file": { type: "string" }, "request-id": { type: "string" },
      "base-url": { type: "string" }, "timeout-ms": { type: "string" }, help: { type: "boolean" },
    } });
    operation = positionals[0];
    if (values.help || !operation || operation === "schema") {
      console.log(JSON.stringify({ ok: true, contract: agentContract() }));
      return;
    }
    if (positionals.length !== 1 || !(operation in agentOperations)) throw new InvocationError("Choose an operation from the schema command");
    if (values.input && values["input-file"]) throw new InvocationError("Use either --input or --input-file");
    const specification = agentOperations[operation as keyof typeof agentOperations];
    let text = values.input ?? "{}";
    if (values["input-file"]) text = await readFile(values["input-file"], "utf8");
    else if (text === "-") { text = ""; for await (const chunk of process.stdin) text += chunk; }
    const parsed = specification.input.safeParse(JSON.parse(text));
    if (!parsed.success) throw new InvocationError(parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
    const input = { ...(parsed.data as Record<string, unknown>) };
    requestId = values["request-id"];
    if (specification.method !== "GET" && (!requestId || !/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId))) {
      throw new InvocationError("Mutations require --request-id. Reuse the same ID and input after uncertain delivery.");
    }
    const base = new URL(values["base-url"] ?? process.env.NEXTINSTOCK_API_URL ?? "http://127.0.0.1:3000");
    if (base.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname) || base.username || base.password || base.pathname !== "/" || base.search || base.hash) {
      throw new InvocationError("--base-url must be a plain HTTP loopback origin; remote management needs a separately authenticated transport");
    }
    const path = specification.path.replace(/\{(\w+)\}/g, (_match, key: string) => {
      const value = input[key]; delete input[key]; return encodeURIComponent(String(value));
    });
    const url = new URL(path, base);
    const headers = new Headers({ Accept: "application/json" });
    if (requestId) headers.set("Idempotency-Key", requestId);
    let body: BodyInit | undefined;
    if (specification.method === "GET") {
      for (const [key, value] of Object.entries(input)) if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    } else if (specification.multipart) {
      const form = new FormData();
      const paths = (input.photoPaths ?? []) as string[];
      delete input.photoPaths;
      for (const [key, value] of Object.entries(input)) {
        if (value === undefined || (value === null && key === "variationKey")) continue;
        form.set(key, value === null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value));
      }
      const mime: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".heic": "image/heic", ".heif": "image/heif" };
      for (const file of paths) {
        const info = await stat(file);
        const type = mime[extname(file).toLowerCase()];
        if (!info.isFile() || info.size > 20 * 1024 * 1024 || !type) throw new InvocationError("Photos must be supported image files no larger than 20 MB");
        form.append("photos", new File([new Uint8Array(await readFile(file))], basename(file), { type }));
      }
      body = form;
    } else {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(input);
    }
    const timeout = Number(values["timeout-ms"] ?? 120000);
    if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 900000) throw new InvocationError("--timeout-ms must be between 1000 and 900000");
    sent = true;
    const response = await fetch(url, { method: specification.method, headers, body, redirect: "error", signal: AbortSignal.timeout(timeout) });
    const payload = await response.json() as Record<string, unknown>;
    if (!response.ok) {
      const result = payload.result as { message?: string } | undefined;
      console.log(JSON.stringify({ ok: false, operation, requestId, httpStatus: response.status,
        error: { code: payload.code ?? "OPERATION_FAILED", message: payload.error ?? result?.message ?? "Operation failed", retryable: payload.retryable === true }, data: payload }));
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify({ ok: true, operation, requestId, data: payload }));
  } catch (error) {
    const invalid = error instanceof InvocationError || error instanceof SyntaxError || (error instanceof Error && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS"));
    console.log(JSON.stringify({ ok: false, operation, requestId, error: {
      code: invalid ? "INVALID_INVOCATION" : sent ? "DELIVERY_UNCONFIRMED" : "LOCAL_INPUT_FAILED",
      message: error instanceof Error ? error.message : "Operation failed", retryable: !invalid && sent,
      ...(sent ? { recovery: "Inspect task state. For a local mutation retry with the same request ID and input; for a live check review a fresh plan first." } : {}),
    } }));
    process.exitCode = invalid ? 2 : 1;
  }
}

void main();
