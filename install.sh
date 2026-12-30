#!/usr/bin/env bash
# Advanced CAD installer for Ubuntu Server. Run it again with a newer copy to update; your data is kept.
set -euo pipefail
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP=/opt/advanced-cad; ETC=/etc/advanced-cad; DATA=/var/lib/advanced-cad; BACK=/var/backups/advanced-cad; SVC=advanced-cad
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }
ask() { local a; read -r -p "$1 [$2]: " a </dev/tty; printf '%s' "${a:-$2}"; }
pg() { runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -qtA "$@"; }

[ "$(id -u)" = 0 ] || die "Run this with sudo:  sudo bash install.sh"
command -v apt-get >/dev/null || die "This installer is for Ubuntu Server."
case "$(uname -m)" in x86_64) NA=x64; PA=x86_64 ;; aarch64) NA=arm64; PA=arm64 ;; *) die "This computer's processor isn't supported." ;; esac
cd /

AUTO=${CAD_UNATTENDED:-}
UPDATE=no; [ -f "$ETC/env" ] && UPDATE=yes
NEWADMIN=yes
if [ $UPDATE = yes ]; then
  say "Advanced CAD is already installed. This will update it and keep your data."
  PORT=$(sed -n 's/^PORT=//p' "$ETC/env")
  if [ -n "$AUTO" ]; then NEWADMIN=no; else case "$(ask "Set a new admin login or reset an admin password? (y/n)" n)" in y*|Y*) ;; *) NEWADMIN=no ;; esac; fi
else
  [ -z "$AUTO" ] || die "Advanced CAD isn't installed yet."
  say "Advanced CAD setup"
  while :; do
    PORT=$(ask "Port for the web page" 8800)
    if ! [[ $PORT =~ ^[0-9]{4,5}$ ]] || [ "$PORT" -gt 65535 ]; then echo "Use a number from 1024 to 65535."; continue; fi
    if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then echo "Something else already uses port $PORT. Pick another."; continue; fi
    break
  done
