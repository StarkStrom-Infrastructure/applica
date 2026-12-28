#!/usr/bin/env bash
# Local fallback for .github/workflows/build.yml when GitHub Actions is unavailable.
# Builds (and optionally pushes) the backend and frontend images for a release like the workflow:
# license notices generated with the pinned bun image, linux/amd64, same labels, build args and tags,
# no cache for the `release` stage.
#
# Usage: scripts/release-local.sh build|push VERSION [REF]
#   build  images only, loaded locally as <name>:VERSION-local, nothing pushed
#   push   build both images, then push <name>:VERSION, :MAJOR.MINOR, :MAJOR, :latest, :SHORT_SHA;
#          refused if a newer version is tagged already (latest would move back)
#   VERSION like 1.21.0 (no "v"), REF defaults to origin/master
# Afterwards tag and release by hand, see docs/2-development.md.
# Variables: REGISTRY (default ghcr.io), OWNER (default: owner of the origin remote),
#   REPO_NAME (default applica), GH_USER (default: OWNER, used for docker login).
# Credentials: `gh auth token` is used for docker login into a throwaway DOCKER_CONFIG, removed on exit.
set -euo pipefail
PHASE=${1:?build|push} VER=${2:?version like 1.21.0} REF=${3:-origin/master}
[[ $PHASE == build || $PHASE == push ]] || { echo "usage: $0 build|push VERSION [REF]" >&2; exit 2; }
[[ $VER =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "bad version" >&2; exit 2; }
REPO=$(git rev-parse --show-toplevel)
ORIGIN=$(git -C "$REPO" remote get-url origin)
SLUG=${ORIGIN%.git}; SLUG=${SLUG#*github.com[:/]}   # owner/name
REGISTRY=${REGISTRY:-ghcr.io}
OWNER=${OWNER:-${SLUG%%/*}}
REPO_NAME=${REPO_NAME:-${SLUG##*/}}
GH_USER=${GH_USER:-$OWNER}
OWNER_LC=${OWNER,,}
WT=$(mktemp -d)
DOCKER_CONFIG=$(mktemp -d "${XDG_RUNTIME_DIR:-/tmp}/dockercfg.XXXX"); export DOCKER_CONFIG
cleanup() { docker buildx stop "$REPO_NAME-rel" >/dev/null 2>&1 || true; rm -rf "$DOCKER_CONFIG"; git -C "$REPO" worktree remove --force "$WT" 2>/dev/null || true; }
trap cleanup EXIT
git -C "$REPO" fetch -q --tags origin
if [[ $PHASE == push ]]; then
  newest=$({ git -C "$REPO" tag --list 'v*' | sed -n 's/^v\([0-9]*\.[0-9]*\.[0-9]*\)$/\1/p'; echo "$VER"; } | sort -V | tail -n1)
  [[ $newest == "$VER" ]] || { echo "v$newest is newer than v$VER" >&2; exit 1; }
fi
git -C "$REPO" worktree add -q --detach "$WT" "$REF"
SHA=$(git -C "$WT" rev-parse HEAD); SHORT=${SHA:0:7}
echo "Building v$VER from $SHORT"
# license notices (frontend/public/licenses.json) with the pinned bun, as the workflow does
BUN=$(sed -n 's/^FROM \([^ ]*\).*/\1/p' "$WT/backend/Dockerfile" | head -n1)
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$WT:/w" -w /w "$BUN" sh -c \
  '(cd backend && bun install --frozen-lockfile >/dev/null) && cd frontend && bun install --frozen-lockfile >/dev/null && bun run licenses:generate >/dev/null && bun -e '\''const l = require("./public/licenses.json"); if (!l.frontend?.length || !l.backend?.length) process.exit(1)'\'''
# GPL: the license travels with both images
cp "$WT/LICENSE" "$WT/NOTICE" "$WT/backend/"
cp "$WT/LICENSE" "$WT/NOTICE" "$WT/frontend/public/"
echo "licenses.json $(wc -c < "$WT/frontend/public/licenses.json") bytes"
AUTHOR='GoliathLabs (https://github.com/GoliathLabs)'
CREATED=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
docker buildx create --name "$REPO_NAME-rel" --use >/dev/null 2>&1 || docker buildx use "$REPO_NAME-rel"
if [[ $PHASE == push ]]; then
  gh auth token | docker login "$REGISTRY" -u "$GH_USER" --password-stdin >/dev/null
fi
MAJ=${VER%%.*} MIN=${VER%.*}
for img in backend frontend; do
  ref=$(sed -n 's/^FROM \([^ ]*\).*/\1/p' "$WT/$img/Dockerfile" | head -n1)
  name=$REGISTRY/$OWNER_LC/$REPO_NAME-$img
  tags=(-t "$name:$VER" -t "$name:$MIN" -t "$name:$MAJ" -t "$name:latest" -t "$name:$SHORT")
  [[ $PHASE == push ]] || tags=(-t "$name:$VER-local")
  docker buildx build "$WT/$img" -f "$WT/$img/Dockerfile" --platform linux/amd64 --load --no-cache-filter release \
    --provenance=false "${tags[@]}" \
    --label "org.opencontainers.image.authors=$AUTHOR" \
    --label "org.opencontainers.image.source=https://github.com/$SLUG" \
    --label "org.opencontainers.image.created=$CREATED" \
    --label "org.opencontainers.image.revision=$SHA" \
    --label "org.opencontainers.image.licenses=GPL-3.0-only" \
    --label "org.opencontainers.image.version=$VER" \
    --label "org.opencontainers.image.base.name=${ref%@*}" \
    --label "org.opencontainers.image.base.digest=${ref##*@}" \
    --build-arg "VERSION=v$VER" --build-arg "COMMIT=$SHA" \
    >/dev/null 2>"$WT/$img.build.log" || { tail -20 "$WT/$img.build.log" >&2; exit 1; }
done
# only now that both exist: a failed build must not leave one image published
if [[ $PHASE == push ]]; then
  for img in backend frontend; do
    name=$REGISTRY/$OWNER_LC/$REPO_NAME-$img
    for tag in "$VER" "$MIN" "$MAJ" latest "$SHORT"; do
      out=$(docker push "$name:$tag")
    done
    echo "$img $(grep -o 'digest: sha256:[0-9a-f]*' <<< "$out" || true)"
  done
fi
echo "OK ($PHASE v$VER $SHORT)"
