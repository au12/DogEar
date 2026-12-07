#!/usr/bin/env python3
"""Copies the screenshots attached to test results (xcresulttool export attachments output)
into a folder, named as the tests named them: export-screenshots.py <exported dir> <out dir>."""
import json
import pathlib
import re
import shutil
import sys

src, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
manifest = src / "manifest.json"
if not manifest.exists():
    raise SystemExit(f"No manifest in {src}")
for test in json.loads(manifest.read_text()):
    for a in test.get("attachments", []):
        exported = a.get("exportedFileName")
        if not exported or not exported.lower().endswith(".png"):
            continue
        name = a.get("suggestedHumanReadableName") or exported
        # "iphone-list_0_6B3C….png" -> "iphone-list.png"
        name = re.sub(r"_\d+_[0-9A-Fa-f-]{8,}\.png$", ".png", name)
        if not name.lower().endswith(".png"):
            name += ".png"
        shutil.copy(src / exported, out / name)
        print(out / name)
