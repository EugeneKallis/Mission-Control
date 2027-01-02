import { NextRequest, NextResponse } from "next/server";
import {
  ArrLanguageHttpError,
  createDeletionPreview,
  parseDeletionPreviewInput,
} from "@/lib/arr-language-deletion";
import { requireArrLanguageRequest } from "@/lib/arr-language-request-guard";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

function jsonResponse(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

function hasJsonContentType(request: Request): boolean {
  const contentType = request.headers.get("content-type");
  if (!contentType) return false;
  return contentType.split(";")[0].trim().toLowerCase() === "application/json";
}

export async function POST(request: NextRequest) {
  const denied = requireArrLanguageRequest(request);
  if (denied) return denied;
  if (!hasJsonContentType(request)) {
    return jsonResponse({ error: "Content-Type must be application/json" }, 400);
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  let input;
  try {
    input = parseDeletionPreviewInput(raw);
  } catch (error) {
    if (error instanceof ArrLanguageHttpError) {
      return jsonResponse({ error: error.message }, error.status);
    }
    return jsonResponse({ error: "Invalid request body" }, 400);
  }

  try {
    const preview = await createDeletionPreview(input);
    return jsonResponse(preview);
  } catch (error) {
    if (error instanceof ArrLanguageHttpError) {
      if (error.status === 502) {
        return jsonResponse({ error: "Failed to preview deletion" }, 502);
      }
      return jsonResponse({ error: error.message }, error.status);
    }
    return jsonResponse({ error: "Failed to preview deletion" }, 502);
  }
}
