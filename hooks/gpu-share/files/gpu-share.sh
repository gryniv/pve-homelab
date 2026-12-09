#!/bin/bash
# Proxmox hookscript for the VMs that take the discrete GPU whole (GPU_VMS in hooks.env).
# While those VMs are off, the card stays on the nvidia driver and a container uses it (WhisperX).
#   pre-start : the container's WhisperX goes to the CPU (a running transcription is cut), wait until
#               nobody holds /dev/nvidia*, take the card off nvidia. Proxmox then binds it to vfio-pci.
#   post-stop : the card goes back to nvidia, the container's WhisperX back to the GPU.
# Log: journalctl -t gpu-share
vmid=$1 phase=$2
# shellcheck disable=SC1091
[ -r /etc/pve-homelab/hooks.env ] && . /etc/pve-homelab/hooks.env
GPU=${GPU_PCI:?GPU_PCI is not set in /etc/pve-homelab/hooks.env}
CT=${ASR_CT:-}
DIR=${ASR_DIR:-/opt/speakr}
log() { logger -t gpu-share "VM $vmid $phase: $*"; echo "gpu-share: $*"; }
drv() { basename "$(readlink -f "/sys/bus/pci/devices/$GPU/driver" 2>/dev/null)" 2>/dev/null; }
ct_running() { [ -n "$CT" ] && pct status "$CT" 2>/dev/null | grep -q running; }

case $phase in
pre-start)
  if ct_running; then
    timeout 120 pct exec "$CT" -- "$DIR/asr-mode" cpu >/dev/null 2>&1 \
      && log "CT $CT: WhisperX on the CPU" || log "CT $CT: asr-mode cpu failed"
  fi
  for i in $(seq 1 30); do
    pids=$(fuser /dev/nvidia* 2>/dev/null | xargs)
    [ -z "$pids" ] && break
    # shellcheck disable=SC2086
    [ "$i" = 20 ] && { log "killing what still holds the GPU: $pids"; kill -9 $pids 2>/dev/null; }
    sleep 1
  done
  if [ -n "$(fuser /dev/nvidia* 2>/dev/null | xargs)" ]; then
    log "the GPU is still busy: the VM does not start"; exit 1
  fi
  if [ "$(drv)" = nvidia ]; then
    echo "$GPU" > /sys/bus/pci/drivers/nvidia/unbind && log "card taken off nvidia"
  fi
  ;;
post-stop)
  # another VM with the same card still runs: leave it
  for other in ${GPU_VMS:-}; do
    [ "$other" = "$vmid" ] && continue
    qm status "$other" 2>/dev/null | grep -q running && { log "VM $other runs: the card stays"; exit 0; }
  done
  # NVIDIA's display modules on the host handle the monitor's hotplug when the card comes back, and
  # crashed the host doing it (a page fault in nv_audio_dynamic_power). nvidia-compute-only.conf
  # keeps them out; if they are loaded anyway, the card is not given back.
  if lsmod | grep -qE '^nvidia_(drm|modeset) '; then
    log "nvidia_drm/nvidia_modeset are loaded: the card is NOT given back (the host could crash); WhisperX stays on the CPU"
    exit 0
  fi
  cur=$(drv)
  if [ "$cur" != nvidia ]; then
    [ -n "$cur" ] && echo "$GPU" > "/sys/bus/pci/drivers/$cur/unbind"
    echo > "/sys/bus/pci/devices/$GPU/driver_override"
    modprobe nvidia; modprobe nvidia_uvm
    echo "$GPU" > /sys/bus/pci/drivers/nvidia/bind 2>/dev/null || echo "$GPU" > /sys/bus/pci/drivers_probe
  fi
  if nvidia-smi -L >/dev/null 2>&1; then
    chmod 0666 /dev/nvidia* 2>/dev/null
    log "card back on nvidia"
    if ct_running; then
      timeout 300 pct exec "$CT" -- "$DIR/asr-mode" gpu >/dev/null 2>&1 \
        && log "CT $CT: WhisperX on the GPU" || log "CT $CT: asr-mode gpu failed"
    fi
  else
    log "nvidia-smi does not see the card after the VM (a reset bug?): WhisperX stays on the CPU"
  fi
  ;;
esac
exit 0
