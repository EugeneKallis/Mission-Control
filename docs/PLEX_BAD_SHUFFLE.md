# Plex bad shuffle worker

Mission Control owns the only schedule. The preset is `plex-bad-shuffle`, runs
every 30 minutes, and is created disabled. It is not safe to enable until an
operator has provisioned the separately reviewed guest services, pinned mTLS
certificates, and the fixed local curator path.

## Local contract

The Mission Control worker executes only
`/usr/bin/python3 /usr/local/libexec/mission-control/plex-bad-shuffle/curate.py
--apply`. It does not accept a runner path, shell command, URL, token, or guest
identifier from configuration. `PLEX_BAD_SHUFFLE_ENABLED=1` is the read gate;
if missing, the worker exits with `not_provisioned` without starting the child.
Without `PLEX_BAD_SHUFFLE_WRITE_ENABLED=1`, it invokes `--dry-run`, which may
make read calls only. The fixed runner
must be installed separately and must use bounded HTTPS requests with pinned
mTLS client/server certificates. Do not put Plex or Zurg credentials in
Mission Control configuration.

Worker stdout is limited to allowlisted nonnegative aggregate counts. History
and stderr never receive raw child stderr, paths, titles, tokens, provider URLs,
or unrecognized output. The wrapper accepts at most 10 changed items per apply batch. The worker and
its bounded batch contract do not define a pilot scheduler mode.

## Required service behavior before provisioning

The CT199 service must be read-only and expose only fixed `POST /v1/verdicts`.
Requests contain at most 1,500 SHA256 digests of full normalized Plex paths;
responses echo a request nonce, schema version, complete marker, manifest
count (minimum 19,000), freshness, and verdicts keyed only by those digests.
It must reuse the exact-file matching and terminal policy from the tested
`zurg_guest.py` fixture: flat exact basename only, unique claim, `broken_file`,
aged torrent and file timestamps, explicit Unfixable (`true` or a nonempty reason string), no pending verify, and
classification by top-level State. Nested, malformed, duplicate, or changing
inventory is unknown/fail-closed. Reject stale feeds, recent outage evidence,
and readiness or DAV failures. Bound manifest size, request decode, reads, and
response size. Run unprivileged with read-only access only to the exact
manifest directory.

The CT113 service must separately pin the Plex identity, obtain its token only
from its local Preferences.xml, and expose fixed allowlisted inventory,
label, collection, and capped mutation operations. It must verify item ID and
fingerprint before a label change, preserve all other labels and lock state,
and return digests rather than raw paths or titles. No generic route proxy is
allowed. If Plex cannot provide a separately constrained label privilege, keep
the write gate disabled.

The curator must retain two matching observations at least 900 seconds apart,
age private timestamp state, cap updates at 10 per batch, and cap every apply batch at 10 updates. Do not perform broad hides, provider writes, restarts, or
collection changes outside the reviewed fixed operations. The first dry run
must make read calls only. Keep the schedule disabled until parent rollout
review. Rollback is to disable the Mission Control timer and the separately
provisioned on-demand units; do not install a second timer.

This repository change does not provision services, certificates, ACLs, or
production configuration. The currently available fixture curator under
`/root/dev/w11-plex-shuffle-v2` still uses `pct exec`; it is policy/fixture
evidence only and is not a compatible runner for this worker. The bounded
HTTP/mTLS client and the CT199/CT113 service implementations remain required
before this timer can be enabled.

## Local privilege handoff and rollout

The worker preset key is `plex-bad-shuffle`, with a `*/30 * * * *` default. It
is the only scheduler; do not add a systemd timer. Role layout is CT110 (Mission
Control coordinator), CT113 (scoped Plex gateway), and CT199 (mTLS verdict feed
plus local manifest reader). The coordinator runs as the existing service user.

### CT199 manifest privilege boundary

Install `deploy/plex-bad-verdict-feed` at
`/opt/mission-control/deploy/plex-bad-verdict-feed`. The HTTPS feed runs as
`mc-verdict-feed`, binds only `192.168.1.199:19443`, and keeps its `/ready` and
pre/post DAV gates. It has no `/docker/zurg/data` mount/read permission. Permit
AF_UNIX and `/run/mission-control-verdict` in its sandbox. Install and enable
`mission-control-verdict-reader.socket`; do not enable or schedule the reader
service directly. The socket is
`/run/mission-control-verdict/reader.sock`, mode 0660, group
`mc-verdict-feed`, backlog 8, with `Accept=yes`. Its root template service
handles one bounded newline JSON request containing only up to 1,500 unique
lowercase SHA256 digests. It returns only count and digest-keyed class and
fingerprint rows. The reader uses the existing validated inventory/classifier,
only exact flat `*.zurgtorrent` files under `/docker/zurg/data`; it has no
network, provider, or media access. Missing, partial, malformed, oversized, or
unavailable socket replies fail closed. No timer is installed.

The current deployment files are source for parent installation, not evidence
that production is configured. Before allowing writes, the parent must verify
that CT199's actual runtime enforces the requested `PrivateNetwork=yes`,
`IPAddressDeny=any` (where supported), AF_UNIX-only restriction, read-only
manifest scope, and concurrent accept cap. The network feed remains in an
unprivileged LXC; confirm its socket group and permissions there. Do not report
live readiness or live-write capability from repository tests.

### Enablement and rollout

The worker supports root-owned, mode 0600 (or stricter) markers at
`/etc/mission-control/plex-bad-shuffle/enabled` and
`/etc/mission-control/plex-bad-shuffle/write-enabled`, each containing exactly
`1` plus newline. The first enables read/dry-run; the second independently
allows `--apply`. Environment flags remain supported for existing local setups.
Create/remove markers locally on CT110; no Mission Control environment edit or
manual app restart is needed. Keep the Worker Timer disabled until provisioning
and review are complete.

Exact implementation/config locations:

- CT110 curator: `/usr/local/libexec/mission-control/plex-bad-shuffle/curate.py`
- CT110 pin: `/etc/mission-control/plex-bad-shuffle/pin.json`
- CT110 private observation state: `/var/lib/mission-control/plex-bad-shuffle/state.json`
- CT113 gateway: `/usr/local/libexec/mission-control/plex-bad-shuffle/gateway.py`,
  service `mission-control-plex-bad-shuffle-gateway.service`
- CT199 feed: `/opt/mission-control/deploy/plex-bad-verdict-feed/feed.py`,
  service `mission-control-plex-bad-verdict-feed.service`
- CT199 reader: `mission-control-verdict-reader.socket` and
  `mission-control-verdict-reader@.service`; socket path above
- CT113 pinned config/cert directory:
  `/etc/mission-control/plex-bad-shuffle`; CT199 TLS config/certs:
  `/etc/mission-control/plex-bad-verdict-feed`

Changing section/library root, Plex version, or any host/IP requires pin and
scope review before activation. Start with a bounded dry run, verify safe
aggregates and the History row, then observe a second matching observation at
least 900 seconds later. Review both results and evidence before a small pilot;
apply remains capped at 10 updates per batch. Read back Plex labels and locks,
then inspect Mission Control History for the sanitized outcome. Roll back by
disabling the Worker Timer and removing the local enable/write markers; stop
the scoped on-demand feed/gateway services if the integration is being retired.
Credentials stay only in their specified guest-local certificate/config files
and Plex's existing Preferences.xml; never copy them into Mission Control DB,
worker args, logs, or this repository.
