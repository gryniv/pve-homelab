"""The brightness of a monitor over DDC/CI (VCP 0x10): from the screen on the host, and from a
system holding a key (a VM's own brightness slider)."""

import asyncio

import pytest

from pvehomelab import app as A, demo
from pvehomelab.ddc import DDC

KEY = "k" * 24


@pytest.fixture
def keys(monkeypatch, client):
    monkeypatch.setitem(client.server.app["cfg"], "brightness_keys", [{"name": "doc-pc", "key": KEY}])


def bearer(key=KEY):
    return {"Authorization": f"Bearer {key}"}


async def test_the_screen_reads_and_sets_its_monitor(client):
    r = await client.get("/api/seat/brightness", headers={"X-Seat": "igpu"})
    assert r.status == 200, await r.text()
    assert await r.json() == {"monitor": "main", "value": 70, "max": 100}
    r = await client.put("/api/seat/brightness", json={"value": 35}, headers={"X-Seat": "igpu"})
    assert (await r.json())["value"] == 35
    await client.server.app["ddc"].settled("main")
    assert demo.VCP[("main", "10")] == 35


async def test_values_are_kept_in_range_and_checked(client):
    r = await client.put("/api/seat/brightness", json={"value": 250})
    assert (await r.json())["value"] == 100
    r = await client.put("/api/seat/brightness", json={"value": -5})
    assert (await r.json())["value"] == 0
    for bad in ({"value": "50"}, {"value": True}, {}, [50]):
        assert (await client.put("/api/seat/brightness", json=bad)).status == 400


async def test_a_browser_elsewhere_has_no_monitor(client, monkeypatch):
    monkeypatch.setattr(A, "peer", lambda req: "192.168.8.150")
    monkeypatch.setitem(client.server.app["cfg"], "web", {"enabled": True, "allow_from": ["192.168.8.150"]})
    r = await client.get("/api/seat/brightness", headers={"Host": "home.example.com"})
    assert r.status == 403


async def test_dragging_sends_only_the_latest_value(client, monkeypatch):
    sent = []

    async def slow_set(self, mon, code, value):
        sent.append(value)
        await asyncio.sleep(0.05)
        demo.VCP[(mon, code)] = value
    monkeypatch.setattr(DDC, "_setvcp", slow_set)
    for v in range(10, 60, 5):
        await client.put("/api/seat/brightness", json={"value": v})
    await client.server.app["ddc"].settled("main")
    assert sent[0] == 10 and sent[-1] == 55 and len(sent) <= 3
    assert (await (await client.get("/api/seat/brightness")).json())["value"] == 55


async def test_a_guest_with_its_key_sets_the_brightness_from_anywhere(client, keys, monkeypatch):
    monkeypatch.setattr(A, "peer", lambda req: "192.168.8.77")   # a VM, not in web.allow_from
    assert (await client.get("/api/public")).status == 403        # the rest of the menu stays shut
    r = await client.put("/api/guest/brightness", json={"value": 42}, headers=bearer())
    assert r.status == 200, await r.text()
    assert await r.json() == {"monitor": "main", "value": 42, "max": 100}
    assert (await (await client.get("/api/guest/brightness", headers=bearer())).json())["value"] == 42


@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer wrong-key-wrong-key"}, {"Authorization": KEY}])
async def test_a_guest_without_the_key_is_refused(client, keys, monkeypatch, headers):
    monkeypatch.setattr(A, "peer", lambda req: "192.168.8.77")
    assert (await client.get("/api/guest/brightness", headers=headers)).status == 401
    assert (await client.put("/api/guest/brightness", json={"value": 1}, headers=headers)).status == 401


async def test_short_keys_are_never_accepted(client, monkeypatch):
    monkeypatch.setitem(client.server.app["cfg"], "brightness_keys", [{"name": "x", "key": "short"}, {"name": "y"}])
    assert (await client.get("/api/guest/brightness", headers=bearer("short"))).status == 401
    assert (await client.get("/api/guest/brightness", headers={"Authorization": "Bearer "})).status == 401


