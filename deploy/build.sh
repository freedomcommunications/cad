#!/usr/bin/env bash
# Builds the release files into dist/. The tag sets the version number.   Usage: deploy/build.sh owner/repo v1.0.0
set -euo pipefail; cd "$(dirname "$0")/.."
[[ ${1:-} =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || { echo "Usage: deploy/build.sh owner/repo v1.0.0"; exit 1; }
V=${2:-}; V=${V#v}; [[ $V =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "The tag has to look like v1.0.0, not \"${2:-}\"."; exit 1; }
rm -rf dist; mkdir -p dist/advanced-cad
cp -r server public deploy node_modules package.json package-lock.json install.sh README.md THIRD-PARTY.md dist/advanced-cad/
printf '%s\n' "$1" > dist/advanced-cad/REPO
sed -i "s/\"version\": *\"[^\"]*\"/\"version\":\"$V\"/" dist/advanced-cad/package.json; grep -qF "\"version\":\"$V\"" dist/advanced-cad/package.json
sed "s#@REPO@#$1#" deploy/get.sh > dist/get.sh
cd dist; tar -czf advanced-cad.tar.gz --owner=0 --group=0 advanced-cad; sha256sum advanced-cad.tar.gz > advanced-cad.tar.gz.sha256
