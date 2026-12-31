/**
 * GET  /api/bl-finder/config — read the current config.
 * PUT  /api/bl-finder/config — update one or more fields.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBlFinderRequest, validateCurrentBlFinderPath } from "@/lib/bl-finder-security";
import { getConfig } from "@/lib/config";
import {
  DEFAULT_BLFINDER_CONFIG,
  getBlFinderConfig,
  setBlFinderConfig,
  setBlFinderStatus,
} from "@/lib/db/queries";

const configSchema = z.object({
  enabled: z.boolean().optional(),
  intervalSec: z.number().int().min(1).max(24 * 60 * 60).optional(),
  batchSize: z.number().int().min(1).max(500).optional(),
  concurrency: z.number().int().min(1).max(32).optional(),
  timeoutSec: z.number().int().min(1).max(600).optional(),
  recheckAgeDays: z.number().int().min(0).max(365).optional(),
  discoverIntervalSec: z.number().int().min(0).max(7 * 24 * 60 * 60).optional(),
  mediaDirs: z.array(z.string()).optional(),
  scanPath: z.string().optional(),
});

export async function GET(request: NextRequest) {
  const denied = await requireBlFinderRequest(request);
  if (denied) return denied;
  const config = await getBlFinderConfig();
  try {
    config.scanPath = await validateCurrentBlFinderPath(config.scanPath);
    return NextResponse.json({
      config,
      pathAvailability: { available: true },
      defaults: { ...DEFAULT_BLFINDER_CONFIG, scanPath: getConfig().specialMediaPath },
    });
  } catch {
    return NextResponse.json({
      config,
      pathAvailability: { available: false, reason: "The saved scan path is unavailable or invalid." },
      defaults: { ...DEFAULT_BLFINDER_CONFIG, scanPath: getConfig().specialMediaPath },
    });
  }
}

export async function PUT(request: NextRequest) {
  const denied = await requireBlFinderRequest(request);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = configSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  if (parsed.data.scanPath !== undefined) {
    try {
      parsed.data.scanPath = await validateCurrentBlFinderPath(parsed.data.scanPath);
    } catch {
      return NextResponse.json({ error: "Invalid scan path for the active Zurg mount" }, { status: 400 });
    }
  }
  try {
    const config = await setBlFinderConfig(parsed.data);
    if (parsed.data.enabled === false) {
      // Do not leave the page showing a recent pass after the checker has
      // been disabled. Also cancel a queued forced wake so it cannot run
      // after the setting changes.
      await setBlFinderStatus({
        running: false,
        lastPassAt: null,
        processed: 0,
        ok: 0,
        broken: 0,
        error: null,
        forceWakeAt: null,
      });
    }
    return NextResponse.json({ config });
  } catch (err) {
    console.error("PUT /api/bl-finder/config failed:", err);
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
