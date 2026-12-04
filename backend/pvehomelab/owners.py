"""Who has each keyboard and mouse of the host: the host (the menu) or one running VM.

A device goes into a VM as QEMU input-linux objects (its evdev nodes), the way the seat lends a
screen's keyboard: nothing is written into the VM's config, and it is all gone when the VM stops.
This is the only place that adds or takes out those objects. Who should have a device:

1. whoever it was given to by hand (from the phone page or the menu), while that VM runs;
   "back to the host" by hand lasts until the device's default VM starts again;
2. the VM a monitor was given to with this screen's keyboard (the seat), while it runs;
3. its default VM (input.owners), while it runs;
4. the host.

A Bluetooth device that falls asleep is taken out of QEMU (it would hold a dead node) and goes back
to the same owner when it wakes, under its new eventN. What a VM has in its own config is not ours.
Gamepads are not here: the seat plugs them in as USB devices.
"""

import asyncio
import hashlib
import re
import time

from . import inputs
from .util import log

GRACE = 1.5            # seconds QEMU may take to grab a keyboard just added
QOM_OURS = re.compile(r"^(phl\w*) \(child<input-linux>\)", re.M)


class Refused(Exception):
    def __init__(self, status, reason):
        super().__init__(reason)
        self.status = status


def wanted(dev_id, *, manual, seat, defaults, running, in_vm):
    """(owner, why): owner is "host" or a vmid; why is manual, seat, default, host or own (a VM's
    config has it, so it is not ours to move)."""
    if in_vm:
        return "host", "own"
    m = manual.get(dev_id)
    if m == "host":
        return "host", "manual"
    if m is not None and m in running:
        return m, "manual"
    s = seat.get(dev_id)
    if s is not None and s in running:
        return s, "seat"
    d = defaults.get(dev_id)
    if d is not None and d in running:
        return d, "default"
    return "host", "host"


def object_id(dev_id, n):
    """A QEMU object id for evdev node n of a device: the same every time (a letter first, no colons)."""
    return f"phl{hashlib.sha1(dev_id.encode()).hexdigest()[:8]}{n}"


