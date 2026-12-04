"""The keyboard, mouse and gamepads of a screen go into a system with its monitor, and come back."""

import asyncio
import re

import pytest

from pvehomelab import demo, inputs

from conftest import login

# the demo replaces these once an app is made: keep the real ones from collection time
REAL_UNITS = inputs.units
REAL_PARSE = inputs.parse_devices


def _units():
    return REAL_UNITS(REAL_PARSE(demo.INPUT_DEVICES), demo.INPUT_LINKS, {102: "usb0: host=046d:c534\n"}, "demo", {})


def test_devices_are_grouped_by_what_they_hang_off():
    u = {x["id"]: x for x in _units()}
    assert u["1-3"]["kinds"] == ["keyboard", "mouse"] and u["1-3"]["usb"] == {"bus": 1, "port": "3", "id": "046d:c52b"}
    assert [e["path"] for e in u["1-3"]["evdev"]] == [demo.INPUT_LINKS["event5"], demo.INPUT_LINKS["event6"]]
    assert u["1-4"]["kinds"] == ["pad"]
    assert u["bt:dc:2c:26:0a:11:01"]["usb"] is None                 # Bluetooth: evdev only
    assert u["1-5"]["in_vm"] == 102                                  # VM 102's own keyboard stays its own
    assert not any("Power" in x["name"] for x in u.values())


def test_bluetooth_is_known_by_its_address():
    u = {x["id"]: x for x in _units()}
    kb, mouse = u["bt:dc:2c:26:0a:11:01"], u["bt:e4:1a:2c:00:33:44"]
    assert kb["bus"] == "bt" and kb["kinds"] == ["keyboard"] and kb["evdev"] == [{"kind": "keyboard", "path": "/dev/input/event9"}]
    assert mouse["bus"] == "bt" and mouse["kinds"] == ["mouse"] and mouse["name"] == "MX Anywhere 3 Mouse"
    assert u["1-3"]["bus"] == "usb"


def test_two_alike_bluetooth_mice_are_two_rows():
    two = demo.INPUT_DEVICES + """
I: Bus=0005 Vendor=046d Product=b025 Version=0014
N: Name="MX Anywhere 3 Mouse"
S: Sysfs=/devices/virtual/misc/uhid/0005:046D:B025.0007/input/input13
U: Uniq=E4:1A:2C:00:33:55
H: Handlers=mouse3 event13
B: EV=17
"""
    ids = [x["id"] for x in REAL_UNITS(REAL_PARSE(two), {}, {}, "demo", {}) if x["name"] == "MX Anywhere 3 Mouse"]
    assert ids == ["bt:e4:1a:2c:00:33:44", "bt:e4:1a:2c:00:33:55"]


def test_what_a_vm_already_has():
    maps = inputs.parse_usb_mappings("kbd\n\tmap id=046d:c534,node=pve\nport4\n\tmap path=1-4,node=pve\n")
    conf = "usb0: mapping=kbd\nusb1: host=2-1.3,usb3=1\nusb2: mapping=port4\nusb3: host=1a2b:3c4d\n"
    ids, ports = inputs.vm_usb(conf, "pve", maps)
    assert ids == {"046d:c534", "1a2b:3c4d"} and ports == {"2-1.3", "1-4"}


def test_hmp_values_double_their_commas():
    assert inputs.hmp("/dev/input/by-id/a,b") == "/dev/input/by-id/a,,b"


async def _launch_ubuntu(client, **extra):
    systems = await (await client.get("/api/systems", headers={"X-Seat": "igpu"})).json()
    vm = next(s for s in systems if s["name"] == "ubuntu-desktop")
    gpu = next(o["pci"] for o in vm["options"] if o["mode"] == "passthrough")
    r = await client.post("/api/launch", json={"vmid": vm["vmid"], "gpu": gpu, **extra}, headers={"X-Seat": "igpu"})
    assert r.status == 200, await r.text()
    jid = (await r.json())["id"]
    for _ in range(60):
        j = await (await client.get(f"/api/jobs/{jid}")).json()
        if j["done"]:
            return vm["vmid"], j
        await asyncio.sleep(0.2)
    raise AssertionError("job did not finish")


