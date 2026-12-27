#!/bin/bash
# Boots an iPhone in the simulator, runs the app against a pretend adapter and leaves screenshots and
# reports in ios/out/. Run ios/build.sh first.
set -euo pipefail
cd "$(dirname "$0")/.."
ID=com.heajaab.obd2scanner

DEVICE=$(xcrun simctl list devices available -j | python3 -c '
import json, re, sys
devices = json.load(sys.stdin)["devices"]
def version(runtime):
    return [int(n) for n in re.findall(r"\d+", runtime.split("SimRuntime.")[-1])]
for runtime in sorted((r for r in devices if ".iOS-" in r), key=version, reverse=True):
    phones = [d for d in devices[runtime] if d["name"].startswith("iPhone")]
    if phones:
        print(runtime.split("SimRuntime.")[-1], phones[0]["name"], file=sys.stderr)
        print(phones[0]["udid"])
        break
')
xcrun simctl boot "$DEVICE" || true
xcrun simctl bootstatus "$DEVICE" -b

node test/fake_car.js > out/fake_car.log 2>&1 &
CAR=$!
trap 'kill $CAR 2>/dev/null || true' EXIT

xcrun simctl install "$DEVICE" build/sim/OBD2CarScanner.app

play() {   # $1 = number of the run
  SIMCTL_CHILD_OBD_TEST=1 xcrun simctl launch "$DEVICE" $ID
  local data report
  data=$(xcrun simctl get_app_container "$DEVICE" $ID data)
  report="$data/Documents/report.json"
  for _ in $(seq 1 120); do
    [ -f "$report" ] && break
    sleep 2
  done
  sleep 1
  xcrun simctl io "$DEVICE" screenshot "out/phone-$1.png" || true
  cp "$data"/Documents/*.png out/ 2>/dev/null || true
  if [ -f "$report" ]; then
    mv "$report" "out/report-$1.json"
  else
    echo "run $1: the app wrote no report"
  fi
  xcrun simctl terminate "$DEVICE" $ID || true
  xcrun simctl spawn "$DEVICE" log show --last 3m --style compact --predicate 'process == "OBD2CarScanner"' 2>/dev/null \
    | grep -v "com.apple.WebKit" | tail -n 250 > "out/app-$1.log" || true
  sleep 2
}
play 1
play 2

cp ~/Library/Logs/DiagnosticReports/OBD2CarScanner* out/ 2>/dev/null || true

python3 - <<'EOF'
import json, sys
failed = 0
for n in (1, 2):
    try:
        report = json.load(open(f'out/report-{n}.json', encoding='utf-8'))
    except OSError:
        print(f'run {n}: no report')
        failed += 1
        continue
    for step in report['steps']:
        print('PASS' if step['ok'] else 'FAIL', f"run {n}: {step['name']}", '' if step['ok'] else step['seen'])
        failed += not step['ok']
sys.exit(1 if failed else 0)
EOF
