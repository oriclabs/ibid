#!/usr/bin/env bash
# Decides what the Publish workflow (.github/workflows/release.yml) does in this run.
#
# Reads: EVENT (push | workflow_dispatch), GITHUB_REF, GITHUB_REF_NAME,
#   IN_WEBSITE / IN_CHROME / IN_EDGE / IN_FIREFOX (the ticked boxes of a hand run),
#   HAVE_CHROME / HAVE_EDGE / HAVE_FIREFOX (whether that store's credentials are all set),
#   and asks `gh release view` whether this version is already released.
# Writes: version, new, build, website, chrome, edge, firefox to $GITHUB_OUTPUT and a short
#   summary to $GITHUB_STEP_SUMMARY.
# Tested by tests/release.test.mjs with a stand-in for gh.
set -euo pipefail

if [ "$EVENT" = workflow_dispatch ] && [ "$GITHUB_REF" != refs/heads/main ]; then
  echo "::error::Publish runs from main only; this run is on $GITHUB_REF_NAME."
  exit 1
fi

v=$(node -p "require('./package.json').version")
# Only GitHub's own "release not found" means the version is new. Any other failure (an
# outage, a permission or token problem) stops here: guessing "new" would submit to the stores.
if lookup=$(gh release view "v$v" 2>&1 >/dev/null); then
  new=false
elif [ "$(printf '%s' "$lookup" | tr -d '\r' | head -n 1)" = "release not found" ]; then
  new=true
else
  echo "::error::Could not check whether v$v is already released: $lookup"
  exit 1
fi
echo "version=$v" >> "$GITHUB_OUTPUT"
echo "new=$new" >> "$GITHUB_OUTPUT"

if [ "$EVENT" = workflow_dispatch ]; then
  want_website=${IN_WEBSITE:-false}; want_chrome=${IN_CHROME:-false}; want_edge=${IN_EDGE:-false}; want_firefox=${IN_FIREFOX:-false}
else
  want_website=false; want_chrome=$new; want_edge=$new; want_firefox=$new
fi

echo "### Publishing Ibid $v" >> "$GITHUB_STEP_SUMMARY"
stores=false
decide() { # name wanted have-credentials
  local out=false
  if [ "$2" = true ]; then
    # On a push a store without credentials is skipped; ticked by hand, its job runs and
    # fails with a clear message, since the person asked for it.
    if [ "$3" = true ] || [ "$EVENT" = workflow_dispatch ]; then out=true
    else echo "::notice::$1: skipped, no credentials set"; fi
  fi
  if [ "$out" = true ]; then stores=true; fi
  echo "$1=$out" >> "$GITHUB_OUTPUT"
  echo "- $1: $([ "$out" = true ] && echo yes || echo no)" >> "$GITHUB_STEP_SUMMARY"
}
echo "website=$want_website" >> "$GITHUB_OUTPUT"
echo "- website: $([ "$want_website" = true ] && echo yes || echo no)" >> "$GITHUB_STEP_SUMMARY"
decide chrome "$want_chrome" "${HAVE_CHROME:-false}"
decide edge "$want_edge" "${HAVE_EDGE:-false}"
decide firefox "$want_firefox" "${HAVE_FIREFOX:-false}"

# Build when a store needs the zips, or a new version needs its GitHub release.
if [ "$stores" = true ] || { [ "$EVENT" = push ] && [ "$new" = true ]; }; then build=true; else build=false; fi
echo "build=$build" >> "$GITHUB_OUTPUT"
if [ "$new" = true ] && [ "$build" = true ]; then echo "- GitHub release v$v: yes" >> "$GITHUB_STEP_SUMMARY"; fi
