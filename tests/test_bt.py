"""The host's Bluetooth from the devices page: what is paired, finding and pairing new ones."""

import os

import pytest

from pvehomelab import bt

HERE = os.path.dirname(os.path.abspath(__file__))
SHOW, INFO = open(os.path.join(HERE, "fixtures", "bt_pve.txt"), encoding="utf-8").read().split("=====SPLIT\n")
MX = "DA:F4:47:00:D4:01"


class Fake:
    """bluetoothctl with the host's answers; records what was asked."""

    def __init__(self, show=SHOW, devices=f"Device {MX} MX Master 4 M\n"):
        self.calls, self.show, self.devices = [], show, devices

    async def __call__(self, *args, timeout=30, check=True):
        self.calls.append(args[1:])
        a = [x for x in args[1:] if not x.startswith("--") and not x.isdigit() and x != "NoInputNoOutput"]
        if a == ["show"]:
            return self.show
        if a == ["devices"]:
            return self.devices
        if a[:1] == ["info"]:
            return INFO if a[1] == MX else f"Device {a[1]} (public)\n\tName: Sony WH-1000XM5\n\tIcon: audio-headset\n\tPaired: no\n\tTrusted: no\n\tConnected: no\n"
        if a[:2] == ["scan", "on"]:
            self.devices += "Device 88:C9:E8:11:22:33 Sony WH-1000XM5\n"
            return "Discovery started\n[NEW] Device 88:C9:E8:11:22:33 Sony WH-1000XM5\n"
        return "Changing succeeded\n"


async def test_the_adapter_and_what_is_paired():
    s = await bt.Bluetooth(Fake()).state()
    assert s["adapter"] == {"mac": "DC:56:7B:00:84:01", "name": "pve", "powered": True, "discovering": False}
    assert s["devices"] == [{"mac": MX, "name": "MX Master 4 M", "icon": "input-mouse", "paired": True, "trusted": True,
                             "connected": True, "battery": 40}]


async def test_no_adapter():
    s = await bt.Bluetooth(Fake(show="No default controller available\n", devices="")).state()
    assert s == {"adapter": None, "devices": []}


async def test_finding_and_pairing_headphones():
    f = Fake()
    b = bt.Bluetooth(f)
    found = await b.scan(5)
    assert [d["name"] for d in found["devices"]] == ["MX Master 4 M", "Sony WH-1000XM5"]
    await b.pair("88:c9:e8:11:22:33")
    asked = [c for c in f.calls if c[-2:] != ("info", "88:C9:E8:11:22:33")]
    assert asked.index(("pairable", "on")) < asked.index(("--agent", "NoInputNoOutput", "--timeout", "40", "pair", "88:C9:E8:11:22:33"))
    assert ("trust", "88:C9:E8:11:22:33") in asked and ("--timeout", "20", "connect", "88:C9:E8:11:22:33") in asked


@pytest.mark.parametrize("mac", ["x", "DA:F4:47:1B:D4", "DA:F4:47:00:D4:01; rm -rf /", ""])
async def test_only_addresses(mac):
    with pytest.raises(ValueError):
        await bt.Bluetooth(Fake()).connect(mac)


async def test_a_failure_says_what_bluez_said():
    async def run(*args, timeout=30, check=True):
        if "connect" in args:
            return "Attempting to connect to DA:F4:47:00:D4:01\nFailed to connect: org.bluez.Error.Failed br-connection-profile-unavailable\n"
        return ""
    with pytest.raises(bt.BtError, match="br-connection-profile-unavailable"):
        await bt.Bluetooth(run).connect(MX)


async def test_nameless_neighbours_are_left_out():
    f = Fake(devices=f"Device {MX} MX Master 4 M\nDevice C8:5A:CF:12:90:3C C8-5A-CF-12-90-3C\nDevice 0C:EC:80:9B:45:50 \n")
    assert [d["mac"] for d in (await bt.Bluetooth(f).state())["devices"]] == [MX]