class Owners:
    def __init__(self, app):
        self.app = app
        self.reset()
        self.lock = asyncio.Lock()
        self.listeners = set()

    def reset(self):
        self.state = {}      # id -> {unit, connected, owner, why, objects: [(vmid, oid, path, kind)], grouped, at}
        self.manual = {}     # id -> "host" | vmid
        self.seat = {}       # id -> vmid
        self.groups = {}     # seat id -> (vmid, [ids])
        self.running = None  # the VMs running at the last look (None: not looked yet)

    # ---------- settings ----------
    def settings(self):
        return self.app["cfg"].get("input") or {}

    def on(self):
        return self.settings().get("mode", "evdev") != "off"

    def defaults(self):
        out = {}
        for dev_id, row in (self.settings().get("owners") or {}).items():
            try:
                out[dev_id] = int(row["vm"])
            except (KeyError, TypeError, ValueError):
                continue
        return out

    # ---------- what there is ----------
    async def scan(self):
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(None, inputs.host_units, self.app["cfg"]["node"])

    def row(self, dev_id):
        st = self.state[dev_id]
        u = st["unit"]
        return {"id": dev_id, "name": u["name"], "kinds": [k for k in u["kinds"] if k != "pad"], "bus": u.get("bus", "other"),
                "connected": st["connected"], "owner": st["owner"], "why": st["why"],
                "default": self.defaults().get(dev_id), "in_vm": u.get("in_vm")}

    def rows(self):
        return sorted((self.row(i) for i in self.state), key=lambda r: (r["why"] == "own", not r["connected"], r["name"].lower(), r["id"]))

    # ---------- changes ----------
    async def reconcile(self, units=None, running=None):
        """Put every device where it should be now. Returns True when anything moved."""
        if units is None:
            units = await self.scan()
        if running is None:
            running = await self.app["running"]()
        running = set(running)
        async with self.lock:
            before = self.rows() if self.state else None
            first = self.running is None
            if first:
                await self._clear_leftovers(running)
            else:
                for vmid in self.running - running:
                    self._drop_vm(vmid)
                started = running - self.running
                for dev_id, vmid in self.defaults().items():
                    if vmid in started and self.manual.get(dev_id) == "host":
                        del self.manual[dev_id]
            self.running = running
            await self._apply(units, running)
            changed = before != self.rows()
        if changed:
            self._notify()
        return changed

    async def set_owner(self, dev_id, owner, units=None):
        """By hand: owner is "host" or a running vmid."""
        if not self.on():
            raise Refused(409, "off")
        await self.reconcile(units)
        st = self.state.get(dev_id)
        if not st:
            raise Refused(404, "unknown device")
        if st["unit"].get("in_vm"):
            raise Refused(409, "own")
        if owner != "host" and owner not in self.running:
            raise Refused(409, "not running")
        self.manual[dev_id] = owner
        self.seat.pop(dev_id, None)
        await self.reconcile(units)

    def let_go(self, dev_id):
        """QEMU let a keyboard given alone go (its hotkey): it is the host's again, as if by hand."""
        self.manual[dev_id] = "host"
        self.seat.pop(dev_id, None)

    def vm_stopped(self, vmid):
        """What was in the VM went with QEMU."""
        if self._drop_vm(vmid):
            self._notify()

    # ---------- the seat ----------
    async def give_group(self, sid, vmid, ids, units=None):
        """The seat lends what of `ids` is on the host now to `vmid`, as one group: Both Ctrl on one of
        its keyboards lets the whole group go. Returns the names of what went in."""
        running = await self.app["running"](fresh=True)
        if units is None:
            units = await self.scan()
        await self.reconcile(units, running)
        take = [i for i in ids if i in self.state and self.state[i]["owner"] == "host" and self.state[i]["why"] != "own"]
        for i in take:
            self.seat[i] = vmid
        self.groups[sid] = (vmid, take)
        await self.reconcile(units, running)
        return [self.state[i]["unit"]["name"] for i in take if self.state[i]["owner"] == vmid]

    async def take_group(self, sid, units=None):
        vmid, ids = self.groups.pop(sid, (None, []))
        for i in ids:
            if self.seat.get(i) == vmid:
                del self.seat[i]
        await self.reconcile(units)
        return vmid

    def group_keyboards(self, sid):
        vmid, ids = self.groups.get(sid, (None, []))
        return [path for i in ids if i in self.state
                for v, _, path, kind in self.state[i]["objects"] if v == vmid and kind == "keyboard"]

    # ---------- watching ----------
    async def check_grabs(self):
        """A keyboard given alone that QEMU no longer holds was let go with its hotkey."""
        loop = asyncio.get_running_loop()
        now = time.monotonic()
        lone = {i: [p for _, _, p, k in st["objects"] if k == "keyboard"] for i, st in self.state.items()
                if st["objects"] and not st["grouped"] and now - st["at"] > GRACE}
        lone = {i: ps for i, ps in lone.items() if ps}
        if not lone:
            return
        free = await loop.run_in_executor(
            None, lambda: [i for i, ps in lone.items() if not any(inputs.Passer.grabbed(p) for p in ps)])
        for i in free:
            log.info("device %s let go in VM %s", i, self.state[i]["owner"])
            self.let_go(i)
        if free:
            await self.reconcile()

    async def loop(self, scan_every=2.0, grab_every=0.5):
        turn = 0
        while True:
            try:
                if turn % max(1, int(scan_every / grab_every)) == 0:
                    await self.reconcile()
                else:
                    await self.check_grabs()
            except Exception as e:
                log.debug("owners: %s", e)
            turn += 1
            await asyncio.sleep(grab_every)

    def subscribe(self):
        q = asyncio.Queue()
        self.listeners.add(q)
        return q

    def unsubscribe(self, q):
        self.listeners.discard(q)

    # ---------- inside ----------
    def _notify(self):
        for q in self.listeners:
            q.put_nowait({"type": "devices"})

    def _drop_vm(self, vmid):
        changed = False
        for st in self.state.values():
            if st["objects"] and st["objects"][0][0] == vmid:
                st["objects"], st["grouped"] = [], False
                changed = True
        for d in (self.manual, self.seat):
            for i in [i for i, v in d.items() if v == vmid]:
                del d[i]
        for sid in [s for s, (v, _) in self.groups.items() if v == vmid]:
            del self.groups[sid]
        return changed

    async def _clear_leftovers(self, running):
        """A menu that restarted does not know what it put into QEMU before: take it out."""
        node = self.app["cfg"]["node"]
        for vmid in running:
            try:
                out = await inputs.monitor(node, vmid, "qom-list /objects")
            except Exception as e:
                log.debug("qom-list on %s: %s", vmid, e)
                continue
            for oid in QOM_OURS.findall(out or ""):
                await self._monitor(vmid, f"object_del {oid}")

    async def _apply(self, units, running):
        on, defaults = self.on(), self.defaults()
        seen = set()
        for u in units:
            evs = [e for e in u["evdev"] if e["kind"] in ("keyboard", "mouse")]
            if not evs:
                continue
            seen.add(u["id"])
            st = self.state.setdefault(u["id"], {"objects": [], "grouped": False, "at": 0})
            st.update(unit=u, connected=True)
            owner, why = wanted(u["id"], manual=self.manual, seat=self.seat, defaults=defaults,
                                running=running, in_vm=u.get("in_vm"))
            if not on and why != "own":
                owner, why = "host", "host"
            grouped = why == "seat"
            have = (st["objects"][0][0] if st["objects"] else "host", [o[2] for o in st["objects"]], st["grouped"])
            want = (owner, [e["path"] for e in evs] if owner != "host" else [], grouped if owner != "host" else False)
            if have != want:
                await self._take_out(st)
                if owner != "host":
                    await self._put_in(u["id"], st, owner, evs, grouped)
            st["owner"], st["why"] = owner, why
        for dev_id, st in self.state.items():
            if dev_id in seen:
                continue
            st["connected"] = False
            if st["objects"]:
                await self._take_out(st)
            st["owner"], st["why"] = wanted(dev_id, manual=self.manual, seat=self.seat, defaults=defaults,
                                            running=running, in_vm=st["unit"].get("in_vm"))

    async def _put_in(self, dev_id, st, vmid, evs, grouped):
        hotkey = self.settings().get("hotkey", "ctrl-ctrl")
        for n, e in enumerate(evs):
            oid = object_id(dev_id, n)
            opts = f"input-linux,id={oid},evdev={inputs.hmp(e['path'])}"
            if e["kind"] == "keyboard":
                opts += (",grab_all=on" if grouped else "") + f",repeat=on,grab-toggle={hotkey}"
            if await self._monitor(vmid, f"object_add {opts}"):
                st["objects"].append((vmid, oid, e["path"], e["kind"]))
        st["grouped"], st["at"] = grouped, time.monotonic()
        log.info("%s to VM %s", st["unit"]["name"], vmid)

    async def _take_out(self, st):
        for vmid, oid, _, _ in st["objects"]:
            await self._monitor(vmid, f"object_del {oid}")
        st["objects"], st["grouped"] = [], False

    async def _monitor(self, vmid, command):
        try:
            out = await inputs.monitor(self.app["cfg"]["node"], vmid, command)
        except Exception as e:
            log.warning("VM %s: %s: %s", vmid, command.split(",")[0], e)
            return False
        if out and re.search(r"error|failed|duplicate", out, re.I):
            log.warning("VM %s: %s: %s", vmid, command.split(",")[0], out.strip())
            return False
        return True
