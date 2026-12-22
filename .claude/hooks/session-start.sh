#!/usr/bin/env bash
# Runs when a Claude Code session starts here. It only looks and reports, it never changes your files.
# Its output is read by Claude. Always exits 0 so it can never block a session.
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" 2>/dev/null || exit 0
FETCHED=1
GIT_TERMINAL_PROMPT=0 git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=8 fetch -q origin +main:refs/remotes/origin/main 2>/dev/null || {
  FETCHED=0
  echo "Note: could not reach GitHub, so this copy may be out of date."
}
BEHIND=$(git rev-list --count HEAD..origin/main 2>/dev/null || echo 0)
if [ "$BEHIND" -gt 0 ]; then
  echo "WARNING: this copy is $BEHIND commits behind GitHub main. Update it (git merge --ff-only origin/main) before editing, and tell the owner."
fi
MAIN_VERSION=$(git show origin/main:VERSION 2>/dev/null)
if [ "$FETCHED" = 1 ] && [ -n "$MAIN_VERSION" ] && [ -f scripts/check_live.sh ]; then
  OUT=$(WANT_VERSION="$MAIN_VERSION" bash scripts/check_live.sh 2>&1) || echo "$OUT Tell the owner."
fi
exit 0
