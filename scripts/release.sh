#!/usr/bin/env bash
# One command to ship an update: test -> stamp version -> changelog -> commit -> push.
# Cloudflare (once connected to the GitHub repo) puts every push to main live by itself.
# Usage:  scripts/release.sh "what changed"        (bumps the patch number: 0.11.0 -> 0.11.1)
#         scripts/release.sh "what changed" minor  (0.11.1 -> 0.12.0)
# The map data (web/tiles, web/data) is rebuilt separately with: python3 scripts/build_map.py
set -euo pipefail
cd "$(dirname "$0")/.."
MSG="${1:?Say what changed, e.g. scripts/release.sh \"Fix rank badges\"}"; PART="${2:-patch}"

echo "1/5 Tests"
python3 -m pytest -q
if command -v node >/dev/null; then node --test tests/web/*.test.js; else echo "  (node not installed: skipped the web app tests)"; fi

echo "2/5 Bump version"
OLD=$(cat VERSION); IFS=. read -r MA MI PA <<<"$OLD"
case "$PART" in major) MA=$((MA+1)); MI=0; PA=0;; minor) MI=$((MI+1)); PA=0;; *) PA=$((PA+1));; esac
NEW="$MA.$MI.$PA"; echo "$NEW" > VERSION
# the version goes into the app too: the offline helper (sw.js) then swaps in the new files on every phone
python3 - "$NEW" <<'P'
import json, pathlib, re, sys
v = sys.argv[1]
sw = pathlib.Path('web/sw.js'); sw.write_text(re.sub(r"const VERSION = '[^']*';", f"const VERSION = '{v}';", sw.read_text(), count=1))
pathlib.Path('web/version.json').write_text(json.dumps({'version': v}) + '\n')
P

echo "3/5 Changelog"
{ echo "## v$NEW - $(date +%Y-%m-%d)"; echo "- $MSG"; echo; cat CHANGELOG.md 2>/dev/null || true; } > CHANGELOG.tmp && mv CHANGELOG.tmp CHANGELOG.md

echo "4/5 Commit and push"
grep -qx 'web/config.js' .gitignore 2>/dev/null || echo 'web/config.js' >> .gitignore
git add -A
git reset -q web/config.js 2>/dev/null || true
git commit -m "v$NEW: $MSG" ${COMMIT_TRAILER:+-m "$COMMIT_TRAILER"}
git tag "v$NEW"
BRANCH=$(git rev-parse --abbrev-ref HEAD)
PUSHED=0
for wait in 0 2 4 8 16; do sleep "$wait"; if git push -u origin "$BRANCH"; then PUSHED=1; break; fi; echo "  push failed, retrying..."; done
[ "$PUSHED" = 1 ] || { echo "Could not push to GitHub. Check your internet, then run: git push"; exit 1; }
git push origin "v$NEW" 2>/dev/null || echo "  (version tag not pushed: harmless)"

echo "5/5 Done: v$NEW"
echo "  Try it on this computer:  python3 -m http.server 8080 -d web   then open http://localhost:8080"
echo "  Live site: Cloudflare rebuilds it from GitHub in about a minute (see DEPLOY.md)."
