#!/usr/bin/env python3
"""Prints the newest available iPhone (a Pro, not a Max) and iPad simulators, as
iphone=<udid> and ipad=<udid> lines for $GITHUB_OUTPUT."""
import json
import re
import subprocess

devices = json.loads(subprocess.check_output(["xcrun", "simctl", "list", "devices", "available", "-j"]))["devices"]


def runtime_version(runtime):
    m = re.search(r"iOS-(\d+)-(\d+)", runtime)
    return (int(m.group(1)), int(m.group(2))) if m else None


def model_number(name):
    m = re.search(r"(\d+)", name)
    return int(m.group(1)) if m else 0


for version, runtime in sorted(((runtime_version(r), r) for r in devices if runtime_version(r)), reverse=True):
    found = devices[runtime]
    phones = [d for d in found if d["name"].startswith("iPhone") and "Pro" in d["name"] and "Max" not in d["name"]]
    phones = phones or [d for d in found if d["name"].startswith("iPhone")]
    pads = [d for d in found if d["name"].startswith("iPad Pro") and "13" in d["name"]]
    pads = pads or [d for d in found if d["name"].startswith("iPad Pro")] or [d for d in found if d["name"].startswith("iPad")]
    if phones and pads:
        phone = max(phones, key=lambda d: model_number(d["name"]))
        pad = max(pads, key=lambda d: d["name"])
        print(f"iphone={phone['udid']}")
        print(f"ipad={pad['udid']}")
        print(f"names={phone['name']} and {pad['name']}, iOS {version[0]}.{version[1]}")
        break
else:
    raise SystemExit("No iPhone and iPad simulators available")
