"""Every USB device of the host, and the ones that go into a VM whole.

The list comes from sysfs (/sys/bus/usb/devices): each device with its maker, name, speed, the hub
it hangs off and what its interfaces are (audio, Bluetooth, input...). Names missing from the device
come from usb.ids, as lsusb has them.

A device goes into a running VM whole as QEMU's usb-host on its bus and port (device_add), and comes
out with device_del: nothing is written into the VM's config, and it is gone when the VM stops. The
guest gets the real device with its own driver: a Bluetooth adapter is the guest's Bluetooth, and
what it pairs is paired there. Who should have a device follows the same rules as keyboards and mice
(owners.wanted): by hand while that VM runs, by default (usb.owners, by vendor:product[:serial]) while
the default VM runs, or the host. Hubs never go, and what a VM has in its config (usbN) is its own.
"""

import asyncio
import hashlib
import os
import re

from . import inputs
from .owners import Refused, wanted
from .util import log

SYSFS = "/sys/bus/usb/devices"
USB_IDS = ("/usr/share/hwdata/usb.ids", "/usr/share/misc/usb.ids", "/usr/share/usb.ids")
ATTRS = ("idVendor", "idProduct", "manufacturer", "product", "serial", "speed", "bDeviceClass", "busnum",
         "bInterfaceClass")
# what a device is, by its interfaces' classes (the first that matches wins)
KINDS = (("e0", "bluetooth"), ("01", "audio"), ("0e", "video"), ("08", "storage"), ("06", "image"),
         ("07", "printer"), ("02", "network"), ("03", "hid"))
OURS = re.compile(r"ID: (phlusb\w+)")


# ---------------------------------------------------------------- what is plugged in

def read_sysfs(root=SYSFS):
    """{name: {attr: value, "driver": name}} for every device and interface under `root`."""
    out = {}
    try:
        names = os.listdir(root)
    except OSError:
        return out
    for name in names:
        d, attrs = os.path.join(root, name), {}
        for a in ATTRS:
            try:
                with open(os.path.join(d, a), encoding="utf-8", errors="replace") as f:
                    attrs[a] = f.read().strip()
            except OSError:
                pass
        if os.path.islink(os.path.join(d, "driver")):
            attrs["driver"] = os.path.basename(os.path.realpath(os.path.join(d, "driver")))
        out[name] = attrs
    return out


def parse_tsv(text):
    """The same from "name<TAB>attr<TAB>value" lines (a capture of a host, for tests and tools)."""
    out = {}
    for line in (text or "").splitlines():
        parts = line.split("\t", 2)
        if len(parts) == 3:
            out.setdefault(parts[0], {})[parts[1]] = parts[2]
    return out


def parse_ids(text):
    """usb.ids -> {"vvvv": vendor, "vvvv:pppp": product}; the class lists at its end are left out."""
    out, vendor = {}, None
    for line in (text or "").splitlines():
        if not line or line.startswith("#"):
            continue
        if re.match(r"^[0-9a-f]{4}  ", line):
            vendor = line[:4]
            out[vendor] = line[6:].strip()
        elif vendor and re.match(r"^\t[0-9a-f]{4}  ", line):
            out[f"{vendor}:{line[1:5]}"] = line[7:].strip()
        elif not line.startswith("\t"):
            vendor = None                       # "C 00  ...": device classes, not vendors
    return out


_ids = None


def usb_ids():
    global _ids
    if _ids is None:
        _ids = {}
        for p in USB_IDS:
            try:
                with open(p, encoding="utf-8", errors="replace") as f:
                    _ids = parse_ids(f.read())
                break
            except OSError:
                continue
    return _ids


def devices(attrs, ids=None):
    """The devices (not root hubs, not interfaces), each with what it is and where it hangs."""
    ids = ids or {}
    out = []
    for name, a in sorted(attrs.items()):
        if ":" in name or name.startswith("usb") or "idVendor" not in a:
            continue
        bus, _, port = name.partition("-")
        itfs = [v for k, v in sorted(attrs.items()) if k.startswith(name + ":")]
        classes = [i.get("bInterfaceClass", "") for i in itfs]
        drivers = sorted({i["driver"] for i in itfs if i.get("driver")})
        hub = a.get("bDeviceClass") == "09"
        kind = "hub" if hub else next((k for c, k in KINDS if c in classes), "other")
        vid, pid = a["idVendor"].lower(), a.get("idProduct", "").lower()
        serial = a.get("serial", "")
        out.append({
            "id": name, "bus": int(a.get("busnum") or bus), "port": port,
            "parent": name.rsplit(".", 1)[0] if "." in port else None,
            # what a default is kept under: the serial too, when it is a plain word (two alike dongles)
            "vid": vid, "pid": pid, "key": f"{vid}:{pid}" + (f":{serial}" if re.fullmatch(r"[\w.-]{1,60}", serial) else ""),
            "name": a.get("product") or ids.get(f"{vid}:{pid}") or ids.get(vid) or f"{vid}:{pid}",
            "maker": a.get("manufacturer") or ids.get(vid) or "",
            "serial": serial, "speed": int(a["speed"]) if a.get("speed", "").isdigit() else None,
            "hub": hub, "kind": kind, "drivers": drivers,
        })
    return out


def host_devices():
    return devices(read_sysfs(), usb_ids())


def vm_owned(node):
    """{vmid: {"ids": {vendor:product}, "ports": {bus-port}}}: what each VM's config passes through."""
    maps = inputs.parse_usb_mappings(inputs._read(inputs.USB_CFG))
    out = {}
    for vmid, text in inputs.vm_configs().items():
        ids, ports = inputs.vm_usb(text, node, maps)
        if ids or ports:
            out[vmid] = {"ids": ids, "ports": ports}
    return out


