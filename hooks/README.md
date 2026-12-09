# Hooks

What the homelab needs outside the menu itself: Proxmox hookscripts, kernel module options, files in
containers and in guests. None is installed with the menu. Each one is put in place, or taken out, with
one command on the Proxmox host (as root):

```bash
/opt/pve-homelab/hooks/hooks.sh list
/opt/pve-homelab/hooks/hooks.sh install gpu-share
/opt/pve-homelab/hooks/hooks.sh remove gpu-share
```

This host's values (VM ids, the GPU's PCI address, containers, a site name) live in
`/etc/pve-homelab/hooks.env`, never in the repository. The first run writes it from
[`hooks.env.example`](hooks.env.example) and stops, so you can fill it in. Installing again writes the
same files over; a file that was different is kept beside it as `*.bak-<date>`.

| Hook | What for | Where it writes |
|---|---|---|
| [gpu-share](#gpu-share) | one discrete GPU for Windows VMs and, while they are off, for a container | `/var/lib/vz/snippets`, `/etc/modprobe.d`, `/etc/udev/rules.d`, the VMs' `hookscript`, the container |
| [asr-idle](#asr-idle) | the speech model leaves RAM when nobody transcribes | the container's `docker-compose.override.yml` |
| [ttm-pool](#ttm-pool) | the GPU driver keeps at most 2 GiB of freed memory | `/etc/modprobe.d/ttm.conf` |
| [hibernate-vms](#hibernate-vms) | running VMs sleep to disk when the host shuts down | `/usr/local/bin`, a systemd unit |
| [caddy-devices](#caddy-devices) | the devices app on a site name of its own | the Caddy container's `Caddyfile` |
| [guest-sw-cursor](#guest-sw-cursor) | one moving cursor in a Linux VM shown inside the menu | the guest user's `~/.config/environment.d` |

## gpu-share

A discrete NVIDIA card goes whole to Windows VMs (`GPU_VMS`, passthrough), and while they are off a
container uses it (`ASR_CT`: WhisperX for Speakr). The VMs get the hookscript `gpu-share.sh`:

- **pre-start**: the container's WhisperX moves to the CPU (`asr-mode cpu`; a running transcription is
  cut), the hook waits up to 30 s for `/dev/nvidia*` to be free (killing what still holds it after
  20 s), then takes the card off the nvidia driver. Proxmox binds it to vfio-pci.
- **post-stop**: unless another of `GPU_VMS` runs, the card goes back to nvidia and WhisperX back to
  the GPU (`asr-mode gpu`).

Also installed:

- `nvidia-compute-only.conf`: NVIDIA's display modules (`nvidia_drm`, `nvidia_modeset`) never load
  on the host. Getting the card back from a VM, they handled the monitor's hotplug and crashed the host.
  The installer refreshes the initramfs, since modules loaded from there get past the rule; reboot once
  if `lsmod | grep nvidia_` shows them. While they are loaded the hook does not give the card back.
- `blacklist-nouveau.conf`, and `70-nvidia.rules`: device nodes for containers, open to them.
- `asr-mode gpu|cpu|auto` in the container, next to its `docker-compose.yml`: starts `whisperx-gpu` or
  `whisperx-cpu` (compose profiles `gpu` / `cpu`) and stops the other.

Log: `journalctl -t gpu-share`.

## asr-idle

WhisperX ([whisperx-asr-service](https://github.com/murtaza-nasir/whisperx-asr-service)) keeps its
model loaded for good by default: about 4 GB of RAM on the CPU. This hook writes a
`docker-compose.override.yml` beside the container's compose file: the model loads with the first job
and is unloaded after `ASR_KEEP_ALIVE` idle seconds (`MODEL_KEEP_ALIVE_SECONDS`), with nothing
preloaded at start. The running variant is made again with it (a running transcription is cut). Speakr
waits for the load on the next job: tens of seconds. A compose project that has an override of its own
is left alone; put these settings in it by hand:

```yaml
services:
  whisperx-cpu:
    environment: {MODEL_KEEP_ALIVE_SECONDS: "300", PRELOAD_MODEL: "", DEFAULT_MODEL: turbo}
  whisperx-gpu:
    environment: {MODEL_KEEP_ALIVE_SECONDS: "300", PRELOAD_MODEL: "", DEFAULT_MODEL: large-v3}
```

## ttm-pool

The kernel's GPU memory manager (TTM) keeps memory it freed in a pool, up to half the RAM by default.
A VM shown through VirGL on the integrated GPU filled it to 61 GB, which Proxmox counts as used.
`ttm.conf` caps it at `TTM_POOL_PAGES` (4 KiB pages; 524288 = 2 GiB), in effect at once and after
every boot.

## hibernate-vms

`pve-hibernate-vms.service` runs `pve-hibernate-all.sh` when the host shuts down: every running VM
sleeps to disk (`qm suspend --todisk`) and wakes as it was after the next start. Left running (and so
shut down): VMs with a passed-through device, VirGL ones (QEMU cannot save `virtio-gl`), and those
tagged `nohibernate`. A failed hibernation's `suspending` lock is taken off, so the VM still starts.

## caddy-devices

Appends a site for the devices app to Caddy's `Caddyfile` in container `CADDY_CT`, between
`# >>> pve-homelab devices` / `# <<<` lines:

```
devices.example.com {
	encode zstd gzip
	reverse_proxy 192.168.1.10:8900
}
```

It validates the file with the binary Caddy's service runs (and `caddy.env`, for DNS challenges) and
reloads Caddy; a file that does not validate is put back as it was. The name must resolve to Caddy, and
the menu must let Caddy in (`web.allow_from`, see the main README).

## guest-sw-cursor

Runs inside a Linux VM with GNOME, as the user who signs in there (copy `hooks.sh` into the guest, or
run it from a checkout of this repository). GNOME's hardware cursor is not part of the picture noVNC
shows: while the host's mouse goes into the VM directly (the devices app), the cursor seen in the menu
stays where it was. With `MUTTER_DEBUG_DISABLE_HW_CURSORS=1` GNOME draws it into the picture. Sign out
and in again.
