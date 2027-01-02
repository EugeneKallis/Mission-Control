import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

const prefix = "pve:lxc-pin:";
const pinSchema = z.object({
  type: z.literal("lxc"),
  endpointId: z.number().int().positive().safe(),
  vmid: z.number().int().min(100).max(999_999_999).safe(),
  pinned: z.boolean(),
}).strict();

export async function GET() {
  try {
    const rows = await db.setting.findMany({ where: { key: { startsWith: prefix }, value: "lxc" }, select: { key: true } });
    const pins = rows.flatMap(({ key }) => {
      const match = /^pve:lxc-pin:([1-9]\d*):([1-9]\d*)$/.exec(key);
      if (!match) return [];
      const endpointId = Number(match[1]);
      const vmid = Number(match[2]);
      return Number.isSafeInteger(endpointId) && Number.isSafeInteger(vmid) && vmid >= 100 && vmid <= 999_999_999
        ? [{ type: "lxc" as const, endpointId, vmid }]
        : [];
    }).sort((a, b) => a.endpointId - b.endpointId || a.vmid - b.vmid);
    return NextResponse.json({ pins });
  } catch {
    return NextResponse.json({ error: "Failed to load Proxmox pins" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  let invalidOrigin = false;
  if (origin !== null) {
    try {
      const parsedOrigin = new URL(origin);
      invalidOrigin = origin === "null" || !host || !["http:", "https:"].includes(parsedOrigin.protocol) || parsedOrigin.host.toLowerCase() !== host.toLowerCase() || parsedOrigin.username !== "" || parsedOrigin.password !== "" || parsedOrigin.pathname !== "/" || parsedOrigin.search !== "" || parsedOrigin.hash !== "";
    } catch {
      invalidOrigin = true;
    }
  }
  const fetchSite = request.headers.get("sec-fetch-site");
  if (invalidOrigin || (fetchSite !== null && fetchSite !== "same-origin")) {
    return NextResponse.json({ error: "Cross-origin mutation rejected" }, { status: 403 });
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return NextResponse.json({ error: "Expected application/json" }, { status: 400 });
  }
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }); }
  const parsed = pinSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Invalid LXC pin" }, { status: 400 });
  const { endpointId, vmid, pinned } = parsed.data;
  const key = `${prefix}${endpointId}:${vmid}`;
  try {
    if (!await db.proxmoxEndpoint.findUnique({ where: { id: endpointId }, select: { id: true } })) {
      return NextResponse.json({ error: "Unknown Proxmox endpoint" }, { status: 400 });
    }
    if (pinned) await db.setting.upsert({ where: { key }, create: { key, value: "lxc" }, update: { value: "lxc" } });
    else await db.setting.deleteMany({ where: { key } });
    return NextResponse.json({ type: "lxc", endpointId, vmid, pinned });
  } catch {
    return NextResponse.json({ error: "Failed to save Proxmox pin" }, { status: 500 });
  }
}