def owned_by(dev, owned):
    for vmid, o in owned.items():
        if f"{dev['vid']}:{dev['pid']}" in o["ids"] or dev["id"] in o["ports"]:
            return vmid
    return None


def device_id(dev_id):
    return f"phlusb{hashlib.sha1(dev_id.encode()).hexdigest()[:8]}"


# ---------------------------------------------------------------- whole devices into VMs

class UsbOwners:
    def __init__(self, app):
        self.app = app
        self.lock = asyncio.Lock()
        self.reset()

    def reset(self):
        self.state = {}      # id -> {dev, connected, owner, why, in_vm, given: vmid|None}
        self.manual = {}     # id -> "host" | vmid
        self.running = None

    def defaults(self):
        out = {}
        for key, row in ((self.app["cfg"].get("usb") or {}).get("owners") or {}).items():
            try:
                out[key] = int(row["vm"])
            except (KeyError, TypeError, ValueError):
                continue
        return out

    def _default_of(self, dev, defaults):
        return defaults.get(dev["key"], defaults.get(f"{dev['vid']}:{dev['pid']}"))

    def row(self, dev_id):
        st = self.state[dev_id]
        d = st["dev"]
        return {**{k: d[k] for k in ("id", "bus", "port", "parent", "vid", "pid", "key", "name", "maker", "speed",
                                     "hub", "kind", "drivers")},
                "connected": st["connected"], "owner": st["owner"], "why": st["why"], "in_vm": st["in_vm"],
                "default": self._default_of(d, self.defaults())}

    def rows(self):
        return [self.row(i) for i in sorted(self.state, key=lambda i: (self.state[i]["dev"]["bus"], i))]

    async def scan(self):
        loop = asyncio.get_running_loop()
        node = self.app["cfg"]["node"]
        return await loop.run_in_executor(None, lambda: (host_devices(), vm_owned(node)))

    async def reconcile(self, devs=None, running=None, owned=None):
        if devs is None or owned is None:
            got, own = await self.scan()
            devs = got if devs is None else devs
            owned = own if owned is None else owned
        if running is None:
            running = await self.app["running"]()
        running = set(running)
        async with self.lock:
            if self.running is None:
                await self._clear_leftovers(running)
            else:
                for vmid in self.running - running:
                    self._drop_vm(vmid)
                started = running - self.running
                defaults = self.defaults()
                for i, st in self.state.items():
                    if self._default_of(st["dev"], defaults) in started and self.manual.get(i) == "host":
                        del self.manual[i]
            self.running = running
            before = self.rows()
            await self._apply(devs, running, owned)
            return before != self.rows()

    async def set_owner(self, dev_id, owner, devs=None, owned=None):
        await self.reconcile(devs, owned=owned)
        st = self.state.get(dev_id)
        if not st:
            raise Refused(404, "unknown device")
        if st["dev"]["hub"]:
            raise Refused(409, "hub")
        if st["in_vm"]:
            raise Refused(409, "own")
        if owner != "host" and owner not in self.running:
            raise Refused(409, "not running")
        self.manual[dev_id] = owner
        await self.reconcile(devs, owned=owned)

    def vm_stopped(self, vmid):
        self._drop_vm(vmid)

    def _drop_vm(self, vmid):
        for st in self.state.values():
            if st["given"] == vmid:
                st["given"] = None
        for i in [i for i, v in self.manual.items() if v == vmid]:
            del self.manual[i]

    async def _clear_leftovers(self, running):
        for vmid in running:
            try:
                out = await inputs.monitor(self.app["cfg"]["node"], vmid, "info usb")
            except Exception as e:
                log.debug("info usb on %s: %s", vmid, e)
                continue
            for did in OURS.findall(out or ""):
                await self._monitor(vmid, f"device_del {did}")

    async def _apply(self, devs, running, owned):
        defaults = {}
        for d in devs:
            key = self._default_of(d, self.defaults())
            if key is not None:
                defaults[d["id"]] = key
        seen = set()
        for d in devs:
            seen.add(d["id"])
            st = self.state.setdefault(d["id"], {"given": None})
            in_vm = owned_by(d, owned)
            st.update(dev=d, connected=True, in_vm=in_vm)
            if d["hub"]:
                owner, why = "host", "host"
            else:
                owner, why = wanted(d["id"], manual=self.manual, seat={}, defaults=defaults, running=running, in_vm=in_vm)
            if st["given"] != (owner if owner != "host" else None):
                if st["given"] is not None:
                    await self._monitor(st["given"], f"device_del {device_id(d['id'])}")
                    st["given"] = None
                if owner != "host":
                    cmd = f"device_add usb-host,hostbus={d['bus']},hostport={inputs.hmp(d['port'])},id={device_id(d['id'])}"
                    if await self._monitor(owner, cmd):
                        st["given"] = owner
                        log.info("USB %s (%s) to VM %s", d["id"], d["name"], owner)
                    else:
                        owner, why = "host", "host"
            st["owner"], st["why"] = owner, why
        for i, st in self.state.items():
            if i not in seen:
                st["connected"] = False      # QEMU's usb-host waits on its port: plugged back, it is there again

    async def _monitor(self, vmid, command):
        try:
            out = await inputs.monitor(self.app["cfg"]["node"], vmid, command)
        except Exception as e:
            log.warning("VM %s: %s: %s", vmid, command.split(",")[0], e)
            return False
        if out and re.search(r"error|failed|could not|duplicate", out, re.I):
            log.warning("VM %s: %s: %s", vmid, command.split(",")[0], out.strip())
            return False
        return True
