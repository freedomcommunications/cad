#!/usr/bin/env bash
# One-command install: downloads the newest release, checks it, and starts the installer.
set -euo pipefail
main() {
  [ "$(id -u)" = 0 ] || { echo "Run this with sudo."; exit 1; }
  local base="https://github.com/@REPO@/releases/latest/download" t
  t=$(mktemp -d); trap "rm -rf '$t'" EXIT; cd "$t"
  echo "Downloading Advanced CAD"
  curl -fsSLO "$base/advanced-cad.tar.gz"; curl -fsSLO "$base/advanced-cad.tar.gz.sha256"
  sha256sum -c --quiet advanced-cad.tar.gz.sha256 || { echo "The download was damaged. Try again."; exit 1; }
  tar -xzf advanced-cad.tar.gz --no-same-owner
  bash advanced-cad/install.sh
}
main "$@"
