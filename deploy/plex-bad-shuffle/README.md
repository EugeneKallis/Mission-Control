# Plex bad shuffle services

This directory contains the CT110 coordinator and CT113 Plex gateway. Mission
Control owns the schedule; this directory installs no timer. The existing CT199
read-only verdict service remains at `deploy/plex-bad-verdict-feed`.

## Contract and safeguards

`curate.py` accepts `--dry-run` (default), `--observe`, `--pilot`, and `--apply`.
It uses only `https://192.168.1.113:19444/v1/{health,inventory,labels,commit}`
and `https://192.168.1.199:19443/v1/verdicts`, with proxy use and redirects
removed, a dedicated client certificate, CA verification, SAN hostname checks,
timeouts and bounded JSON responses. The CT113 gateway binds only
`192.168.1.113:19444`, requires mTLS, and checks source address `192.168.1.110`.
It reads Plex's token from its local `Preferences.xml`; no token or raw Plex
error is returned or logged.

The CT113 API is not a general proxy. It pins the machine identifier and section
1's single movie root `/mnt/zurg/special`, checks the Plex inverse label filter,
and returns item IDs plus SHA256 digests of exact part paths. Label changes
accept IDs and digests only, preserve every other label and the label lock,
then verify the exact digest set and label state by read-back. Writes use one
serialized `/v1/commit` operation with an exact live baseline and final
label/collection read-back. Writes require a
root-owned, mode 0600 `write-enabled` marker. The only label is
`W11ZurgConfirmedBroken`; the only creatable collection is `Shuffle - Skip
Broken`. Collection checks compare both children and inverse-label predicate.
No delete operation exists.

The coordinator requires the existing CT199 schema, nonce, complete flag,
19,000 manifest minimum, a recent snapshot and a row for every requested digest.
A stable fingerprint must already exist in root-only state for at least 900
seconds. Multi-part items are not added. Unknown/missing evidence is never
restored or excluded. Pilot is limited to one item and requires the reserved
label and collection to be absent; it creates the first reserved label and
resolves its numeric ID from Plex before creating the collection. Scheduled
apply caps mutations at 10 and requires the saved pilot collection, label and
owned-ID pin. No provider writes or media file reads occur.

## Root-only CT110 files

Create `/etc/mission-control/plex-bad-shuffle` mode 0700, root-owned. Install:

* `pin.json` mode 0600: `{"machineIdentifier":"<exact Plex machine id>"}`
* `ca.crt`, `client.crt`, `client.key` mode 0600, from the dedicated worker CA
* state is created at `/var/lib/mission-control/plex-bad-shuffle/state.json`
  mode 0600, with a 0700 parent directory

The CT113 gateway uses the same directory path on that guest, containing its
root-only `pin.json`, `server.crt`, `server.key`, `client-ca.crt`, and the
operator-created `write-enabled` marker only when writes are authorized. The
server certificate must have IP SAN `192.168.1.113`. The CT199 feed certificate
must have IP SAN `192.168.1.199`. Use a dedicated CA and client identity for
this worker; do not put private keys or real tokens in this repository.

Install `mission-control-plex-bad-shuffle-gateway.service` on CT113 after the
credentials and service file are provisioned. The unit runs no timer. On CT110,
install this directory at `/usr/local/libexec/mission-control/plex-bad-shuffle`
and run the existing Mission Control wrapper for a first `--dry-run` review.
Do not enable writes or the Mission Control timer until real CT113/CT199 network
and identity checks have been independently reviewed.

## Local fixture checks

```sh
cd deploy/plex-bad-shuffle
python3 -m unittest -v test_plex_bad_shuffle.py
python3 -m py_compile curate.py gateway.py
```

Tests mock all remote operations and use temporary state. They do not contact
Plex, CT113, CT199, or production.