async def test_a_key_for_an_unknown_monitor(client, monkeypatch):
    monkeypatch.setitem(client.server.app["cfg"], "brightness_keys", [{"name": "x", "key": KEY, "monitor": "nope"}])
    assert (await client.get("/api/guest/brightness", headers=bearer())).status == 404


# ---------------- whichever input the monitor shows ----------------
# The monitor answers DDC on every cable. The host's own GPU (the menu's) keeps its cable whatever
# runs; a discrete GPU given to a VM takes its bus off the host. Brightness (and the way back to
# the menu) must keep working while someone sits at a system on that GPU.

from pvehomelab import ddc as D  # noqa: E402

DETECT = "Display 1\n   I2C bus:  /dev/i2c-8\nDisplay 2\n   I2C bus:  /dev/i2c-10\n"
GPU_OF = {8: "0000:02:00.0", 10: "0000:79:00.0"}


def fake_ddcutil(monkeypatch, alive):
    calls = []

    async def run(*args, timeout=30, check=True):
        calls.append(args)
        if args[1] == "detect":
            return "".join(f"Display\n   I2C bus:  /dev/i2c-{b}\n" for b in sorted(alive))
        bus = int(args[2])
        if bus not in alive:
            raise RuntimeError(f"ddcutil: bus {bus} gone")
        return "VCP 10 C 64 100\n" if args[3] == "getvcp" else ""
    monkeypatch.setattr(D, "run", run)
    monkeypatch.setattr(D, "bus_gpu", lambda b: GPU_OF.get(b))
    return calls


async def test_the_bus_of_the_hosts_own_gpu_is_preferred(monkeypatch):
    fake_ddcutil(monkeypatch, alive={8, 10})   # the discrete GPU is free: both cables answer
    ddc = D.DDC({"main": {"ddc_bus": "auto", "inputs": {"0000:79:00.0": 0x11, "0000:02:00.0": 0x0f}}},
                stay={"0000:79:00.0"})
    assert await ddc.bus("main") == 10


async def test_a_bus_that_went_with_its_gpu_is_found_again(monkeypatch):
    alive = {8, 10}
    calls = fake_ddcutil(monkeypatch, alive)
    ddc = D.DDC({"main": {"ddc_bus": "auto", "inputs": {}}})   # nothing known to stay: bus 8 first
    assert await ddc.bus("main") == 8
    alive.discard(8)                                            # a VM took the discrete GPU
    assert "64" in await ddc.ddcutil("main", "getvcp", "10", "--brief")   # (the demo stands in for _getvcp)
    assert await ddc.bus("main") == 10
    assert [c[1] for c in calls].count("detect") == 2


async def test_a_bus_set_by_hand_is_not_second_guessed(monkeypatch):
    fake_ddcutil(monkeypatch, alive={10})
    ddc = D.DDC({"main": {"ddc_bus": 8, "inputs": {}}})
    with pytest.raises(RuntimeError):
        await ddc.ddcutil("main", "getvcp", "10", "--brief")


def test_bus_gpu_reads_sysfs(tmp_path):
    dev = tmp_path / "devices" / "pci0000:00" / "0000:00:08.1" / "0000:79:00.0" / "i2c-10"
    dev.mkdir(parents=True)
    (tmp_path / "i2c").mkdir()
    (tmp_path / "i2c" / "i2c-10").symlink_to(dev)
    assert D.bus_gpu(10, root=str(tmp_path / "i2c")) == "0000:79:00.0"
    assert D.bus_gpu(99, root=str(tmp_path / "i2c")) is None


async def test_brightness_while_the_monitor_shows_a_system(client, keys, monkeypatch):
    seats = client.server.app["seats"]
    seats.set("igpu", screen="away", shows=102)
    monkeypatch.setattr(A, "peer", lambda req: "192.168.8.77")
    r = await client.put("/api/guest/brightness", json={"value": 20}, headers=bearer())
    assert r.status == 200 and (await r.json())["value"] == 20
