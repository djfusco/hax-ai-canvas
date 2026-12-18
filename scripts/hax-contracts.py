#!/usr/bin/env python3
"""Install/review exact upstream HAX contracts; --check is offline and read-only.

The generated vendor files are unchanged upstream artifacts. Updating pins is a
review decision: do not auto-track main. --upstream-check verifies pinned remote
bytes as well as installed bytes, not the compatibility of a future release.
"""
import argparse
import hashlib
import json
from pathlib import Path
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
PROVENANCE = ROOT / "python/app/static/vendor/hax-contracts.json"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--upstream-check", action="store_true")
    parser.add_argument("--target-check", action="store_true",
                        help="Check browser.hax.cloud's checker against the reviewed pin, never execute it.")
    args = parser.parse_args()
    records = json.loads(PROVENANCE.read_text())["artifacts"]
    if args.target_check:
        with urllib.request.urlopen("https://browser.hax.cloud/hax-site-check.js", timeout=30) as response:
            target = response.read(128 * 1024)
        if hashlib.sha256(target).hexdigest() != records[0]["sha256"]:
            raise SystemExit("Target checker has drifted: review before changing the pin.")
        print("Target HAX checker matches the reviewed pin.")
        return
    # Fetch and validate everything before installation. Never execute downloads.
    pending = []
    for record in records:
        path = ROOT / record["local"]
        if args.check or args.upstream_check:
            data = path.read_bytes()
            if hashlib.sha256(data).hexdigest() != record["sha256"]:
                raise SystemExit("Installed contract differs: " + record["local"])
        if not args.check or args.upstream_check:
            with urllib.request.urlopen(record["url"], timeout=30) as response:
                data = response.read(128 * 1024)
            if hashlib.sha256(data).hexdigest() != record["sha256"]:
                raise SystemExit("Remote contract differs: " + record["url"])
            pending.append((path, data))
    if not args.check and not args.upstream_check:
        for path, data in pending:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
    print("HAX pinned contracts verified (" + str(len(records)) + " artifacts).")


if __name__ == "__main__":
    main()