async def test_input_goes_with_the_monitor_and_comes_back(client):
    await login(client)
    app = client.server.app
    vmid, j = await _launch_ubuntu(client, input=True)
    assert j["error"] is None and len(j["steps"]) == 4
    cmds = [c for v, c in demo.QEMU_LOG if v == vmid]
    assert any(re.match(r"object_add input-linux,id=phl\w+,evdev=/dev/input/by-id/usb-Logitech_USB_Receiver-event-kbd,grab_all=on,repeat=on,grab-toggle=ctrl-ctrl$", c) for c in cmds)
    assert any(re.match(r"object_add input-linux,id=phl\w+,evdev=", c) and "mouse" in c for c in cmds)
    assert any(c.startswith("device_add usb-host,hostbus=1,hostport=4,id=phlpad0") for c in cmds)
    assert any("event9" in c for c in cmds)                                    # the Bluetooth keyboard, by evdev
    assert not any("c534" in c or "1-5" in c for c in cmds)                   # never the VM's own
    assert app["seats"].get("igpu") == {**app["seats"].get("igpu"), "shows": vmid, "input": vmid}
    # both Ctrl in the VM: QEMU lets go, the menu takes it all back with the monitor
    await client.post("/api/demo/input-release")
    for _ in range(30):
        if app["seats"].get("igpu")["shows"] == "menu":
            break
        await asyncio.sleep(0.2)
    assert app["seats"].get("igpu")["shows"] == "menu" and app["seats"].get("igpu")["input"] == "menu"
    cmds = [c for v, c in demo.QEMU_LOG if v == vmid]
    assert any(c.startswith("object_del phl") for c in cmds) and "device_del phlpad0" in cmds
    assert vmid not in app["input"].given and not [k for k in demo.QEMU_OBJECTS if k[0] == vmid]


async def test_no_input_without_the_console_right_or_when_off(client, monkeypatch):
    await login(client)
    monkeypatch.setitem(client.server.app["cfg"]["input"], "mode", "off")
    vmid, j = await _launch_ubuntu(client, input=True)
    assert len(j["steps"]) == 3 and not [c for v, c in demo.QEMU_LOG if v == vmid]


async def test_a_stopped_vm_takes_nothing_back(client):
    await login(client)
    app = client.server.app
    vmid, _ = await _launch_ubuntu(client, input=True)
    demo.WORLD[vmid]["status"] = "stopped"
    app["resources"].invalidate()
    await app["launcher"].give_back()
    assert vmid not in app["input"].given and app["seats"].get("igpu")["input"] == "menu"


async def test_the_device_list(client):
    await login(client)
    d = await (await client.get("/api/input")).json()
    ids = {u["id"]: u for u in d["units"]}
    assert d["mode"] == "evdev" and ids["1-5"]["in_vm"] == 102 and ids["1-3"]["chosen"]


async def test_the_menu_asked_back_any_way_takes_the_keyboard_too(client):
    await login(client)
    app = client.server.app
    vmid, _ = await _launch_ubuntu(client, input=True)
    r = await client.post("/api/seat/focus", json={"to": "menu"}, headers={"X-Seat": "igpu"})
    assert r.status == 200 and vmid not in app["input"].given
    assert not [k for k in demo.QEMU_OBJECTS if k[0] == vmid]
    # back to the system: the keyboard goes with it again (the person's launch.pass_input)
    r = await client.post("/api/seat/focus", json={"to": vmid}, headers={"X-Seat": "igpu"})
    assert r.status == 200 and vmid in app["input"].given


async def test_the_seat_leaves_a_device_given_elsewhere(client):
    await login(client)
    app = client.server.app
    o = app["owners"]
    await o.reconcile()
    await o.set_owner("bt:e4:1a:2c:00:33:44", 101)          # the Bluetooth mouse to another system by hand
    vmid, _ = await _launch_ubuntu(client, input=True)
    seat_paths = [p for (v, _), p in demo.QEMU_OBJECTS.items() if v == vmid]
    assert "/dev/input/event9" in seat_paths and "/dev/input/event12" not in seat_paths
    await client.post("/api/demo/input-release")
    for _ in range(30):
        if vmid not in app["input"].given:
            break
        await asyncio.sleep(0.2)
    assert [p for (v, _), p in demo.QEMU_OBJECTS.items() if v == 101] == ["/dev/input/event12"]   # stays there


async def test_a_keyboard_given_alone_comes_home_with_both_ctrl(client):
    await login(client)
    o = client.server.app["owners"]
    await o.reconcile()
    await o.set_owner("bt:dc:2c:26:0a:11:01", 101)
    assert "/dev/input/event9" in demo.GRABBED
    demo.GRABBED.discard("/dev/input/event9")                 # both Ctrl inside: QEMU lets it go
    for _ in range(40):
        if o.row("bt:dc:2c:26:0a:11:01")["owner"] == "host":
            break
        await asyncio.sleep(0.1)
    assert o.row("bt:dc:2c:26:0a:11:01")["why"] == "manual" and not [k for k in demo.QEMU_OBJECTS if k[0] == 101]
