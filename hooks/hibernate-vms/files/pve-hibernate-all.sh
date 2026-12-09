#!/bin/bash
# Hibernates every running VM to disk before the host shuts down; leaves out VMs with a passed-through
# device, VirGL ones (QEMU cannot save virtio-gl) and those tagged "nohibernate". When a hibernation
# fails, the "suspending" lock Proxmox leaves behind is taken off, or the VM would not start again.
hibernate() {
  local vmid=$1
  qm suspend "$vmid" --todisk 1 && return 0
  if qm config "$vmid" | grep -q '^lock: suspending'; then
    echo "VM $vmid: hibernation failed, taking the lock off"
    qm unlock "$vmid"
  fi
}
for vmid in $(qm list | awk 'NR>1 && $3=="running" {print $1}'); do
  cfg=$(qm config "$vmid")
  if echo "$cfg" | grep -q '^hostpci'; then
    echo "VM $vmid: passthrough, left running"; continue
  fi
  if echo "$cfg" | grep -q '^vga:.*virtio-gl'; then
    echo "VM $vmid: VirGL (virtio-gl), left running"; continue
  fi
  if echo "$cfg" | grep -q '^tags:.*nohibernate'; then
    echo "VM $vmid: tagged nohibernate, left running"; continue
  fi
  echo "VM $vmid: hibernating"
  hibernate "$vmid" &
done
wait
