import { NextResponse } from "next/server";
import { agentContract } from "@/lib/agent-contract";
export const runtime = "nodejs";
export async function GET() {
  return NextResponse.json({ contract: agentContract() }, { headers: { "Cache-Control": "no-store" } });
}
