/**
 * POST /api/bl-finder/trigger-scan
 * Marks all non-ignored rows back to `pending` and wakes the worker
 * through the status row. The worker checks that hint while waiting
 * between passes, so it starts within about one second instead of
 * waiting for the configured interval.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  markAllFilesRecheck,
  setBlFinderStatus,
} from "@/lib/db/queries";
import { requireBlFinderRequest, validateCurrentBlFinderPath } from "@/lib/bl-finder-security";
import { getBlFinderConfig } from "@/lib/db/queries";

export async function POST(request: NextRequest) {
  const denied = await requireBlFinderRequest(request);
  if (denied) return denied;
  try {
    const result = await markAllFilesRecheck({ scanPath: await validateCurrentBlFinderPath((await getBlFinderConfig()).scanPath) });
    await setBlFinderStatus({
      lastPassAt: null,
      // Signal the worker to wake up and discover immediately on its next tick.
      forceWakeAt: Date.now() + 5000,
    });
    return NextResponse.json({ updated: result.count });
  } catch (err) {
    console.error("POST /api/bl-finder/trigger-scan failed:", err);
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
