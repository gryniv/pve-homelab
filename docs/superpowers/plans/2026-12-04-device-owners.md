# Devices: who has each keyboard and mouse — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every keyboard and mouse of the host has one owner (the host or a running VM), switched on the fly from a phone page or the menu, with a default VM per device.

**Architecture:** A new registry `Owners` (`backend/pvehomelab/owners.py`) is the only code that adds or removes QEMU `input-linux` objects. It computes the wanted owner of each device from pure rules, then reconciles against what QEMU has. The seat of 0.9.0 (`Passer`) asks it for a group. A standalone page `/devices` and Settings → Systems use a small REST API plus an SSE stream.

**Tech Stack:** Python 3.10+ aiohttp backend, pytest (asyncio auto), plain ES modules + CSS in `web/`, demo backend for tests.

**Spec:** `docs/superpowers/specs/2026-12-04-device-owners-design.md`

## Global Constraints

- Nothing is written into VM configs. Only HMP `object_add` / `object_del` through `inputs.monitor(node, vmid, cmd)`.
- Gamepads stay out of the registry (USB `device_add` by the seat, as in 0.9.0).
- Bluetooth id: `bt:<mac lowercased>` from `U: Uniq=`. USB and other ids unchanged (`1-3`, `0005:05ac:024f` only when there is no uniq).
- Rights: `POST /api/devices/{id}/owner` needs `VM.Console` on the VM it goes to and the VM it leaves. Defaults need `Sys.Modify`.
- Default owners live in the settings overlay as `input.owners: {<id>: {"vm": <vmid>}}` (schema kind `map`).
- `input.mode: off` → the registry does nothing, POST answers 409.
- Strings in `web/i18n/en.json` and `uk.json`. Commits in English, imperative-descriptive like the history. Code matches the repo's comment style: short docstrings in plain words.
- Version `0.10.0` in `VERSION` and README badge at the end.

---

### Task 1: Device identity (uniq, bus, Bluetooth id)

**Files:**
- Modify: `backend/pvehomelab/inputs.py` (`parse_devices`, `units`)
- Modify: `backend/pvehomelab/demo.py` (`INPUT_DEVICES`: add `U: Uniq=` to the Keychron and a second BT device, a mouse)
- Test: `tests/test_input.py`

**Interfaces:**
- Produces: each unit `{id, name, kinds, evdev[{kind,path}], usb, in_vm, bus: "bt"|"usb"|"other"}`; BT id `bt:<mac>`.

- [ ] Step 1: tests — `test_bluetooth_is_known_by_its_address`: the demo Keychron (`Uniq=dc:2c:26:0a:11:01`) → id `bt:dc:2c:26:0a:11:01`, `bus == "bt"`, path `/dev/input/event9`; a second BT mouse `MX Anywhere 3` (`Bus=0005 Vendor=046d Product=b025 Uniq=E4:1A:2C:00:33:44`, `Handlers=mouse2 event12`) → `bt:e4:1a:2c:00:33:44`, `kinds == ["mouse"]`; two devices with the same vendor/product and different uniq are two rows. Update `test_devices_are_grouped_by_what_they_hang_off` (old key `0005:05ac:024f` → new BT id).
- [ ] Step 2: run, fail.
- [ ] Step 3: `parse_devices` adds `"uniq": d.get("uniq","").lower()`; `units()`:
  ```python
  mac = d["uniq"] if MACLIKE.match(d.get("uniq", "")) else ""
  key = parent or (f"bt:{mac}" if mac else f"{d['bus']}:{d['vendor']}:{d['product']}")
  bus = "usb" if parent else "bt" if mac or d["bus"] == "0005" else "other"
  ```
  with `MACLIKE = re.compile(r"^([0-9a-f]{2}:){5}[0-9a-f]{2}$")`.
- [ ] Step 4: `pytest tests/test_input.py` passes (adjust the seat test that greps `event9`).
- [ ] Step 5: commit "Bluetooth keyboards and mice known by their address".

### Task 2: The rules — `owners.wanted()` (pure)

**Files:** Create `backend/pvehomelab/owners.py`; Test `tests/test_owners.py`.

**Interfaces:**
- Produces: `wanted(dev_id, *, manual: dict, seat: dict, defaults: dict, running: set[int], in_vm: int|None) -> tuple[str|int, str]` returning `(owner, why)`; owner `"host"` or vmid; why in `"manual","seat","default","host","own"`.

Rules (in order): `in_vm` set → `("host","own")` meaning the registry leaves it alone (VM has it by config). Manual vmid running → manual. Manual `"host"` → `("host","manual")`. Seat vmid running → seat. Default vmid running → default. Else `("host","host")`.

- [ ] Step 1: tests (parametrized table of the rules above, including: manual to a stopped VM is ignored; manual host beats default).
- [ ] Step 2–4: implement, pass.
- [ ] Step 5: commit "Who should have a device: the rules".

### Task 3: `Owners` reconcile against QEMU

**Files:** Modify `owners.py`; Modify `demo.py` (`demo_monitor` already logs; make `object_del` remove the node from `GRABBED` by id map; keep a `QEMU_OBJECTS = {vmid: {oid: path}}`); Test `tests/test_owners.py`.

