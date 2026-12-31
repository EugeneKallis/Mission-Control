/** POST /api/bl-finder/clear-results — delete saved result rows only. */
import { NextRequest, NextResponse } from "next/server";
import { clearAllBlFinderResults } from "@/lib/db/queries";
import { requireBlFinderRequest } from "@/lib/bl-finder-security";

export async function POST(request: NextRequest) {
  const denied = await requireBlFinderRequest(request);
  if (denied) return denied;
  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body) || (body as { confirmed?: unknown }).confirmed !== true) {
    return NextResponse.json({ error: "Explicit confirmation is required" }, { status: 400 });
  }
  try {
    const result = await clearAllBlFinderResults();
    if ("refused" in result) return NextResponse.json({ error: result.refused }, { status: 409 });
    return NextResponse.json({ cleared: result.cleared });
  } catch {
    return NextResponse.json({ error: "Could not clear BL Finder results" }, { status: 500 });
  }
}
