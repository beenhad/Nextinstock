import { NextResponse } from "next/server";
import { listActivity } from "@/lib/server/database";
import { errorResponse } from "@/lib/server/operation-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try { return NextResponse.json(
    { events: listActivity() },
    { headers: { "Cache-Control": "no-store" } },
  ); } catch (error) { return errorResponse(error); }
}
