#!/bin/bash
# Hooks that reach outside the menu: into Proxmox's hookscripts, the kernel's modules, containers and
# guests. Each one is described in hooks/README.md; none is installed by install.sh.
#
#   hooks.sh list                  what there is, and whether it is installed on this host
#   hooks.sh install <hook>        put it in place (again: the same files are written over)
#   hooks.sh remove <hook>         take it out
#
# This host's values (VM ids, the GPU's address, containers...) come from /etc/pve-homelab/hooks.env;
# hooks.env.example says what each is. guest-sw-cursor runs inside a Linux guest, as its user.
set -euo pipefail
HERE=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
ENV=${PVEHOMELAB_HOOKS_ENV:-/etc/pve-homelab/hooks.env}
HOOKS=(gpu-share asr-idle ttm-pool hibernate-vms caddy-devices guest-sw-cursor)

say() { echo "==> $*"; }
die() { echo "hooks: $*" >&2; exit 1; }

load_env() {
  if [ ! -r "$ENV" ]; then
    mkdir -p "$(dirname "$ENV")"
    cp "$HERE/hooks.env.example" "$ENV"
    die "wrote $ENV from the example: set this host's values in it, then run again"
  fi
  # shellcheck disable=SC1090
  . "$ENV"
}

need_root() { [ "$(id -u)" = 0 ] || die "$1 runs as root on the Proxmox host"; }

# put file $1 (from the repo) at $2 with mode $3; says when it changed
place() {
  local src=$1 dst=$2 mode=${3:-0644}
  if [ -f "$dst" ] && cmp -s "$src" "$dst"; then return 0; fi
  [ -f "$dst" ] && cp -p "$dst" "$dst.bak-$(date +%Y%m%d%H%M)"
  install -D -m "$mode" "$src" "$dst"
  echo "    $dst"
}

state() {   # installed | differs | missing, for file $2 against repo file $1
  if [ ! -f "$2" ]; then echo missing; elif cmp -s "$1" "$2"; then echo installed; else echo differs; fi
}

# ---------------------------------------------------------------- gpu-share
GS=$HERE/gpu-share/files
gpu_share_install() {
  need_root gpu-share; load_env
  [ -n "${GPU_PCI:-}" ] || die "GPU_PCI is not set in $ENV"
  say "gpu-share: hookscript, NVIDIA modules for compute only, device nodes for containers"
  place "$GS/gpu-share.sh" /var/lib/vz/snippets/gpu-share.sh 0755
  place "$GS/nvidia-compute-only.conf" /etc/modprobe.d/nvidia-compute-only.conf
  place "$GS/blacklist-nouveau.conf" /etc/modprobe.d/blacklist-nouveau.conf
  place "$GS/70-nvidia.rules" /etc/udev/rules.d/70-nvidia.rules
  udevadm control --reload
  say "the module rules go into the initramfs too (nvidia_drm loaded from there would get past them)"
  update-initramfs -u -k all >/dev/null
  for vm in ${GPU_VMS:-}; do
    qm set "$vm" --hookscript local:snippets/gpu-share.sh >/dev/null && echo "    VM $vm: hookscript"
  done
  if [ -n "${ASR_CT:-}" ]; then
    pct push "$ASR_CT" "$GS/asr-mode" "${ASR_DIR:-/opt/speakr}/asr-mode" --perms 0755 \
      && echo "    CT $ASR_CT: ${ASR_DIR:-/opt/speakr}/asr-mode"
  fi
  echo "    the 'local' storage must allow snippets (Datacenter → Storage → local → Content)"
  echo "    reboot once if nvidia_drm / nvidia_modeset are loaded now: lsmod | grep nvidia_"
}
gpu_share_remove() {
  need_root gpu-share; load_env
  for vm in ${GPU_VMS:-}; do
    qm config "$vm" | grep -q '^hookscript: local:snippets/gpu-share.sh' && qm set "$vm" --delete hookscript >/dev/null \
      && echo "    VM $vm: hookscript taken off"
  done
  rm -f /var/lib/vz/snippets/gpu-share.sh /etc/modprobe.d/nvidia-compute-only.conf /etc/udev/rules.d/70-nvidia.rules
  update-initramfs -u -k all >/dev/null
  echo "    blacklist-nouveau.conf stays (nouveau is never wanted next to the nvidia driver)"
}
gpu_share_status() {
  state "$GS/gpu-share.sh" /var/lib/vz/snippets/gpu-share.sh
}

