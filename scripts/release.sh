#!/usr/bin/env bash
# One command to ship an update: test -> rebuild demo data -> bump version -> commit -> push -> open the app.
# Usage:  scripts/release.sh "what changed"        (bumps the patch number: 0.8.1 -> 0.8.2)
#         scripts/release.sh "what changed" minor  (0.8.1 -> 0.9.0)
set -euo pipefail
cd "$(dirname "$0")/.."
MSG="${1:?Say what changed, e.g. scripts/release.sh \"Fix rank badges\"}"; PART="${2:-patch}"

echo "1/5 Tests"
python3 -m pytest -q

echo "2/5 Rebuild web data from the planner"
python3 scripts/export_web_data.py data/regions/durban-south-demo.json web/data.json
python3 - <<'P'
import pathlib
d = pathlib.Path('web/data.json').read_text()
pathlib.Path('web/data.js').write_text('// Demo trips exported by scripts/export_web_data.py\nwindow.HAMBA_DATA = ' + d + ';\n')
P

echo "3/5 Bump version"
OLD=$(cat VERSION); IFS=. read -r MA MI PA <<<"$OLD"
case "$PART" in major) MA=$((MA+1)); MI=0; PA=0;; minor) MI=$((MI+1)); PA=0;; *) PA=$((PA+1));; esac
NEW="$MA.$MI.$PA"; echo "$NEW" > VERSION
{ echo "## v$NEW - $(date +%Y-%m-%d)"; echo "- $MSG"; echo; cat CHANGELOG.md 2>/dev/null || true; } > CHANGELOG.tmp && mv CHANGELOG.tmp CHANGELOG.md

echo "4/5 Commit and push"
grep -qx 'web/config.js' .gitignore 2>/dev/null || echo 'web/config.js' >> .gitignore
git add -A
git reset -q web/config.js 2>/dev/null || true
git commit -m "v$NEW: $MSG" ${COMMIT_TRAILER:+-m "$COMMIT_TRAILER"}
git tag "v$NEW"
git push && git push --tags

echo "5/5 Open the app"
open web/index.html 2>/dev/null || true
echo "Shipped v$NEW"
