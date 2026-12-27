#!/bin/bash
# In GitHub Actions: pushes the logs, screenshots and .ipa of this run to the "results" branch
# (a single commit, replaced every time). Needs GH_TOKEN.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf results && mkdir results
cp logs/*.log results/ 2>/dev/null || true
cp ios/out/* results/ 2>/dev/null || true
cd results
echo "commit ${GITHUB_SHA:-?} run ${GITHUB_RUN_ID:-?}" > RUN.txt
git init -q
git checkout -q -b results
git add -A
git -c user.name=github-actions -c user.email=github-actions@users.noreply.github.com commit -qm "results of ${GITHUB_SHA:-?}"
git push -qf "https://x-access-token:${GH_TOKEN}@github.com/${GITHUB_REPOSITORY}.git" results
