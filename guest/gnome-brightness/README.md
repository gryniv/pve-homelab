# Brightness in a VM, as on a laptop

GNOME shows no brightness slider in a virtual machine: there is no backlight. This GNOME Shell
extension gives GNOME's own brightness a scale that sets the real monitor through the PVE Homelab
host (DDC/CI, VCP 0x10). You get the usual **Brightness** slider in Quick Settings, the brightness
keys (`XF86MonBrightnessUp/Down`) and the on-screen level. If a real backlight shows up (a laptop
panel passed through), GNOME's own takes over.

It works whichever input the monitor shows: on the menu (VirGL), or while a system sits on the
discrete GPU. The host talks to the monitor over the cable of its own GPU, which never leaves it.

## Set up

1. On the host, in `/etc/pve-homelab/config.yaml`:
   ```yaml
   listen: 0.0.0.0:8900
   brightness_keys:
     - {name: doc-pc, key: "<openssl rand -hex 24>"}
   ```
   and `systemctl restart pve-homelab`.
2. In the VM (GNOME Shell 50):
   ```sh
   ./install.sh http://192.168.8.146:8900 <the key>
   ```
   then sign out and in again (Wayland loads a new extension at sign-in).

Settings live in `~/.config/pve-homelab/brightness.json` (`url`, `key`; mode 600). Changes made
elsewhere (the menu's Brightness widget, the monitor's buttons) appear within 30 seconds, and at
once when Quick Settings opens.

The key travels in plain HTTP on your LAN and opens nothing but `/api/guest/brightness`.
To remove: `gnome-extensions uninstall pvehomelab-brightness@gryniv.github.io`.
