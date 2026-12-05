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
    assert systems[101] == {"vmid": 101, "name": "home-server", "running": True, "can": True, "can_usb": True}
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


async def test_the_app_at_devices_and_on_its_own_site_name(client):
    r = await client.get("/devices")
    assert r.status == 200 and "/devices/app.js" in await r.text()
    client.server.app["allowed_hosts_cache"].add("devices.hryniv.dev")        # as if through the proxy
    r = await client.get("/", headers={"Host": "devices.hryniv.dev"})
    assert "/devices/app.js" in await r.text()


# ---------- whole USB devices ----------

async def test_usb_is_listed(client):
    await login(client)
    d = await (await client.get("/api/devices")).json()
    u = {r["id"]: r for r in d["usb"]}
    assert u["1-6"]["kind"] == "bluetooth" and u["1-6"]["name"] == "AX211 Bluetooth" and u["1-6"]["owner"] == "host"
    assert u["1-5"]["why"] == "own" and u["1-5"]["in_vm"] == 102
    assert u["2-1"]["hub"] and u["2-1.2"]["parent"] == "2-1" and u["2-1.2"]["kind"] == "storage"
    assert u["1-3"]["inputs"] == ["1-3"]                                       # the receiver brings a keyboard and mouse


async def test_a_usb_device_goes_whole_and_back(client):
    await login(client)
    r = await client.post("/api/usb/1-7/owner", json={"owner": 101})
    assert r.status == 200, await r.text()
    assert any(v == 101 and c.startswith("device_add usb-host,hostbus=1,hostport=7,id=phlusb") for v, c in demo.QEMU_LOG)
    assert next(x for x in (await r.json())["usb"] if x["id"] == "1-7")["owner"] == 101
    r = await client.post("/api/usb/1-7/owner", json={"owner": "host"})
    assert r.status == 200 and any(v == 101 and c.startswith("device_del phlusb") for v, c in demo.QEMU_LOG)


async def test_what_usb_cannot_do(client):
    await login(client)
    assert (await client.post("/api/usb/2-1/owner", json={"owner": 101})).status == 409       # a hub
    assert (await client.post("/api/usb/1-5/owner", json={"owner": 101})).status == 409       # VM 102's own
    assert (await client.post("/api/usb/9-9/owner", json={"owner": 101})).status == 404
    await login(client, "guest@pve")
    assert (await client.post("/api/usb/1-7/owner", json={"owner": 101})).status == 403


async def test_a_usb_default(client):
    await login(client)
    r = await client.put("/api/usb/2-1.2/default", json={"vm": 101})
    assert r.status == 200, await r.text()
    assert client.server.app["cfg"]["usb"]["owners"] == {"0781:5583:4C530001": {"vm": 101}}
    assert next(x for x in (await r.json())["usb"] if x["id"] == "2-1.2")["owner"] == 101


# ---------- Bluetooth ----------

async def test_bluetooth_find_pair_and_forget(client):
    await login(client)
    d = await (await client.get("/api/devices")).json()
    assert d["bt"]["adapter"]["powered"] and [x["name"] for x in d["bt"]["devices"]] == ["MX Anywhere 3"]
    d = await (await client.post("/api/bt/scan")).json()
    sony = next(x for x in d["bt"]["devices"] if x["name"] == "Sony WH-1000XM5")
    assert not sony["paired"]
    d = await (await client.post(f"/api/bt/{sony['mac']}/pair")).json()
    assert next(x for x in d["bt"]["devices"] if x["mac"] == sony["mac"])["connected"]
    d = await (await client.post(f"/api/bt/{sony['mac']}/remove")).json()
    assert sony["mac"] not in [x["mac"] for x in d["bt"]["devices"]]
    assert (await client.post("/api/bt/nope/connect")).status == 400
    assert (await client.post(f"/api/bt/{sony['mac']}/format")).status == 404
    await login(client, "guest@pve")
    assert (await client.post("/api/bt/scan")).status == 403


# ---------- where the browser is ----------

async def test_where_am_i(client, monkeypatch):
    from pvehomelab import app as A
    await login(client)
    assert (await (await client.get("/api/devices")).json())["here"] is None      # the kiosk: the host itself
    monkeypatch.setattr(A, "client_ip", lambda req: "10.0.0.101")
    assert (await (await client.get("/api/devices")).json())["here"] == {"vmid": 101, "name": "home-server"}
