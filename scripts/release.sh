#!/usr/bin/env bash
# One command to ship an update: check -> stamp version -> changelog -> commit -> push.
# Cloudflare puts every push to main live by itself, after its own deploy gate (scripts/predeploy.mjs) passes.
# Usage:  scripts/release.sh "what changed"        (bumps the patch number: 0.11.0 -> 0.11.1)
#         scripts/release.sh "what changed" minor  (0.11.1 -> 0.12.0)
# The map data (web/tiles, web/data) is rebuilt separately with: python3 scripts/build_map.py
# Works with the bash that comes with macOS (3.2): keep it free of newer bash features.
set -euo pipefail
cd "$(dirname "$0")/.."
MSG="${1:?Say what changed, e.g. scripts/release.sh \"Fix rank badges\"}"
# the version is added in front by this script: drop one typed in front of the message ("v0.16.0: ...")
MSG=$(printf '%s' "$MSG" | sed -E 's/^v?[0-9]+\.[0-9]+\.[0-9]+:?[[:space:]]*//')
PART="${2:-patch}"

fail() {
  echo "$1" >&2
  exit 1
}

for tool in node npm; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is not installed: install Node 22 (LTS) from https://nodejs.org, then run this again."
done
command -v python3 >/dev/null 2>&1 || fail "python3 is not installed: install Python 3 from https://www.python.org, then run this again."
[ -d node_modules ] || { echo "First run: installing the check tools (npm ci, about a minute)"; npm ci; }

# True when Playwright's Chromium for this Playwright version is on this computer (asks Playwright where it would be).
chromium_installed() {
  local dirs dir
  npx playwright --version >/dev/null 2>&1 || return 1
  dirs=$(npx playwright install --dry-run chromium 2>/dev/null | sed -n 's/^ *Install location: *//p' | grep chromium) || return 1
  while IFS= read -r dir; do
    [ -d "$dir" ] || return 1
  done <<<"$dirs"
  return 0
}

echo "1/5 Checks (if one fails, the version is not touched: fix it and run this again)"
# the offline helper's packing list must match the files being shipped: update it first (harmless if already right)
node scripts/stamp-sw.mjs
npm run check
python3 -m pytest -q
if chromium_installed; then
  npm run e2e
else
  echo "  (browser tests skipped: install Chromium once with: npx playwright install chromium. GitHub runs them on every push.)"
fi

echo "2/5 Bump version"
# keep copies: if anything below fails before the commit, they go back so the next try uses the same number
BUMPED_FILES="VERSION web/sw.js web/version.json CHANGELOG.md"
BACKUP=$(mktemp -d)
COMMITTED=0
for f in $BUMPED_FILES; do
  if [ -f "$f" ]; then mkdir -p "$BACKUP/$(dirname "$f")" && cp "$f" "$BACKUP/$f"; fi
done
put_back() {
  local status=$? f
  if [ "$status" -ne 0 ] && [ "$COMMITTED" = 0 ]; then
    for f in $BUMPED_FILES; do
      if [ -f "$BACKUP/$f" ]; then cp "$BACKUP/$f" "$f"; fi
    done
    git reset -q 2>/dev/null || true
    echo "Stopped before the commit: put back $BUMPED_FILES as they were, so the next try uses the same version." >&2
  fi
  rm -rf "$BACKUP"
  exit "$status"
}
trap put_back EXIT

OLD=$(cat VERSION)
IFS=. read -r MA MI PA <<<"$OLD"
case "$PART" in
  major) MA=$((MA + 1)); MI=0; PA=0 ;;
  minor) MI=$((MI + 1)); PA=0 ;;
  *) PA=$((PA + 1)) ;;
esac
NEW="$MA.$MI.$PA"
echo "$NEW" >VERSION
# the version goes into the app too: the offline helper (sw.js) then offers the new files to every phone
python3 - "$NEW" <<'P'
import json, pathlib, re, sys
v = sys.argv[1]
sw = pathlib.Path('web/sw.js'); sw.write_text(re.sub(r"const VERSION = '[^']*';", f"const VERSION = '{v}';", sw.read_text(), count=1))
pathlib.Path('web/version.json').write_text(json.dumps({'version': v}) + '\n')
P
# version.json is one of the packed files, so the fingerprint changes too
node scripts/stamp-sw.mjs

echo "3/5 Changelog"
{
  echo "## v$NEW - $(date +%Y-%m-%d)"
  echo "- $MSG"
  echo
  cat CHANGELOG.md 2>/dev/null || true
} >CHANGELOG.tmp && mv CHANGELOG.tmp CHANGELOG.md

echo "4/5 Commit and push"
grep -qx 'web/config.js' .gitignore 2>/dev/null || echo 'web/config.js' >>.gitignore
git add -A
git reset -q web/config.js 2>/dev/null || true
echo "  Files in this commit:"
git diff --cached --name-status | sed 's/^/    /'
git commit -q -m "v$NEW: $MSG" ${COMMIT_TRAILER:+-m "$COMMIT_TRAILER"}
COMMITTED=1
git tag "v$NEW"

BRANCH=$(git rev-parse --abbrev-ref HEAD)
PUSHED=0
for wait in 0 2 4 8 16; do
  sleep "$wait"
  if OUTPUT=$(git push -u origin "$BRANCH" 2>&1); then
    PUSHED=1
    break
  fi
  echo "$OUTPUT" | sed 's/^/    /'
  case "$OUTPUT" in
    *rejected* | *non-fast-forward* | *"fetch first"*)
      echo "GitHub has changes this computer does not have yet (someone pushed first). v$NEW is committed here; run:"
      echo "  git pull --rebase && git push && git push origin v$NEW"
      exit 1
      ;;
  esac
  echo "  push failed (network?), trying again..."
done
[ "$PUSHED" = 1 ] || fail "Could not reach GitHub. v$NEW is committed here: check your internet, then run: git push && git push origin v$NEW"
if git push -q origin "v$NEW" 2>/dev/null; then
  echo "  Version tag v$NEW pushed."
else
  # some computers may only push branches (a cloud session): GitHub's CI adds the tag once its checks pass
  echo "  Version tag: this computer may not push tags; GitHub's CI adds v$NEW when its checks pass."
fi

echo "5/5 Done: v$NEW"
echo "  Try it on this computer:  npm run serve   then open http://127.0.0.1:8080"
echo "  Live site: Cloudflare checks and deploys it in a few minutes (see DEPLOY.md). If its checks fail, the live site"
echo "  stays on the last good version: look at Workers & Pages > hamba-nami-backend > Deployments."

# A push to main is not the same as being live: wait and look (up to 5 minutes).
if [ "$BRANCH" = main ]; then
  echo "  Checking the live site..."
  bash scripts/check_live.sh 300 ||
    echo "  v$NEW IS already pushed: do not run release.sh again. Find out why the live site has not caught up."
else
  echo "  Pushed to branch $BRANCH: NOT live until it is merged into main."
fi
