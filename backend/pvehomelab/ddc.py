"""Monitors over DDC/CI: the input (VCP 0x60), standby (0xD6) and the brightness (0x10)."""

import asyncio
import os
import re
import time

from .i18n import _
from .util import log, run


PCI = re.compile(r"[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-9a-f]")


def bus_gpu(bus, root="/sys/bus/i2c/devices"):
    """PCI address of the GPU an I2C bus belongs to ("0000:79:00.0"), or None."""
    found = PCI.findall(os.path.realpath(os.path.join(root, f"i2c-{bus}")))
    return found[-1] if found else None


class DDC:
    def __init__(self, monitors, stay=()):
        self.monitors = monitors
        # GPUs that never leave the host (the menu's seats): their cable to a monitor is the one
        # to talk over. A GPU given to a VM takes its DDC bus with it, so a bus found on it while
        # it was free stops answering once a system sits on it.
        self.stay = set(stay)
        self._bus = {}
        self._bright = {}     # mon_id -> {"value", "max", "at"}: last read or set
        self._want = {}       # mon_id -> the brightness still to send
        self._sending = {}    # mon_id -> the task sending it

    async def bus(self, mon_id):
        mon = self.monitors[mon_id]
        if str(mon.get("ddc_bus", "auto")) != "auto":
            return int(mon["ddc_bus"])
        if mon_id not in self._bus:
            out = await run("ddcutil", "detect", "--brief", timeout=40)
            buses = [int(b) for b in re.findall(r"I2C bus:\s*/dev/i2c-(\d+)", out)]
            if not buses:
                raise RuntimeError(_("ddc_no_monitor"))
            # the host's own GPU first: its bus is there whichever input the monitor shows
            buses.sort(key=lambda b: bus_gpu(b) not in self.stay)
            self._bus[mon_id] = buses[0]
        return self._bus[mon_id]

    async def ddcutil(self, mon_id, *args, timeout=15):
        """ddcutil on the monitor's bus. If it fails on a bus found by itself, the bus is found
        again and the command tried once more (a GPU went to a VM, the cables were moved)."""
        bus = await self.bus(mon_id)
        try:
            return await run("ddcutil", "-b", str(bus), *args, timeout=timeout)
        except RuntimeError:
            if self._bus.pop(mon_id, None) is None:
                raise
            log.info("DDC: bus %s of monitor %s stopped answering, looking again", bus, mon_id)
            return await run("ddcutil", "-b", str(await self.bus(mon_id)), *args, timeout=timeout)

    async def current_input(self, mon_id):
        out = await self.ddcutil(mon_id, "getvcp", "60", "--brief")
        m = re.search(r"x([0-9a-fA-F]+)\s*$", out.strip())
        return int(m.group(1), 16) if m else None

    async def switch_to_gpu(self, mon_id, pci):
        code = self.monitors[mon_id]["inputs"].get(pci)
        if code is None:
            return False
        log.info("DDC: monitor %s -> input 0x%02x (%s)", mon_id, code, pci)
        await self.ddcutil(mon_id, "setvcp", "60", f"0x{code:02x}")
        return True

    async def power(self, mon_id, on):
        """VCP D6: 1 is on, 4 is standby (the monitor wakes on its own when the input signal says so
        on some models; the menu turns it on again when someone touches a key)."""
        log.info("DDC: monitor %s power %s", mon_id, "on" if on else "standby")
        await self.ddcutil(mon_id, "setvcp", "d6", "0x01" if on else "0x04")
        return True

    def monitor_for_gpu(self, pci):
        for mid, mon in self.monitors.items():
            if pci in mon["inputs"]:
                return mid
        return None

    # ---------------- brightness (VCP 0x10) ----------------
    BRIGHT_FRESH = 5      # s a read brightness is trusted (the monitor's own buttons change it too)

    def default_monitor(self):
        return next(iter(self.monitors), None)

    async def _getvcp(self, mon_id, code):
        """(current, max) of a continuous VCP feature, from `getvcp --brief`: "VCP 10 C 80 100"."""
        out = await self.ddcutil(mon_id, "getvcp", code, "--brief")
        m = re.search(r"VCP\s+\w+\s+C\s+(\d+)\s+(\d+)", out)
        if not m:
            raise RuntimeError(f"DDC: no value for VCP {code}: {out.strip()}")
        return int(m.group(1)), int(m.group(2))

    async def _setvcp(self, mon_id, code, value):
        await self.ddcutil(mon_id, "setvcp", code, str(value))

    async def brightness(self, mon_id):
        """{"value", "max"} of the monitor's brightness: what is still being sent, else a recent
        read, else a fresh one."""
        b = self._bright.get(mon_id)
        if b and (mon_id in self._want or mon_id in self._sending or time.monotonic() - b["at"] < self.BRIGHT_FRESH):
            return {"value": b["value"], "max": b["max"]}
        value, top = await self._getvcp(mon_id, "10")
        self._bright[mon_id] = {"value": value, "max": top or 100, "at": time.monotonic()}
        return {"value": value, "max": top or 100}

    async def set_brightness(self, mon_id, value):
        """Ask for a brightness (0..max). A slider being dragged asks many times a second; the
        monitor is sent the latest value once the one before is done, never a queue of them."""
        if mon_id not in self.monitors:
            raise KeyError(mon_id)
        top = (self._bright.get(mon_id) or {}).get("max") or (await self.brightness(mon_id))["max"]
        value = max(0, min(int(value), top))
        self._bright[mon_id] = {"value": value, "max": top, "at": time.monotonic()}
        self._want[mon_id] = value
        if mon_id not in self._sending:
            self._sending[mon_id] = asyncio.ensure_future(self._send(mon_id))
        return {"value": value, "max": top}

    async def _send(self, mon_id):
        try:
            while mon_id in self._want:
                value = self._want.pop(mon_id)
                try:
                    await self._setvcp(mon_id, "10", value)
                    log.info("DDC: monitor %s brightness %s", mon_id, value)
                except Exception as e:   # noqa: BLE001  (the next read shows what the monitor has)
                    log.warning("DDC: monitor %s brightness %s: %s", mon_id, value, e)
                    self._bright.pop(mon_id, None)
        finally:
            self._sending.pop(mon_id, None)

    async def settled(self, mon_id):
        """Wait until the brightness asked for has been sent (tests, shutdown)."""
        while mon_id in self._sending:
            await asyncio.shield(self._sending[mon_id])
