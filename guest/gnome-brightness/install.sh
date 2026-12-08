#!/bin/sh
# The monitor's brightness in GNOME's own slider and keys, inside a VM on a PVE Homelab host.
#
#   ./install.sh http://<host>:8900 <key>
#
# The key is the one under brightness_keys in the host's /etc/pve-homelab/config.yaml, and the
# host's backend must listen beyond loopback (listen: 0.0.0.0:8900). GNOME Shell 50.
# On Wayland, sign out and in again once for GNOME to load a new extension.
set -eu

UUID=pvehomelab-brightness@gryniv.github.io
HERE=$(cd "$(dirname "$0")" && pwd)

if [ $# -ne 2 ]; then
  echo "usage: $0 http://<host>:8900 <key>" >&2
  exit 2
fi
URL=$1 KEY=$2

code=$(curl -s -m 10 -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $KEY" "$URL/api/guest/brightness" || true)
case $code in
  200) echo "==> the host answers, the key is right" ;;
  401) echo "the host refused the key (is it under brightness_keys, and was the menu restarted?)" >&2; exit 1 ;;
  403) echo "the host refused: update PVE Homelab there (it has no /api/guest/ yet)" >&2; exit 1 ;;
  *)   echo "no answer from $URL (HTTP $code): is listen 0.0.0.0:8900 on the host?" >&2; exit 1 ;;
esac

CONF="${XDG_CONFIG_HOME:-$HOME/.config}/pve-homelab"
mkdir -p "$CONF"
umask 077
python3 -c 'import json, sys; json.dump({"url": sys.argv[1], "key": sys.argv[2]}, open(sys.argv[3], "w"))' \
  "$URL" "$KEY" "$CONF/brightness.json"
echo "==> settings in $CONF/brightness.json"

DEST="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID"
rm -rf "$DEST"
mkdir -p "$DEST"
cp "$HERE/$UUID/"* "$DEST/"
echo "==> extension in $DEST"

gnome-extensions enable "$UUID" 2>/dev/null \
  || gsettings set org.gnome.shell enabled-extensions "$(python3 -c "
import ast, sys; l = ast.literal_eval(sys.argv[1].replace('@as ', '')); u = sys.argv[2]
print(l if u in l else l + [u])" "$(gsettings get org.gnome.shell enabled-extensions)" "$UUID")"
if gnome-extensions info "$UUID" >/dev/null 2>&1; then
  echo "==> enabled: the Brightness slider is in Quick Settings"
else
  echo "==> enabled for the next session: sign out and in again (Wayland loads new extensions then)"
fi
