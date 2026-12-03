#!/usr/bin/env bash
# Serves the newest build on the repo's `deploy` branch, which CI writes after
# the tests pass on main. sparcd-site.timer runs this every minute as the
# sparcd-site user. Each build unpacks into its own folder under releases/, and
# one symlink swap moves the home page and every app over together.
set -euo pipefail

REPO="${SITE_REPO:-Juli4nG/sparcd-next}"
SITE=/srv/sparcd-next/site
KEEP=3

# systemd never runs two of these at once, so a staging folder left now is
# from a run that was killed.
rm -rf "$SITE"/releases/.incoming-*

want=$(git ls-remote "https://github.com/$REPO" refs/heads/deploy | cut -f1)
[ -n "$want" ] || { echo "no deploy branch yet"; exit 0; }

if [ "$(readlink "$SITE/current" || true)" != "releases/$want" ]; then
  new="$SITE/releases/$want"
  if [ ! -d "$new" ]; then
    tmp=$(mktemp -d "$SITE/releases/.incoming-XXXXXX")
    curl -fsS --max-time 120 "https://codeload.github.com/$REPO/tar.gz/$want" | tar -xz -C "$tmp" --strip-components=1
    # Only folders and plain files: a link could point Caddy outside the build.
    [ -z "$(find "$tmp" ! -type d ! -type f -print -quit)" ] || { echo "build $want holds links or special files" >&2; exit 1; }
    [ -s "$tmp/SOURCE" ] || { echo "build $want has no SOURCE" >&2; exit 1; }
    for app in home upload tag; do
      [ -f "$tmp/$app/index.html" ] || { echo "build $want has no $app/index.html" >&2; exit 1; }
    done
    # A tab opened before the switch still asks for its own hashed files, such
    # as the Uploader's worker when an upload starts. Each build's own list
    # keeps the carried files to one build back.
    for dir in "$tmp"/*/assets; do
      app=$(basename "$(dirname "$dir")")
      ls "$tmp/$app/assets" > "$tmp/$app/.assets"
      if [ -f "$SITE/current/$app/.assets" ]; then
        (cd "$SITE/current/$app/assets" && xargs -r -a ../.assets cp -t "$tmp/$app/assets/")
      fi
    done
    chmod -R a+rX "$tmp"
    mv "$tmp" "$new"
  fi
  ln -sfn "releases/$want" "$SITE/current.next"
  mv -T "$SITE/current.next" "$SITE/current"
  echo "serving main $(cat "$new/SOURCE") (deploy commit $want)"
fi

# Keep the newest few builds for a manual rollback, and never the one served.
served=$(readlink "$SITE/current" || true)
ls -1t "$SITE/releases" | tail -n +$((KEEP + 1)) | while read -r old; do
  [ "releases/$old" = "$served" ] || rm -rf "${SITE:?}/releases/$old"
done
