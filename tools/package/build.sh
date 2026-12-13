#!/usr/bin/env bash
# Build one native, internal candidate in an isolated source tree.
set -euo pipefail
umask 077
py="${RC_PYTHON:-python3}"
cd "$(dirname "$0")/../.."
test "$#" -eq 1 || { echo "Usage: tools/package/build.sh <new-directory>"; exit 2; }
test -z "$(git status --porcelain)" || { echo 'Commit or isolate changes first'; exit 1; }
test ! -e "$1" || { echo "Destination already exists"; exit 1; }
out=$("$py" -c 'import sys,pathlib; print(pathlib.Path(sys.argv[1]).resolve())' "$1")
case "$out/" in "$PWD/"*) echo "Use a destination outside the private repository"; exit 1;; esac
rev=$(git rev-parse HEAD)
work=$(mktemp -d)
cleanup(){ "$py" -c 'import sys,shutil;shutil.rmtree(sys.argv[1])' "$work"; }
trap cleanup EXIT
git -c core.autocrlf=false archive "$rev" LICENSE Apache-2.0.txt tools/package AGENTS.md README.md NOTICE THIRD_PARTY_NOTICES.md docs/usage.md local web-client relay phodex-bridge/src phodex-bridge/package.json phodex-bridge/package-lock.json | tar xf - -C "$work"
(
  cd "$work"
  for dir in tools/package phodex-bridge web-client relay; do
    (cd "$dir" && npm ci --ignore-scripts --no-audit --no-fund)
  done
  os=$(go env GOOS)
  arch=$(go env GOARCH)
  test "$os/$arch" = "$(go env GOHOSTOS)/$(go env GOHOSTARCH)"
  case "$os" in darwin) os=macos;; windows|linux) :;; *) exit 1;; esac
  case "$arch" in amd64) arch=x64;; arm64) :;; *) exit 1;; esac
  exe=RemoteCoding
  if [ "$os" = windows ]; then exe=RemoteCoding.exe; fi
  "$py" tools/package/runtime.py "$os" "$arch"
  ./node --no-lazy tools/package/compile.mjs
  (cd tools/package && GOWORK=off GO111MODULE=on CGO_ENABLED=0 go build -trimpath -buildvcs=false -ldflags="-s -w" -o "$exe" .)
  if [ "$os" = macos ]; then
    # Go signs arm64 automatically. Give the Intel candidate the same ad-hoc integrity check.
    if [ "$arch" = x64 ]; then
      codesign --force --sign - --timestamp=none "tools/package/$exe"
    fi
    codesign --verify --strict "tools/package/$exe"
  fi
  "$py" tools/package/candidate.py "$out" "$os" "$arch" "$exe"
)
echo "Internal candidate only. Do not publish. Source $rev"
