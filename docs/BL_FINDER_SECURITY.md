# BL Finder request boundary

BL Finder accepts requests addressed exactly to `192.168.1.110:3000` or `scripts.lan:3000`. Add another non-secret authority with the comma-separated `BL_FINDER_ALLOWED_AUTHORITIES` server setting when needed. Mutations require an exact same-origin `Origin`; requests with a present cross-site or same-site `Sec-Fetch-Site` value are rejected. Forwarded client identity headers are ignored.

This boundary does not prove that a caller is on the home LAN. Actual LAN-only reachability is a separate deployment prerequisite. Do not expose the service to untrusted networks; no firewall or network changes are made here.

BL Finder uses the effective configured scan path. The trusted mount root is derived from the server-side `SPECIAL_MEDIA_PATH` anchor and mount metadata; editable paths cannot choose that root. The active mount must be `fuse.rclone` with source `zurg-magic:`. Paths and file links stay within the selected scan path, and nested or ambiguous mounts fail closed. Delete actions remain constrained to the original `SPECIAL_MEDIA_PATH` tree.
