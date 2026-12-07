#!/bin/sh
# After the app tests in CI: the screenshots into shots-apple/, and when a test failed (even if it
# passed when run again), what went wrong (each test's result, and the screen's hierarchy) in the
# log. Argument: mac or ios.
r="$1"
result="$RUNNER_TEMP/$r.xcresult"
[ -d "$result" ] || { echo "No test results"; exit 0; }
xcrun xcresulttool export attachments --path "$result" --output-path "$RUNNER_TEMP/attachments-$r" > /dev/null \
  && python3 apple/scripts/export-screenshots.py "$RUNNER_TEMP/attachments-$r" shots-apple "$r"
# Also when a test only passed the second time, so a flaky one doesn't go unnoticed.
if ! grep -q "\*\* TEST SUCCEEDED \*\*" "$RUNNER_TEMP/xcodebuild-$r.log" 2>/dev/null \
  || grep -q "^Test Case .* failed (" "$RUNNER_TEMP/xcodebuild-$r.log" 2>/dev/null; then
  echo "::group::Test results"
  xcrun xcresulttool get test-results tests --path "$result" --compact | python3 -c '
import json, sys
def walk(n, d=0):
    if n.get("nodeType") in ("Test Case", "Failure Message", "Device", "Test Suite", "Repetition"):
        print("  " * d + n.get("nodeType", "") + ": " + n.get("name", "") + (" [" + n["result"] + "]" if n.get("result") else ""))
    for c in n.get("children", []):
        walk(c, d + 1)
for t in json.load(sys.stdin).get("testNodes", []):
    walk(t)
' || true
  echo "::endgroup::"
  for f in "$RUNNER_TEMP/attachments-$r"/*.txt; do
    [ -f "$f" ] || continue
    echo "::group::Attachment $(basename "$f")"
    head -c 80000 "$f"
    echo
    echo "::endgroup::"
  done
  for f in "$RUNNER_TEMP"/app-*.log; do
    [ -f "$f" ] || continue
    echo "::group::App log $(basename "$f")"
    tail -n 300 "$f"
    echo "::endgroup::"
  done
  for f in server-*.log; do
    [ -f "$f" ] || continue
    echo "::group::Server log $f"
    tail -n 80 "$f" | cut -c1-400
    echo "::endgroup::"
  done
fi

exit 0
