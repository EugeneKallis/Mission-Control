#!/usr/bin/env bun
/** Import Plex main watch state into the fixed Rex shared-library account. */
import { resolveConfig } from "@/lib/config";
import { parseArgs } from "../_lib/cli";
import { banner } from "../_lib/log";

const MAIN = "http://192.168.1.112:32400";
const REX = "http://192.168.1.198:32400";
const PLEX_RESOURCES = "https://plex.tv/api/v2/resources?includeHttps=1";
const PRODUCT = "Mission Control";
const CLIENT = "mission-control-rex-watch-state-import";
const PREFLIGHT_TIMEOUT_MS = 15_000;
const IMPORT_TIMEOUT_MS = 30 * 60 * 1000;
const COUNTERS = ["watched", "inProgress", "rated", "alreadyHere", "notInRex"] as const;
type Counts = Record<(typeof COUNTERS)[number], number>;
type Logger = Pick<Console, "info" | "warn" | "error"> & { banner: typeof banner };
type JsonObject = Record<string, unknown>;
type Deps = { fetch: typeof fetch; logger: Logger };

function safeError(message: string): Error { return new Error(message); }
function isObject(value: unknown): value is JsonObject { return !!value && typeof value === "object" && !Array.isArray(value); }

async function request(fetcher: typeof fetch, url: string, init: RequestInit = {}, timeout = PREFLIGHT_TIMEOUT_MS): Promise<Response> {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(timeout) });
  } catch {
    throw safeError("Plex request failed or timed out; check connectivity and authentication");
  }
  if (!response.ok || (response.status >= 300 && response.status < 400)) {
    throw safeError(`Plex request failed (HTTP ${response.status}); check connectivity, authentication, and account sharing`);
  }
  return response;
}

async function readJson(fetcher: typeof fetch, url: string, init?: RequestInit): Promise<unknown> {
  const response = await request(fetcher, url, init);
  try { return await response.json(); } catch { throw safeError("Plex returned an invalid JSON response; check the server API response format"); }
}

function mediaContainer(value: unknown, label: string): JsonObject {
  if (!isObject(value) || !isObject(value.MediaContainer)) throw safeError(`${label} returned an unexpected JSON shape; verify Plex API access`);
  return value.MediaContainer;
}

function identity(value: unknown): string {
  const container = mediaContainer(value, "Rex identity");
  if (typeof container.machineIdentifier !== "string" || !container.machineIdentifier.trim()) throw safeError("Rex identity did not contain a machine identifier");
  return container.machineIdentifier.trim();
}

function sharedToken(value: unknown, machineId: string): string {
  if (!Array.isArray(value)) throw safeError("Plex account resources returned an unexpected JSON shape; verify the Plex account token");
  const devices = value.filter((entry) => isObject(entry) && entry.clientIdentifier === machineId);
  if (devices.length !== 1) throw safeError("Plex account resources did not uniquely identify Rex; check account sharing and client identifiers");
  const device = devices[0] as JsonObject;
  if (device.owned !== false) throw safeError("Rex Plex resource is not confirmed as shared (owned must be false)");
  if (typeof device.accessToken !== "string" || !device.accessToken.trim()) throw safeError("Rex shared Plex resource has no device access token");
  return device.accessToken;
}

/** Resolve Rex's fixed server identity and its same-account shared-device token. */
export async function discoverRexAccess(
  sourceToken: string,
  fetcher: typeof fetch = fetch,
): Promise<{ identity: string; token: string }> {
  const accept = { Accept: "application/json" };
  const rexIdentity = identity(await readJson(fetcher, `${REX}/identity`, { headers: accept }));
  const resources = await readJson(fetcher, PLEX_RESOURCES, {
    headers: { ...accept, "X-Plex-Token": sourceToken, "X-Plex-Product": PRODUCT, "X-Plex-Client-Identifier": CLIENT },
  });
  const token = sharedToken(resources, rexIdentity);
  if (token === sourceToken) throw safeError("Main and Rex Plex access tokens are identical; refusing to use a shared credential");
  return { identity: rexIdentity, token };
}

function validateLibraries(value: unknown, label: string): void {
  const container = mediaContainer(value, `${label} libraries`);
  if (!Array.isArray(container.Directory) || container.Directory.length === 0) throw safeError(`${label} has no accessible library sections; check library permissions`);
}

