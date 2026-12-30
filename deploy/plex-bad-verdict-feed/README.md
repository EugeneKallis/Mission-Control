# On-demand Zurg verdict feed

Standalone Python 3 standard-library HTTPS service. It never changes Zurg or
the Mission Control worker/scheduler. It reads regular `.zurgtorrent` files
under the constant `/docker/zurg/data` and serves only `POST
/v1/verdicts`. A snapshot is complete only when the local producer checks pass
before and after reading: `GET http://127.0.0.1:9999/ready` is exactly 200,
and `PROPFIND http://127.0.0.1:9999/dav/__magic__/` (Depth 0) is exactly 207
with a response body no larger than 256 KiB whose XML root local name is
`multistatus`. Redirects/errors fail closed; a 207 status alone is insufficient.

## Request and response

Request JSON has exactly `nonce` (32 hexadecimal characters) and `digests`
(up to 1500 unique 64-character SHA-256 hex strings). Each digest is over the
exact UTF-8 full Plex Part path, for example
`/mnt/zurg/special/Film/movie.mkv`. Request body is limited to 110 KiB.
The only successful response keys are `schema`, `nonce`, `snapshot_at`,
`manifest_count`, `complete`, and `rows`. Each row is `{class,fingerprint}`;
classes are `broken`, `recoverable`, `ok`, or `unknown`. Unknown includes
missing, malformed, renamed, or ambiguous evidence. No manifest names, raw
paths, tokens, URLs, or parser errors are returned. Logs omit request/error
content.

An exact match requires a safe two-component path below `/mnt/zurg/special/`,
one matching `OriginalName` and selected raw key, and a selected-file metadata
path whose basename equals that raw key. Nested selected raw keys, directory
traversal, and backslashes are rejected. Duplicate matches are unknown.
Terminal `broken` requires explicit `broken_torrent`, `Unfixable: true` or a
nonempty reason string, a
positive epoch `UnfixableSince` at least 15 minutes old, exact `broken_file`,
RFC3339 `BrokenSince` at least 15 minutes old, and no pending/repair marker.
Positive `ok` requires exact `ok_torrent` plus `ok_file` and no pending or
unfixable marker. Absence is never healthy.

Inventory is sorted before and after, has a hard 19,000-file floor, opens only
regular files without following symlinks, caps each file at 32 MiB, compares
fstat identity/size/timestamps before and after reading, and rejects any
snapshot change. The feed handles one request at a time; its HTTP server uses
a small listen queue and fixed timeouts.

## Host preparation (parent/operator action)

The unit expects `/opt/mission-control/deploy/plex-bad-verdict-feed` and a
dedicated `mc-verdict-feed` user/group. The service binds only
`192.168.1.199:19443`, requires mTLS, and additionally permits source IPv4
`192.168.1.110`. Install the three credential files from a separately
provisioned CA/worker credential at these root-prepared paths, readable by
the service UID and not writable by it:

* `/etc/mission-control/plex-bad-verdict-feed/server.crt`
* `/etc/mission-control/plex-bad-verdict-feed/server.key`
* `/etc/mission-control/plex-bad-verdict-feed/client-ca.crt`

Provision a dedicated CA for this worker credential only. Do not create CA or
private-key material in this repository. The unit is intentionally not wired
into the project installer; the parent can review and provision it separately.
No ACLs for other applications are needed. The reader socket uses
`DirectoryMode=0751` so `mc-verdict-feed` can traverse its parent directory.
If `/run/mission-control-verdict` already exists as a root-owned directory,
set it before reloading the socket unit:

```sh
install -d -o root -g root -m 0751 /run/mission-control-verdict
```

Enable manually after credentials and the read-only Zurg data access are
prepared:

```sh
systemctl daemon-reload
systemctl enable --now mission-control-plex-bad-verdict-feed.service
curl -fsS http://127.0.0.1:19443/ready
```

`/ready` is loopback-only and checks process liveness, not producer health.
Every verdict request performs fresh producer gates and a fresh manifest scan.
The production path and network addresses are constants in `feed.py`; tests
use temporary data and mocks, and do not contact production.

## Local tests

```sh
cd deploy/plex-bad-verdict-feed
python3 -m unittest -v
```