fi
if [ $NEWADMIN = yes ]; then
  while :; do ADMIN=$(ask "Admin username" admin); [[ $ADMIN =~ ^[A-Za-z0-9._-]{2,40}$ ]] && break; echo "Use letters, numbers, dots and dashes only."; done
  while :; do
    read -r -s -p "Admin password (at least 8 characters): " P1 </dev/tty; echo
    read -r -s -p "Type it again: " P2 </dev/tty; echo
    if [ "$P1" != "$P2" ]; then echo "Those didn't match."; elif [ ${#P1} -lt 8 ]; then echo "That's too short."; else break; fi
  done
fi

say "Installing the database"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq || echo "Couldn't refresh the package list. Carrying on."
apt-get -o DPkg::Lock::Timeout=180 install -y -qq postgresql curl ca-certificates xz-utils tar >/dev/null
systemctl enable --now postgresql >/dev/null 2>&1 || true
for _ in $(seq 30); do pg -c 'select 1' >/dev/null 2>&1 && break; sleep 1; done
pg -c 'select 1' >/dev/null || die "The database didn't start. Check it with:  systemctl status postgresql"

id cad >/dev/null 2>&1 || useradd --system --home "$DATA" --shell /usr/sbin/nologin cad
install -d -m 755 "$APP"; install -d -m 750 -o root -g cad "$ETC"; install -d -m 750 -o cad -g cad "$DATA"; install -d -m 700 "$BACK"
if [ $UPDATE = no ]; then
  PW=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
  [ "$(pg -c "select 1 from pg_roles where rolname='advanced_cad'")" = 1 ] || pg -c "create role advanced_cad login"
  printf "alter role advanced_cad password '%s';\n" "$PW" | pg -f - >/dev/null
  [ "$(pg -c "select 1 from pg_database where datname='advanced_cad'")" = 1 ] || pg -c "create database advanced_cad owner advanced_cad"
  DBPORT=$(pg -c 'show port')
  ( umask 027; printf 'DATABASE_URL=postgres://advanced_cad:%s@127.0.0.1:%s/advanced_cad\nPORT=%s\nCAD_DATA=%s\nPMTILES_BIN=%s\n' "$PW" "$DBPORT" "$PORT" "$DATA" "$APP/pmtiles" > "$ETC/env.new" )
  chgrp cad "$ETC/env.new"; mv "$ETC/env.new" "$ETC/env"
fi

cat > "$APP/backup.sh.new" <<'B'
#!/usr/bin/env bash
# Saves the whole database once a day and keeps 14 days.
set -euo pipefail; umask 077; cd /
out="/var/backups/advanced-cad/cad-$(date +%Y%m%d-%H%M%S).dump"
runuser -u postgres -- pg_dump -Fc advanced_cad > "$out.part" && mv "$out.part" "$out"
find /var/backups/advanced-cad -name 'cad-*.dump*' -mtime +14 -delete
B
chmod 755 "$APP/backup.sh.new"; mv "$APP/backup.sh.new" "$APP/backup.sh"
install -m 755 "$SRC/deploy/update.sh" "$APP/update.sh.new"; mv "$APP/update.sh.new" "$APP/update.sh"
if [ -f "$SRC/REPO" ]; then install -m 644 "$SRC/REPO" "$ETC/repo"; fi
if [ $UPDATE = yes ]; then say "Backing up before the update"; "$APP/backup.sh"; fi

T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
if [ ! -x "$APP/node/bin/node" ]; then
  say "Installing the program runtime"
  N=https://nodejs.org/dist/latest-v22.x
  curl -fsSL "$N/SHASUMS256.txt" -o "$T/sums"; F=$(grep -o "node-v[0-9.]*-linux-$NA\.tar\.xz" "$T/sums" | head -1)
  curl -fsSL "$N/$F" -o "$T/$F"; (cd "$T" && grep " $F\$" sums | sha256sum -c --quiet) || die "The runtime download was damaged. Run this again."
  mkdir "$T/node" && tar -xJf "$T/$F" -C "$T/node" --strip-components=1 --no-same-owner && rm -rf "$APP/node" && mv "$T/node" "$APP/node"
fi
if [ ! -x "$APP/pmtiles" ]; then
  say "Installing the map downloader"
  V=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/protomaps/go-pmtiles/releases/latest | sed 's#.*/v##') || V=
  if [ -n "$V" ] && curl -fsSL "https://github.com/protomaps/go-pmtiles/releases/download/v$V/go-pmtiles_${V}_Linux_$PA.tar.gz" -o "$T/p.tgz" && tar -xzf "$T/p.tgz" -C "$T" pmtiles; then install -m 755 "$T/pmtiles" "$APP/pmtiles"
  else echo "Couldn't get the map downloader. Everything else will work. Run this installer again later to add it."; fi
fi

say "Installing Advanced CAD"
rm -rf "$APP/app.new"; mkdir "$APP/app.new"
cp -r "$SRC/server" "$SRC/public" "$SRC/node_modules" "$SRC/package.json" "$APP/app.new/"
chown -R root:root "$APP/app.new"; chmod -R u=rwX,go=rX "$APP/app.new"
systemctl stop $SVC 2>/dev/null || true
rm -rf "$APP/app.old"; [ -d "$APP/app" ] && mv "$APP/app" "$APP/app.old"; mv "$APP/app.new" "$APP/app"
if [ $NEWADMIN = yes ]; then
  printf '%s' "$P1" | runuser -u cad -- bash -c "set -a; . $ETC/env; exec $APP/node/bin/node $APP/app/server/index.js add-admin '$ADMIN'"; unset P1 P2
fi

cat > /etc/systemd/system/$SVC.service <<U
[Unit]
Description=Advanced CAD
After=network-online.target postgresql.service
Wants=network-online.target
[Service]
User=cad
EnvironmentFile=$ETC/env
WorkingDirectory=$DATA
ExecStart=$APP/node/bin/node $APP/app/server/index.js
Restart=always
RestartSec=3
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=$DATA
[Install]
WantedBy=multi-user.target
U
cat > /etc/systemd/system/$SVC-backup.service <<U
[Unit]
Description=Advanced CAD daily backup
[Service]
Type=oneshot
ExecStart=$APP/backup.sh
U
cat > /etc/systemd/system/$SVC-backup.timer <<U
[Unit]
Description=Advanced CAD daily backup
[Timer]
OnCalendar=*-*-* 03:30
Persistent=true
[Install]
WantedBy=timers.target
U
cat > /etc/systemd/system/$SVC-update.service <<U
[Unit]
Description=Advanced CAD update
[Service]
Type=oneshot
ExecStart=$APP/update.sh
U
cat > /etc/systemd/system/$SVC-update.path <<U
[Unit]
Description=Watches for the Update button in Advanced CAD
[Path]
PathExists=$DATA/update-request
[Install]
WantedBy=multi-user.target
U
systemctl daemon-reload; systemctl enable $SVC $SVC-backup.timer $SVC-update.path >/dev/null 2>&1; systemctl restart $SVC $SVC-backup.timer
[ -n "$AUTO" ] || systemctl restart $SVC-update.path
if command -v ufw >/dev/null && ufw status | grep -q '^Status: active'; then
  # Home and VPN addresses only; the page is never opened to the internet.
  for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10; do ufw allow from $net to any port "$PORT" proto tcp comment 'Advanced CAD' >/dev/null; done
fi

WANT=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$APP/app/package.json" | head -1)
healthy() { for _ in $(seq 20); do curl -fs --noproxy 127.0.0.1 "http://127.0.0.1:$PORT/api/about" 2>/dev/null | grep -qF "\"version\":\"$1\"" && return 0; sleep 1; done; return 1; }
if ! healthy "$WANT"; then
  if [ $UPDATE = yes ] && [ -d "$APP/app.old" ]; then
    systemctl stop $SVC; rm -rf "$APP/app.bad"; mv "$APP/app" "$APP/app.bad"; mv "$APP/app.old" "$APP/app"; systemctl restart $SVC
    die "The new version didn't start, so the previous one was put back. See why with:  journalctl -u $SVC -n 50"
  fi
  die "It was installed but didn't start. See why with:  journalctl -u $SVC -n 50"
fi
say "Advanced CAD is running."
echo "Open this on any computer on your network:  http://$(hostname -I | awk '{print $1}'):$PORT"
echo "Backups are saved every night in $BACK"
