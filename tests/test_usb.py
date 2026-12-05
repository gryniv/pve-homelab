"""Every USB device of the host, and the ones that go into a VM whole."""

import os

import pytest

from pvehomelab import demo, inputs, usb

HERE = os.path.dirname(os.path.abspath(__file__))
IDS = """# usb.ids
0424  Microchip Technology, Inc. (formerly SMSC)
\t2744  Hub
0489  Foxconn / Hon Hai
\te0d8  Bluetooth Adapter
0a67  Medeli Electronics Co., Ltd
0b05  ASUSTek Computer, Inc.
19f5  NuPhy
C 00  (Defined at Interface level)
\t01  Audio
"""


def host():
    with open(os.path.join(HERE, "fixtures", "usb_pve.tsv"), encoding="utf-8") as f:
        attrs = usb.parse_tsv(f.read())
    return {d["id"]: d for d in usb.devices(attrs, usb.parse_ids(IDS))}


def test_what_is_plugged_into_the_host():
    d = host()
    assert sorted(d) == ["1-5", "1-5.2", "1-6", "1-7", "2-5", "3-6"]          # no root hubs
    assert d["1-6"] == {**d["1-6"], "kind": "bluetooth", "vid": "0489", "pid": "e11c", "bus": 1, "port": "6",
                        "name": "Foxconn / Hon Hai", "parent": None, "speed": 12, "hub": False}
    assert d["1-5.2"]["kind"] == "audio" and d["1-5.2"]["name"] == "MU900" and d["1-5.2"]["parent"] == "1-5"
    assert d["1-5.2"]["drivers"] == ["snd-usb-audio", "usbhid"]
    assert d["1-5"]["hub"] is True and d["1-5"]["kind"] == "hub"
    assert d["3-6"]["kind"] == "hid" and d["3-6"]["name"] == "Air75 V3 Dongle"
    assert d["1-7"]["kind"] == "hid" and d["1-7"]["name"] == "AURA LED Controller"
    assert d["1-5.2"]["key"] == "0a67:11c0:20190805V001" and d["1-6"]["key"] == "0489:e11c"


def test_the_names_of_makers():
    ids = usb.parse_ids(IDS)
    assert ids["0489"] == "Foxconn / Hon Hai" and ids["0424:2744"] == "Hub" and "C" not in ids


def test_reading_sysfs(tmp_path):
    dev = tmp_path / "1-6"
    dev.mkdir()
    for k, v in {"idVendor": "0489", "idProduct": "e11c", "busnum": "1", "speed": "12", "bDeviceClass": "e0"}.items():
        (dev / k).write_text(v + "\n")
    itf = tmp_path / "1-6:1.0"
    itf.mkdir()
    (itf / "bInterfaceClass").write_text("e0\n")
    drv = tmp_path / "drivers" / "btusb"
    drv.mkdir(parents=True)
    (itf / "driver").symlink_to(drv)
    attrs = usb.read_sysfs(str(tmp_path))
    assert attrs["1-6"]["idVendor"] == "0489" and attrs["1-6:1.0"] == {"bInterfaceClass": "e0", "driver": "btusb"}


# ---------- whole devices into VMs ----------

class World:
    def __init__(self, **cfg_usb):
        self.cfg = {"node": "demo", "usb": {"owners": {}, **cfg_usb}, "input": {"mode": "evdev"}}
        self.up = {100, 102}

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
    demo.QEMU_LOG.clear()
    monkeypatch.setattr(inputs, "monitor", demo.demo_monitor)
    return demo.QEMU_LOG


def plugged(vmid):
    return [c for v, c in demo.QEMU_LOG if v == vmid and c.startswith("device_add")]


async def test_a_device_goes_whole_by_hand_and_comes_back(qemu):
    o = usb.UsbOwners(World())
    devs, owned = list(host().values()), {100: {"ids": {"0a67:11c0"}, "ports": set()}}
    await o.reconcile(devs, owned=owned)
    await o.set_owner("1-6", 102, devs, owned=owned)
    add = plugged(102)
    assert len(add) == 1 and add[0].startswith("device_add usb-host,hostbus=1,hostport=6,id=phlusb")
    assert o.row("1-6")["owner"] == 102 and o.row("1-6")["why"] == "manual"
    await o.set_owner("1-6", "host", devs, owned=owned)
    assert any(c.startswith("device_del phlusb") for v, c in qemu if v == 102)


async def test_what_cannot_go_whole(qemu):
    o = usb.UsbOwners(World())
    devs, owned = list(host().values()), {100: {"ids": {"0a67:11c0"}, "ports": set()}}
    await o.reconcile(devs, owned=owned)
    assert o.row("1-5.2")["why"] == "own" and o.row("1-5.2")["in_vm"] == 100      # MU900 is in VM 100's config
    for dev_id, to in (("1-5", 102), ("1-5.2", 102), ("1-6", 103), ("9-9", 102)):
        with pytest.raises(usb.Refused):
            await o.set_owner(dev_id, to, devs, owned=owned)                       # a hub, VM 100's own, not running, unknown


async def test_a_default_follows_the_vm(qemu):
    w = World(owners={"0489:e11c": {"vm": 102}})
    o = usb.UsbOwners(w)
    devs = list(host().values())
    await o.reconcile(devs, owned={})
    assert o.row("1-6")["owner"] == 102 and o.row("1-6")["why"] == "default" and plugged(102)
    w.up = {100}
    await o.reconcile(devs, owned={})
    assert o.row("1-6")["owner"] == "host"


async def test_what_a_restarted_menu_left_is_taken_out(qemu, monkeypatch):
    async def mon(node, vmid, command):
        qemu.append((vmid, command))
        return ("  Device 0.2, Port 1, Speed 480 Mb/s, Product QEMU USB Tablet, ID: tablet\n"
                "  Device 2.1, Port 2, Speed 12 Mb/s, Product x, ID: phlusb1a2b3c4d\n") if command == "info usb" else ""
    monkeypatch.setattr(inputs, "monitor", mon)
    o = usb.UsbOwners(World())
    await o.reconcile(list(host().values()), owned={})
    assert sorted(c for v, c in qemu if v == 102 and c.startswith("device_del")) == ["device_del phlusb1a2b3c4d"]


def test_a_serial_with_spaces_is_not_part_of_the_key():
    assert host()["3-6"]["key"] == "19f5:2620"            # "NuPhy Keybord 0720"
