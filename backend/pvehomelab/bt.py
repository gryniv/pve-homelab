"""The host's Bluetooth from the devices page: the adapter, what is paired, finding and pairing.

Through bluetoothctl (BlueZ), one command at a time. Pairing uses the NoInputNoOutput agent, which
is what mice, keyboards that need no code, headphones and speakers expect; a device that asks for
a PIN is told so. A device paired here is the host's: a mouse or keyboard reaches systems through
the owners (evdev). For a system's own Bluetooth (headphones paired in Windows), its adapter goes
into that VM whole (usb.UsbOwners), and while it is there the host has none: state() says so.
"""

import re

from .util import run as _run

MAC = re.compile(r"^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$")
NAMELESS = re.compile(r"^$|^[0-9A-Fa-f]{2}(-[0-9A-Fa-f]{2}){5}$")
FAILED = re.compile(r"^(Failed .*|.*org\.bluez\.Error.*|No default controller available|Device .* not available)$", re.M)


class BtError(Exception):
    pass


def _flag(v):
    return v.strip().lower() == "yes"


def parse_info(text):
    """`bluetoothctl info` / `show` -> {key: value} of its "Key: value" lines (the first of each)."""
    out = {}
    for line in (text or "").splitlines():
        if line.startswith("\t") and ": " in line:
            k, _, v = line.strip().partition(": ")
            out.setdefault(k, v)
    return out


def parse_devices(text):
    """`bluetoothctl devices` -> [(mac, name)]."""
    out = []
    for line in (text or "").splitlines():
        m = re.match(r"^Device ([0-9A-F:]{17}) ?(.*)$", line.strip())
        if m:
            out.append((m.group(1), m.group(2)))
    return out


def check_mac(mac):
    if not isinstance(mac, str) or not MAC.match(mac):
        raise ValueError("not a Bluetooth address")
    return mac.upper()


class Bluetooth:
    def __init__(self, run=None):
        self.run = run or _run

    async def _ctl(self, *args, timeout=30):
        out = await self.run("bluetoothctl", *args, timeout=timeout + 5, check=False)
        bad = FAILED.search(out or "")
        if bad:
            raise BtError(bad.group(0).strip())
        return out or ""

    async def state(self):
        show = await self.run("bluetoothctl", "show", timeout=10, check=False)
        if not show or "Controller " not in show:
            return {"adapter": None, "devices": []}
        a = parse_info(show)
        mac = re.search(r"Controller ([0-9A-F:]{17})", show).group(1)
        adapter = {"mac": mac, "name": a.get("Alias") or a.get("Name", ""), "powered": _flag(a.get("Powered", "")),
                   "discovering": _flag(a.get("Discovering", ""))}
        devices = []
        for dmac, name in parse_devices(await self.run("bluetoothctl", "devices", timeout=10, check=False)):
            if NAMELESS.match(name or ""):
                continue        # a neighbour's device that says no name: nothing anyone would pair from here
            i = parse_info(await self.run("bluetoothctl", "info", dmac, timeout=10, check=False))
            battery = re.search(r"\((\d+)\)", i.get("Battery Percentage", ""))
            devices.append({"mac": dmac, "name": i.get("Alias") or i.get("Name") or name, "icon": i.get("Icon", ""),
                            "paired": _flag(i.get("Paired", "")), "trusted": _flag(i.get("Trusted", "")),
                            "connected": _flag(i.get("Connected", "")),
                            "battery": int(battery.group(1)) if battery else None})
        devices.sort(key=lambda d: (not d["paired"], not d["connected"], d["name"].lower()))
        return {"adapter": adapter, "devices": devices}

    async def scan(self, seconds=8):
        """Look for devices nearby for a few seconds; returns the state with what was found."""
        seconds = max(2, min(int(seconds), 30))
        await self._ctl("--timeout", str(seconds), "scan", "on", timeout=seconds)
        return await self.state()

    async def pair(self, mac):
        mac = check_mac(mac)
        # a keyboard asks for a secure pairing itself: an adapter that is not pairable turns it down
        await self._ctl("pairable", "on")
        await self._ctl("--agent", "NoInputNoOutput", "--timeout", "40", "pair", mac, timeout=40)
        await self._ctl("trust", mac)
        await self.connect(mac)

    async def connect(self, mac):
        await self._ctl("--timeout", "20", "connect", check_mac(mac), timeout=20)

    async def disconnect(self, mac):
        await self._ctl("disconnect", check_mac(mac))

    async def remove(self, mac):
        await self._ctl("remove", check_mac(mac))

    async def power(self, on):
        await self._ctl("power", "on" if on else "off")
