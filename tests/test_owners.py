"""Who has each keyboard and mouse: the host or one running VM, by hand, by default or with a monitor."""

import re

import pytest

from pvehomelab import demo, inputs, owners
from pvehomelab.owners import wanted

REAL_UNITS = inputs.units
REAL_PARSE = inputs.parse_devices
KB, MOUSE, RECEIVER = "bt:dc:2c:26:0a:11:01", "bt:e4:1a:2c:00:33:44", "1-3"


@pytest.mark.parametrize("manual, seat, defaults, running, in_vm, want", [
    ({}, {}, {}, set(), None, ("host", "host")),
    ({}, {}, {"d": 102}, {102}, None, (102, "default")),
    ({}, {}, {"d": 102}, set(), None, ("host", "host")),             # the default VM is off
    ({"d": 105}, {}, {"d": 102}, {102, 105}, None, (105, "manual")),  # by hand beats the default
    ({"d": 105}, {}, {"d": 102}, {102}, None, (102, "default")),      # by hand to a VM that stopped: no more
    ({"d": "host"}, {}, {"d": 102}, {102}, None, ("host", "manual")),  # "give it back to me" sticks
    ({}, {"d": 105}, {"d": 102}, {102, 105}, None, (105, "seat")),    # with the monitor
    ({"d": 105}, {}, {}, {105}, 102, ("host", "own")),                # VM 102 has it in its config: not ours
])
def test_the_rules(manual, seat, defaults, running, in_vm, want):
    assert wanted("d", manual=manual, seat=seat, defaults=defaults, running=running, in_vm=in_vm) == want


def _units(text=None):
    return REAL_UNITS(REAL_PARSE(text or demo.INPUT_DEVICES), demo.INPUT_LINKS, {102: "usb0: host=046d:c534\n"}, "demo", {})


class World:
    """An app as Owners sees it: the config, the running VMs and the host's devices."""

    def __init__(self, **inp):
        self.cfg = {"node": "demo", "input": {"mode": "evdev", "hotkey": "ctrl-ctrl", "owners": {}, **inp}}
        self.up = {102, 105}

    def __getitem__(self, k):
        if k == "cfg":
            return self.cfg
        if k == "running":
            async def running(fresh=False):
                return set(self.up)
            return running
        raise KeyError(k)


@pytest.fixture
def qemu(monkeypatch):
    demo.QEMU_LOG.clear(); demo.QEMU_OBJECTS.clear(); demo.GRABBED.clear()
    monkeypatch.setattr(inputs, "monitor", demo.demo_monitor)
    return demo.QEMU_LOG


def objects(vmid):
    return sorted(path for (v, _), path in demo.QEMU_OBJECTS.items() if v == vmid)


async def test_a_default_vm_gets_its_device_while_it_runs(qemu):
    w = World(owners={MOUSE: {"vm": 102}})
    o = owners.Owners(w)
    await o.reconcile(_units())
    assert objects(102) == ["/dev/input/event12"] and o.row(MOUSE)["owner"] == 102 and o.row(MOUSE)["why"] == "default"
    w.up = {105}
    o.vm_stopped(102)
    demo.QEMU_OBJECTS.clear()          # gone with QEMU
    await o.reconcile(_units())
    assert o.row(MOUSE)["owner"] == "host" and not objects(102)


async def test_by_hand_from_one_vm_to_another(qemu):
    o = owners.Owners(World(owners={MOUSE: {"vm": 102}}))
    await o.reconcile(_units())
    await o.set_owner(MOUSE, 105, _units())
    assert not objects(102) and objects(105) == ["/dev/input/event12"]
    assert any(v == 102 and c.startswith("object_del ") for v, c in qemu)
    await o.set_owner(MOUSE, "host", _units())
    assert not objects(105) and o.row(MOUSE)["why"] == "manual"