# ---------------------------------------------------------------- asr-idle
asr_idle_override() {
  cat <<EOF
# PVE Homelab hook asr-idle: the speech model loads with the first job and is unloaded after
# ${ASR_KEEP_ALIVE:-300} idle seconds, instead of sitting in RAM (or VRAM) all the time.
services:
  whisperx-cpu:
    environment:
      MODEL_KEEP_ALIVE_SECONDS: "${ASR_KEEP_ALIVE:-300}"
      MODEL_EVICTION_INTERVAL_SECONDS: "60"
      MALLOC_TRIM_THRESHOLD_: "131072"
      MALLOC_ARENA_MAX: "2"
      PRELOAD_MODEL: ""
      DEFAULT_MODEL: turbo
  whisperx-gpu:
    environment:
      MODEL_KEEP_ALIVE_SECONDS: "${ASR_KEEP_ALIVE:-300}"
      MODEL_EVICTION_INTERVAL_SECONDS: "60"
      PRELOAD_MODEL: ""
      DEFAULT_MODEL: large-v3
EOF
}
asr_idle_install() {
  need_root asr-idle; load_env
  [ -n "${ASR_CT:-}" ] || die "ASR_CT is not set in $ENV"
  local dir=${ASR_DIR:-/opt/speakr} tmp
  tmp=$(mktemp)
  asr_idle_override > "$tmp"
  if pct exec "$ASR_CT" -- test -f "$dir/docker-compose.override.yml" \
     && ! pct exec "$ASR_CT" -- grep -q "PVE Homelab hook asr-idle" "$dir/docker-compose.override.yml"; then
    rm -f "$tmp"; die "CT $ASR_CT has its own $dir/docker-compose.override.yml: put the lines of hooks/README.md there by hand"
  fi
  say "asr-idle: CT $ASR_CT $dir/docker-compose.override.yml"
  pct push "$ASR_CT" "$tmp" "$dir/docker-compose.override.yml" --perms 0644
  rm -f "$tmp"
  # the running variant is made again with the new settings (a running transcription is cut)
  pct exec "$ASR_CT" -- sh -c "cd '$dir' && for m in cpu gpu; do docker ps --format '{{.Names}}' | grep -qx whisperx-\$m && docker compose --profile \$m up -d whisperx-\$m; done; true"
}
asr_idle_remove() {
  need_root asr-idle; load_env
  local dir=${ASR_DIR:-/opt/speakr}
  pct exec "$ASR_CT" -- sh -c "grep -q 'PVE Homelab hook asr-idle' '$dir/docker-compose.override.yml' 2>/dev/null && rm -f '$dir/docker-compose.override.yml'; true"
  echo "    removed; the model is kept loaded again from the next start of whisperx"
}
asr_idle_status() {
  [ -n "${ASR_CT:-}" ] || { echo missing; return; }
  pct exec "$ASR_CT" -- grep -q "PVE Homelab hook asr-idle" "${ASR_DIR:-/opt/speakr}/docker-compose.override.yml" 2>/dev/null \
    && echo installed || echo missing
}

# ---------------------------------------------------------------- ttm-pool
ttm_conf() {
  printf '%s\n' "# PVE Homelab hook ttm-pool: at most this many 4 KiB pages of freed GPU memory are kept by the" \
    "# driver (the default, half the RAM, grew to 61 GB with VirGL and was shown as used)" \
    "options ttm page_pool_size=${TTM_POOL_PAGES:-524288}"
}
ttm_pool_install() {
  need_root ttm-pool; load_env
  local tmp; tmp=$(mktemp); ttm_conf > "$tmp"
  say "ttm-pool: $(( ${TTM_POOL_PAGES:-524288} * 4 / 1024 )) MiB"
  place "$tmp" /etc/modprobe.d/ttm.conf; rm -f "$tmp"
  echo "${TTM_POOL_PAGES:-524288}" > /sys/module/ttm/parameters/page_pool_size 2>/dev/null && echo "    in effect now"
  sync; echo 2 > /proc/sys/vm/drop_caches    # what the pool holds beyond the new limit goes at once
}
ttm_pool_remove() { need_root ttm-pool; rm -f /etc/modprobe.d/ttm.conf; echo "    the kernel's default comes back with the next boot"; }
ttm_pool_status() { [ -f /etc/modprobe.d/ttm.conf ] && echo installed || echo missing; }

# ---------------------------------------------------------------- hibernate-vms
HB=$HERE/hibernate-vms/files
hibernate_vms_install() {
  need_root hibernate-vms
  say "hibernate-vms: running VMs sleep to disk when the host shuts down"
  place "$HB/pve-hibernate-all.sh" /usr/local/bin/pve-hibernate-all.sh 0755
  place "$HB/pve-hibernate-vms.service" /etc/systemd/system/pve-hibernate-vms.service
  systemctl daemon-reload
  systemctl enable --now pve-hibernate-vms.service >/dev/null 2>&1 && echo "    enabled"
}
hibernate_vms_remove() {
  need_root hibernate-vms
  systemctl disable --now pve-hibernate-vms.service >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/pve-hibernate-vms.service /usr/local/bin/pve-hibernate-all.sh
  systemctl daemon-reload
}
hibernate_vms_status() { state "$HB/pve-hibernate-all.sh" /usr/local/bin/pve-hibernate-all.sh; }

