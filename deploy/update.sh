#!/usr/bin/env bash
# Runs as root when an admin presses Update. It takes nothing from the web page: the repo comes from a
# root-owned file, and the download has to match the checksum published with the release.
set -euo pipefail
main() {
  local st=/var/lib/advanced-cad-update repo t
  install -d -m 755 "$st"; rm -f /var/lib/advanced-cad/update-request
  note() { printf '%s' "$1" > "$st/status.new"; chmod 644 "$st/status.new"; mv "$st/status.new" "$st/status"; }
  exec 9> "$st/lock"; flock -n 9 || exit 0
  t=$(mktemp -d); trap "rm -rf '$t'" EXIT
  repo=$(cat /etc/advanced-cad/repo 2>/dev/null || true)
  [[ $repo =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || { note "Failed: this copy doesn't know which GitHub project it came from."; exit 1; }
  note "Downloading the update"
  local base="https://github.com/$repo/releases/latest/download"
  { curl -fsSL --retry 2 "$base/advanced-cad.tar.gz" -o "$t/advanced-cad.tar.gz" && curl -fsSL --retry 2 "$base/advanced-cad.tar.gz.sha256" -o "$t/advanced-cad.tar.gz.sha256"; } || { note "Failed: couldn't download from GitHub. Nothing was changed."; exit 1; }
  (cd "$t" && sha256sum -c --quiet advanced-cad.tar.gz.sha256) || { note "Failed: the download was damaged. Nothing was changed."; exit 1; }
  tar -xzf "$t/advanced-cad.tar.gz" -C "$t" --no-same-owner
  note "Backing up and installing"
  if CAD_UNATTENDED=1 bash "$t/advanced-cad/install.sh" > "$st/last.log" 2>&1 9>&-; then note "Updated"; else note "Failed: the update didn't start, so the previous version was put back. Details are in $st/last.log"; exit 1; fi
}
main "$@"; exit