async def test_a_keyboard_alone_can_be_let_go_with_its_hotkey(qemu):
    o = owners.Owners(World())
    await o.set_owner(KB, 105, _units())
    add = next(c for v, c in qemu if v == 105 and c.startswith("object_add"))
    assert "grab-toggle=ctrl-ctrl" in add and "grab_all" not in add and "repeat=on" in add
    o.let_go(KB)
    await o.reconcile(_units())
    assert not objects(105) and o.row(KB)["owner"] == "host" and o.row(KB)["why"] == "manual"


async def test_manual_host_lasts_until_the_default_vm_starts_again(qemu):
    w = World(owners={MOUSE: {"vm": 102}})
    o = owners.Owners(w)
    await o.set_owner(MOUSE, "host", _units())
    assert not objects(102)
    w.up = {105}
    await o.reconcile(_units())
    w.up = {102, 105}
    await o.reconcile(_units())
    assert objects(102) == ["/dev/input/event12"] and o.row(MOUSE)["why"] == "default"


async def test_a_sleeping_mouse_comes_back_to_the_same_owner(qemu, monkeypatch):
    o = owners.Owners(World(owners={MOUSE: {"vm": 102}}))
    await o.reconcile(_units())
    asleep = re.sub(r"I: Bus=0005 Vendor=046d Product=b025.*?\n\n", "", demo.INPUT_DEVICES, flags=re.S)
    await o.reconcile(_units(asleep))
    assert not objects(102) and o.row(MOUSE)["connected"] is False and o.row(MOUSE)["owner"] == 102
    awake = demo.INPUT_DEVICES.replace("mouse2 event12", "mouse2 event14")
    await o.reconcile(_units(awake))
    assert objects(102) == ["/dev/input/event14"] and o.row(MOUSE)["connected"] is True


async def test_a_vms_own_device_is_never_touched(qemu):
    o = owners.Owners(World(owners={"1-5": {"vm": 105}}))
    await o.reconcile(_units())
    assert not objects(105) and o.row("1-5")["why"] == "own"
    with pytest.raises(owners.Refused):
        await o.set_owner("1-5", 105, _units())


async def test_off_means_nothing_moves(qemu):
    o = owners.Owners(World(mode="off", owners={MOUSE: {"vm": 102}}))
    await o.reconcile(_units())
    assert not [c for _, c in qemu if c.startswith("object_add")]
    with pytest.raises(owners.Refused):
        await o.set_owner(MOUSE, 102, _units())


async def test_the_seat_takes_what_is_on_the_host_and_gives_back_only_that(qemu):
    o = owners.Owners(World(owners={MOUSE: {"vm": 102}}))
    await o.reconcile(_units())
    names = await o.give_group("igpu", 105, [RECEIVER, KB, MOUSE], _units())
    assert MOUSE not in [n for n in names] and objects(105) == sorted(
        [demo.INPUT_LINKS["event5"], demo.INPUT_LINKS["event6"], "/dev/input/event9"])
    kb_add = next(c for v, c in qemu if v == 105 and "event-kbd" in c)
    assert "grab_all=on" in kb_add
    assert o.group_keyboards("igpu") == [demo.INPUT_LINKS["event5"], "/dev/input/event9"]
    await o.take_group("igpu", _units())
    assert not objects(105) and objects(102) == ["/dev/input/event12"]


async def test_what_a_restarted_menu_left_in_qemu_goes(qemu, monkeypatch):
    async def mon(node, vmid, command):
        qemu.append((vmid, command))
        return "phl0 (child<input-linux>)\nphl1a2b3c4d0 (child<input-linux>)\nrng0 (child<rng-random>)\n" \
            if command == "qom-list /objects" else ""
    monkeypatch.setattr(inputs, "monitor", mon)
    o = owners.Owners(World())
    await o.reconcile(_units())
    dels = sorted(c for v, c in qemu if v == 102 and c.startswith("object_del"))
    assert dels == ["object_del phl0", "object_del phl1a2b3c4d0"]
