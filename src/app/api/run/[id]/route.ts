import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { runMacro } from "@/lib/runner";
import { claimInternalMacro } from "@/lib/db/queries";

const paramsSchema = z.object({
  id: z.coerce.number().int().positive("Invalid macro ID"),
});

/**
 * POST /api/run/[id]
 * Triggers a macro and returns immediately. Output streams over SSE (/api/ws).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const parsed = paramsSchema.safeParse({ id });

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid macro ID", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const claim = await claimInternalMacro(parsed.data.id);
  if (claim === "consumed") {
    return NextResponse.json(
      { error: "This generated action has already been used" },
      { status: 409 },
    );
  }

  if (new URL(request.url).searchParams.get("history") === "1") {
    // Reply once the running history row exists, while keeping a rejection
    // handler attached for errors that happen after that point.
    let resolveHistory!: (id: number) => void;
    const created = new Promise<number>((resolve) => { resolveHistory = resolve; });
    const run = runMacro(parsed.data.id, "user", (historyId) => {
      resolveHistory(historyId);
    });
    try {
      const outcome = await Promise.race([
        created.then((historyId) => ({ historyId })),
        run.then(() => ({ finishedWithoutHistory: true as const })),
      ]);
      if ("finishedWithoutHistory" in outcome) {
        return NextResponse.json({ error: "Unable to start macro" }, { status: 500 });
      }
      void run.catch((err) => console.error(`[runMacro] Runner error for macro ${parsed.data.id}:`, err));
      return NextResponse.json({ ok: true, macroId: parsed.data.id, historyId: outcome.historyId });
    } catch (err) {
      console.error(`[runMacro] Failed before history for macro ${parsed.data.id}:`, err);
      return NextResponse.json({ error: "Unable to start macro" }, { status: 500 });
    }
  }

  // Legacy fire-and-forget behavior for existing callers.
  runMacro(parsed.data.id, "user").catch((err) => {
    console.error(`[runMacro] Unhandled runner error for macro ${parsed.data.id}:`, err);
  });

  return NextResponse.json({ ok: true, macroId: parsed.data.id });
}