# ---------------------------------------------------------------- caddy-devices
caddy_bin() {   # the binary Caddy's service runs (a build with DNS plugins may live in /usr/local/bin)
  pct exec "$CADDY_CT" -- sh -c "systemctl cat caddy 2>/dev/null | sed -n 's/^ExecStart=\([^ ]*\).*/\1/p' | tail -1"
}
caddy_devices_install() {
  need_root caddy-devices; load_env
  [ -n "${CADDY_CT:-}" ] && [ -n "${DEVICES_SITE:-}" ] && [ -n "${MENU_ADDR:-}" ] || die "set CADDY_CT, DEVICES_SITE and MENU_ADDR in $ENV"
  if pct exec "$CADDY_CT" -- grep -q "^$DEVICES_SITE {" /etc/caddy/Caddyfile; then
    echo "    $DEVICES_SITE is in the Caddyfile already"; return
  fi
  say "caddy-devices: $DEVICES_SITE -> $MENU_ADDR in CT $CADDY_CT"
  local bin; bin=$(caddy_bin); bin=${bin:-caddy}
  pct exec "$CADDY_CT" -- sh -c "cd /etc/caddy && cp -p Caddyfile Caddyfile.bak-devices-\$(date +%Y%m%d%H%M) && printf '\n# >>> pve-homelab devices\n%s {\n\tencode zstd gzip\n\treverse_proxy %s\n}\n# <<< pve-homelab devices\n' '$DEVICES_SITE' '$MENU_ADDR' >> Caddyfile"
  if pct exec "$CADDY_CT" -- sh -c "cd /etc/caddy && set -a && { [ -f caddy.env ] && . ./caddy.env; true; } && set +a && '$bin' validate --config Caddyfile --adapter caddyfile >/dev/null 2>&1"; then
    pct exec "$CADDY_CT" -- systemctl reload caddy && echo "    reloaded"
  else
    caddy_devices_remove; die "the Caddyfile did not validate with the site added: put back as it was"
  fi
  echo "    $DEVICES_SITE must resolve to Caddy's address (the router's DNS, or a wildcard record)"
}
caddy_devices_remove() {
  need_root caddy-devices; load_env
  pct exec "$CADDY_CT" -- sed -i '/^# >>> pve-homelab devices$/,/^# <<< pve-homelab devices$/d' /etc/caddy/Caddyfile
  pct exec "$CADDY_CT" -- systemctl reload caddy || true
}
caddy_devices_status() {
  [ -n "${CADDY_CT:-}" ] && [ -n "${DEVICES_SITE:-}" ] \
    && pct exec "$CADDY_CT" -- grep -q "^$DEVICES_SITE {" /etc/caddy/Caddyfile 2>/dev/null && echo installed || echo missing
}

# ---------------------------------------------------------------- guest-sw-cursor (inside a guest)
CURSOR=${XDG_CONFIG_HOME:-$HOME/.config}/environment.d/90-sw-cursor.conf
guest_sw_cursor_install() {
  [ "$(id -u)" != 0 ] || die "guest-sw-cursor runs inside the Linux guest, as the user who signs in there"
  say "guest-sw-cursor: GNOME draws its cursor into the picture ($CURSOR)"
  mkdir -p "$(dirname "$CURSOR")"
  printf '%s\n' "# PVE Homelab hook guest-sw-cursor: the cursor is drawn into the picture, so it is seen through the" \
    "# menu (noVNC) even while the host's mouse goes into this VM directly (evdev)" \
    "MUTTER_DEBUG_DISABLE_HW_CURSORS=1" > "$CURSOR"
  echo "    sign out and in again"
}
guest_sw_cursor_remove() { rm -f "$CURSOR"; echo "    sign out and in again"; }
guest_sw_cursor_status() { [ -f "$CURSOR" ] && echo installed || echo missing; }

# ---------------------------------------------------------------- the commands
fn() { echo "${1//-/_}"; }
known() { local h; for h in "${HOOKS[@]}"; do [ "$h" = "$1" ] && return 0; done; die "no hook '$1' (hooks.sh list)"; }

case ${1:-list} in
list|status)
  [ -r "$ENV" ] && { # shellcheck disable=SC1090
    . "$ENV"; }
  for h in "${HOOKS[@]}"; do
    s=$("$(fn "$h")_status" 2>/dev/null || echo "?")
    printf '%-16s %s\n' "$h" "$s"
  done ;;
install|remove)
  [ -n "${2:-}" ] || die "usage: hooks.sh $1 <hook>"
  known "$2"
  "$(fn "$2")_$1" ;;
*) die "usage: hooks.sh list | install <hook> | remove <hook>" ;;
esac