function parseCounts(value: unknown): Counts {
  if (!isObject(value)) throw safeError("Import response was malformed; mutation outcome is uncertain and was not retried");
  for (const key of COUNTERS) if (!Number.isInteger(value[key]) || (value[key] as number) < 0) throw safeError("Import response counters were invalid; mutation outcome is uncertain and was not retried");
  return Object.fromEntries(COUNTERS.map((key) => [key, value[key]])) as Counts;
}

export async function runImport(
  config: { plexUrl: string; plexToken: string },
  options: { run?: boolean; fetch?: typeof fetch; logger?: Logger } = {},
): Promise<{ imported: false } | { imported: true; counts: Counts }> {
  const fetcher = options.fetch ?? fetch;
  const logger = options.logger ?? console;
  if (!config.plexToken) throw safeError("Plex source token is not configured");
  let configured: URL;
  try { configured = new URL(config.plexUrl); } catch { throw safeError("Configured Plex URL does not target the required main Plex origin"); }
  if (configured.origin !== MAIN || configured.username || configured.password) throw safeError("Configured Plex URL does not target the required main Plex origin");

  const accept = { Accept: "application/json" };
  const mainIdentity = identity(await readJson(fetcher, `${MAIN}/identity`, { headers: { ...accept, "X-Plex-Token": config.plexToken } }));
  const rexIdentity = identity(await readJson(fetcher, `${REX}/identity`, { headers: accept }));
  if (mainIdentity === rexIdentity) throw safeError("Main and Rex identity requests resolved to the same Plex server");

  const resources = await readJson(fetcher, PLEX_RESOURCES, {
    headers: { ...accept, "X-Plex-Token": config.plexToken, "X-Plex-Product": PRODUCT, "X-Plex-Client-Identifier": CLIENT },
  });
  const rexToken = sharedToken(resources, rexIdentity);
  if (rexToken === config.plexToken) throw safeError("Main and Rex Plex access tokens are identical; refusing to import with a shared credential");

  const [mainLibraries, rexLibraries] = await Promise.all([
    readJson(fetcher, `${MAIN}/library/sections`, { headers: { ...accept, "X-Plex-Token": config.plexToken } }),
    readJson(fetcher, `${REX}/library/sections`, { headers: { ...accept, "X-Plex-Token": rexToken } }),
  ]);
  validateLibraries(mainLibraries, "Main Plex");
  validateLibraries(rexLibraries, "Rex");

  if (!options.run) {
    logger.info("Read-only preflight passed for distinct main Plex and Rex identities and accessible libraries; dry run does not predict import counts.");
    return { imported: false };
  }

  const sourceUrl = new URL("/library/sections", MAIN);
  sourceUrl.searchParams.set("X-Plex-Token", config.plexToken);
  let response: Response;
  try {
    response = await fetcher(`${REX}/rex/import-watched`, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(IMPORT_TIMEOUT_MS),
      headers: { "X-Plex-Token": rexToken, "Content-Type": "application/x-www-form-urlencoded" },
      body: sourceUrl.toString(),
    });
  } catch {
    throw safeError("Import request transport failed; mutation outcome is uncertain and was not retried. Check Rex before running again.");
  }
  if (!response.ok || (response.status >= 300 && response.status < 400)) throw safeError(`Import request failed (HTTP ${response.status}); mutation outcome is uncertain and was not retried. Check Rex before running again.`);
  let responseValue: unknown;
  try { responseValue = await response.json(); } catch { throw safeError("Import response could not be read as JSON; mutation outcome is uncertain and was not retried. Check Rex before running again."); }
  const counts = parseCounts(responseValue);
  logger.info(`Import complete: watched=${counts.watched}, inProgress=${counts.inProgress}, rated=${counts.rated}, alreadyHere=${counts.alreadyHere}, notInRex=${counts.notInRex}`);
  return { imported: true, counts };
}

export async function main(argv?: string[]): Promise<void> {
  const args = parseArgs({ run: { type: "boolean", default: false } }, argv);
  const dryRun = !args.run;
  banner("Plex Main → Rex Watch-State Import", { dryRun });
  try {
    const config = await resolveConfig();
    await runImport(config, { run: args.run });
  } catch (error) {
    console.error(`[script] ${error instanceof Error ? error.message : "Plex watch-state import failed safely"}`);
    process.exitCode = 1;
  }
}

if (import.meta.main) await main();
