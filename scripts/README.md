# One-off Scripts

Place one-off TypeScript scripts here. Run them with:

```bash
just script scripts/my-script.ts
```

Or directly:

```bash
bun run scripts/my-script.ts
```

These scripts use `tsconfig.scripts.json` for type-checking, separate from the Next.js app.

## Conventions

- **Safe defaults.** Every mutating script defaults to dry-run mode. Pass
  `--run` to actually perform mutations. The banner always shows whether the
  run is LIVE or dry-run. The only exception is `command-runner.ts`, which is
  intentionally always-live (it is a passthrough SSH executor).

- **Export `main(argv?)`.** Scripts export `async function main(argv?: string[])`
  so unit tests can drive the entry point with controlled arguments. An
  `import.meta.main` guard separates the testable entry point from the CLI
  invocation.

- **Path resolution.** Scripts can import `@/lib/...` modules via the
  `paths` tsconfig mapping. Use `resolveConfig()` (async, reads DB + env) or
  `getConfig()` (sync, env-only) from `@/lib/config` for configuration.

- **Shared helpers.** Place shared CLI, log, collection, and format utilities
  in `scripts/_lib/`.

## Plex marker refresh

`scripts/plex/refresh-missing-markers.ts` finds episodes/movies missing intro
or credits markers and queues detection **only** for those items. Existing
markers are never re-run, nothing is force-redetected (no `force=1`), and the
Plex database is never touched.

```bash
# Report only (dry-run is the default)
just script scripts/plex/refresh-missing-markers.ts

# Restrict to one library
just script scripts/plex/refresh-missing-markers.ts -- --library "TV Shows"

# Queue missing detection after reviewing the report
just script scripts/plex/refresh-missing-markers.ts -- --run

# Re-queue items previously submitted but still missing markers
just script scripts/plex/refresh-missing-markers.ts -- --run --retry-attempted
```

Successful detection requests are recorded in
`~/.local/state/mission-control/plex-marker-refresh.json` so items Plex can't
detect aren't re-requested every run. Requires `PLEX_URL` and `PLEX_TOKEN`
(env or admin config page). Intro/credits detection needs Plex Pass.

## Plex main → Rex watch-state import

`scripts/plex/import-rex-watch-state.ts` imports watched state, in-progress
position, and ratings from the configured main Plex server into the fixed Rex
shared-library account. It uses Plex account resources to obtain Rex's distinct
shared access token and calls Rex's additive `/rex/import-watched` endpoint.

```bash
# Read-only connection/account/library preflight (default; not a diff)
bun run scripts/plex/import-rex-watch-state.ts

# Opt in to the additive import
bun run scripts/plex/import-rex-watch-state.ts --run
```

The script requires the configured Plex URL to resolve to the expected main
server. Dry-run verifies access and library sections but does not predict exact
import counts; only `--run` submits the import. Requires `PLEX_URL` and
`PLEX_TOKEN` (environment or Mission Control config).

## Plex Rex → main finished-watch sync

`scripts/plex/sync-rex-watched-to-plex.ts` finds finished movies and episodes
in Rex (`viewCount > 0`) and previews exact shared Plex GUID matches on the main
server. It never matches by title, un-watches items, or syncs progress, counts,
or ratings. It uses the fixed main and Rex server origins and obtains Rex's
shared-device token from Plex account resources.

```bash
# Enumerate both libraries and preview exact candidates (default, read-only)
bun run scripts/plex/sync-rex-watched-to-plex.ts

# Restrict the source selection by exact movie/show label
bun run scripts/plex/sync-rex-watched-to-plex.ts --title "Example Show"

# After reviewing the preview, opt in to marking up to 100 items watched
bun run scripts/plex/sync-rex-watched-to-plex.ts --run
```

The live path rechecks each exact match immediately before the Plex scrobble
request and reads the same GUID/key back to verify it. Errors stop the run;
uncertain writes are not retried. Requires `PLEX_URL` and `PLEX_TOKEN` (environment
or Mission Control config). No timer is configured.
