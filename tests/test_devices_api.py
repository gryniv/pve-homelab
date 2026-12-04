"""Devices over the API: who has each one, moving it by hand, its default system, the page."""

from pvehomelab import demo

from conftest import login

MOUSE, KB = "bt:e4:1a:2c:00:33:44", "bt:dc:2c:26:0a:11:01"


def on(vmid):
    return sorted(p for (v, _), p in demo.QEMU_OBJECTS.items() if v == vmid)


async def test_the_list(client):
    await login(client)
    d = await (await client.get("/api/devices")).json()
    rows = {r["id"]: r for r in d["devices"]}
    assert rows[MOUSE] == {**rows[MOUSE], "name": "MX Anywhere 3 Mouse", "bus": "bt", "kinds": ["mouse"],
                           "connected": True, "owner": "host", "why": "host", "default": None}
    assert rows["1-5"]["why"] == "own" and "1-4" not in rows              # VM 102's own; the gamepad is not here
    systems = {s["vmid"]: s for s in d["systems"]}
    assert systems[101] == {"vmid": 101, "name": "home-server", "running": True, "can": True}
    assert systems[102]["running"] is False and 200 not in systems        # only VMs, not containers
    assert d["mode"] == "evdev" and d["admin"] is True


async def test_moving_a_mouse_by_hand(client):
    await login(client)
    r = await client.post(f"/api/devices/{MOUSE}/owner", json={"owner": 101})
    assert r.status == 200, await r.text()
    assert on(101) == ["/dev/input/event12"]
    row = next(x for x in (await r.json())["devices"] if x["id"] == MOUSE)
    assert row["owner"] == 101 and row["why"] == "manual"
    r = await client.post(f"/api/devices/{MOUSE}/owner", json={"owner": "host"})
    assert r.status == 200 and on(101) == []


async def test_what_cannot_be_moved(client):
    await login(client)
    assert (await client.post("/api/devices/bt:00:00:00:00:00:00/owner", json={"owner": 101})).status == 404
    assert (await client.post(f"/api/devices/{MOUSE}/owner", json={"owner": 102})).status == 409   # not running
    assert (await client.post(f"/api/devices/{MOUSE}/owner", json={"owner": 200})).status == 409   # a container
    assert (await client.post("/api/devices/1-5/owner", json={"owner": 101})).status == 409        # VM 102's own
    assert (await client.post(f"/api/devices/{MOUSE}/owner", json={"owner": "x"})).status == 400


async def test_without_the_console_right_nothing_moves(client):
    await login(client, "guest@pve")
    d = await (await client.get("/api/devices")).json()
    assert d["admin"] is False and all(not s["can"] for s in d["systems"])
    assert (await client.post(f"/api/devices/{MOUSE}/owner", json={"owner": 101})).status == 403
    assert (await client.put(f"/api/devices/{MOUSE}/default", json={"vm": 101})).status == 403
    assert on(101) == []


async def test_off_means_409(client, monkeypatch):
    await login(client)
    monkeypatch.setitem(client.server.app["cfg"]["input"], "mode", "off")
    assert (await client.post(f"/api/devices/{MOUSE}/owner", json={"owner": 101})).status == 409


async def test_a_default_system(client):
    await login(client)
    r = await client.put(f"/api/devices/{MOUSE}/default", json={"vm": 101})
    assert r.status == 200, await r.text()
    row = next(x for x in (await r.json())["devices"] if x["id"] == MOUSE)
    assert row["default"] == 101 and row["owner"] == 101 and row["why"] == "default" and on(101) == ["/dev/input/event12"]
    assert client.server.app["cfg"]["input"]["owners"] == {MOUSE: {"vm": 101}}
    r = await client.put(f"/api/devices/{MOUSE}/default", json={"vm": None})
    row = next(x for x in (await r.json())["devices"] if x["id"] == MOUSE)
    assert row["default"] is None and row["owner"] == "host" and on(101) == []


async def test_the_phone_page(client):
    r = await client.get("/devices")
    assert r.status == 200 and "devices.js" in await r.text()
