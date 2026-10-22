import { NextResponse } from "next/server";
import { defaultItemId } from "@/lib/server/config";
import { upsertListing } from "@/lib/server/database";
import { fetchListing } from "@/lib/server/ebay";
import { errorResponse, OperationError } from "@/lib/server/operation-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const itemId = url.searchParams.get("itemId")?.trim() || defaultItemId();
  try {
    if (!itemId) throw new OperationError("INVALID_INPUT", "Enter an eBay item ID first.");
    const listing = await fetchListing(itemId);
    upsertListing(listing);
    return NextResponse.json(
      { listing },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