**Interfaces:**
- `class Owners(app)` with `state`, `manual`, `seat`, `lock`, `listeners`.
- `async def reconcile(units=None, running=None) -> bool` (changed?)
- `async def set_owner(dev_id, owner)`; `def vm_stopped(vmid)`; `def defaults() -> {id: vmid}` from `cfg["input"]["owners"]`.
- `def rows() -> list[dict]` `{id,name,kinds,bus,connected,owner,why,default}`.
- `subscribe()/unsubscribe(q)`; every change puts `{"type":"devices"}`.
- Object id: `"phl" + sha1(id)[:8] + str(n)` (n = evdev index of the unit; HMP ids must start with a letter, no colons).
- Keyboard given alone: `,repeat=on,grab-toggle=<hotkey>` (no `grab_all`); with seat group: `,grab_all=on,repeat=on,grab-toggle=<hotkey>`.
- Disconnected device: `object_del` its objects, keep `owner` in `state` with `connected: False`.

- [ ] Step 1: tests with a fake app (cfg dict, running set, units list) and `demo.QEMU_LOG`: default VM running → `object_add ... evdev=/dev/input/event12` to it; VM stops → `vm_stopped` + reconcile → nothing added, owner host; manual move 102→105 → `object_del` on 102 then `object_add` on 105; BT mouse disappears → `object_del`, reappears as `event13` → `object_add` with `event13` to the same VM; unit with `in_vm` never touched; `mode: off` → no commands.
- [ ] Step 2–4: implement, pass.
- [ ] Step 5: commit "Owners: put each device where it should be".

### Task 4: Seat through the registry; Both Ctrl per device

**Files:** Modify `inputs.py` (`Passer.give/take_back/_watch/forget`), `launch.py` (`give_back` → also `owners.vm_stopped`), `app.py` (create `app["owners"]` before `Passer`, start `owners.loop()` task: scan every 2 s, reconcile when `/proc` text or running set changes, running read every 4 s via `app["running"]()`).
- Test: existing `tests/test_input.py` must still pass unchanged except object ids; add `test_seat_leaves_devices_given_elsewhere` and `test_a_lone_keyboard_let_go_comes_home`.

**Interfaces:**
- `Owners.give_group(sid, vmid, ids) -> names`; `Owners.take_group(sid) -> vmid|None`; `Owners.group_keyboards(sid) -> paths`; `Owners.let_go(dev_id)` (records manual host).
- `Passer.give` picks units on the host (`owner == "host"` and not `in_vm`, filtered by `input.devices`), calls `give_group`, then gamepads as before; `self.given[vmid]` keeps `{"seat","devices","keyboards"}` (objects now owned by Owners).
- A watcher per given keyboard (lone ones) in Owners: not grabbed any more → `let_go`.

- [ ] Steps: failing tests → implement → full `pytest -q` → commit "The seat asks the owners; Both Ctrl gives back what it gave".

### Task 5: API + defaults setting

**Files:** Modify `settings.py` (`S("input.owners", "map", "launch", fields=(("vm", "vmid", True),))`), `config.py` defaults (`"owners": {}`), `app.py` routes, `FEATURE_ROUTES` (none: devices follow `input.mode`); Test `tests/test_devices_api.py`.

Routes:
- `GET /api/devices` → `{"mode", "hotkey", "devices": rows, "systems": [{vmid,name,running,can}]}` where `can` = user has `VM.Console` (checked per running VM via `req.app["pve"].can`).
- `POST /api/devices/{id}/owner {owner}` → 404 unknown, 409 off / VM not running / device `in_vm`, 403 without rights; returns rows.
- `PUT /api/devices/{id}/default {vm: vmid|null}` → `Sys.Modify`; `settings.change({"input.owners": new_map})`, `apply_settings(app, ["input.owners"])`, reconcile.
- `GET /api/devices/events` → SSE like `/api/seat/events`, data = rows payload.

- [ ] Steps: tests (rights with the demo's non-admin user — see `tests/test_security.py` for which demo user lacks rights), implement, pass, commit "Devices over the API: owner, default, live".

### Task 6: Phone page `/devices`

**Files:** Create `web/devices.html`, `web/core/devices.js`, `web/core/devices.css`; Modify `app.py` (route `GET /devices` → `devices.html`), i18n `set.devices.*`/`dev.*` keys.

Design: dark/light aware (base.css tokens), big touch targets, one card per device: kind icon (keyboard/mouse), name, BT badge, "asleep" when disconnected, owner as a horizontal segmented control: *Host* + running systems the user may use; a small "default: <VM>" line with *As by default*. Header: host name, live dot (SSE). Sign-in: if `/api/devices` answers 401, link to `/` to sign in (same cookie). Works at 375 px; no external JS.

- [ ] Steps: build → `python3 tools/check_web.py` → screenshot via the demo in the built-in browser at 375 px → commit "A page to move keyboards and mice from a phone".

### Task 7: Menu — Settings → Systems

**Files:** Modify `web/core/settings.js` `inputList()` + `bind()`: each row gets the owner segmented control (reuses `/api/devices`) and, for admins, a default VM `<select>`; keyboard/gamepad navigation via the existing `.seg` button pattern. Also a QR/link "Open on phone" to `/devices`.

- [ ] Steps: implement → `tools/ui_check.py --start-demo` → commit "Settings → Systems: who has each device".

### Task 8: Tools, docs, version

**Files:** `tools/input_probe.py --owners`; `README.md`, `README.uk.md` (section "Keyboards and mice for systems": pairing with `bluetoothctl`, defaults, the phone page, what works in the guest); `VERSION` 0.10.0; README badge.

- [ ] Steps: full `pytest -q`, `check_web.py`, `ui_check.py`, `bash -n` → commit "Release 0.10.0" → push branch, PR.

## Verification

`pytest -q` (uv venv 3.13), `python3 tools/check_web.py`, `python tools/ui_check.py --start-demo --no-sandbox`, demo page at 375 px in the browser; on the host as in the spec.
