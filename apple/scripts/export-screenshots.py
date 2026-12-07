#!/usr/bin/env python3
"""Copies the screenshots attached to test results (xcresulttool export attachments output)
into a folder, named as the tests named them, and what the screen showed when a test failed
(failure-<prefix>-<n>.png): export-screenshots.py <exported dir> <out dir> [prefix]."""
import json
import pathlib
import re
import shutil
import struct
import subprocess
import sys

src, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
prefix = sys.argv[3] if len(sys.argv) > 3 else "test"
out.mkdir(parents=True, exist_ok=True)
manifest = src / "manifest.json"
if not manifest.exists():
    raise SystemExit(f"No manifest in {src}")
snapshots = 0


def upright(path):
    """An iPad is tested in landscape, but its screenshots come back sideways (the screen's top
    on the right): turn those a quarter to the left, with sips. An iPad's screenshots are named
    for it; the screens kept when a test failed are told apart by shape (an iPhone's is narrower)."""
    data = path.read_bytes()[:24]
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        return
    width, height = struct.unpack(">II", data[16:24])
    ipad = "ipad" in path.name or (prefix == "ios" and path.name.startswith("failure-") and width / height > 0.6)
    if ipad and height > width:
        subprocess.run(["sips", "-r", "270", str(path)], check=True, stdout=subprocess.DEVNULL)


for test in json.loads(manifest.read_text()):
    for a in test.get("attachments", []):
        exported = a.get("exportedFileName")
        if not exported:
            continue
        name = a.get("suggestedHumanReadableName") or exported
        if name.startswith("UI Snapshot") and (src / exported).read_bytes()[:8] == b"\x89PNG\r\n\x1a\n":
            # What the screen showed when a test failed (for the CI debug branch).
            snapshots += 1
            shutil.copy(src / exported, out / f"failure-{prefix}-{snapshots}.png")
            upright(out / f"failure-{prefix}-{snapshots}.png")
            continue
        if exported.lower().endswith(".txt") and name.startswith("hierarchy-"):
            shutil.copy(src / exported, out / re.sub(r"_\d+_[0-9A-Fa-f-]{8,}\.txt$", ".txt", name.replace(":", "-")))
            continue
        # Screenshots are PNGs, whatever the exported file is called.
        if (src / exported).read_bytes()[:8] != b"\x89PNG\r\n\x1a\n":
            continue
        # "iphone-list_0_6B3C….png" -> "iphone-list.png"
        name = re.sub(r"_\d+_[0-9A-Fa-f-]{8,}(\.\w+)?$", "", name)
        name = re.sub(r"\.png$", "", name, flags=re.I) + ".png"
        shutil.copy(src / exported, out / name)
        upright(out / name)
        print(out / name)
