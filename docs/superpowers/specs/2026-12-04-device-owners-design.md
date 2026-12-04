# Devices: who has each keyboard and mouse (0.10.0)

## Goal

Every input device of the host (Bluetooth keyboards and mice first, USB too) has one owner at a time:
the host (the menu) or one running VM. The owner can be changed on the fly from a phone page and from
the menu on the host's monitor, without pairing again and without restarting the VM. A device may have
a default VM: while that VM runs, the device is there; otherwise it is on the host.

## Decisions

- **Through the host.** Bluetooth devices stay paired with the host's adapter. A VM gets their input as
  a QEMU `input-linux` object (evdev), the same path the seat of 0.9.0 uses. Switching is `object_del` on
  one VM and `object_add` on another: instant, nothing written to VM configs, gone with QEMU when the VM stops.
- **One registry of owners.** A new `Owners` is the only thing that adds or removes input objects.
  The seat becomes a client: it asks for the devices that are on the host now, as one group.
- **Out of scope:** pairing from the UI (pair once with `bluetoothctl` on the host: `pair`, `trust`,
  `connect`; README says how), a Bluetooth adapter passed into a VM, gamepads (stay as in 0.9.0: USB, seat only).

## Identity of a device

`parse_devices` keeps `uniq` (`U: Uniq=`). `units()` keys a device:

- Bluetooth (`bus` 0005, or `uniq` is a MAC and there is no USB parent): `bt:<mac lowercased>`.
  Its evdev path is `/dev/input/eventN` (BT has no by-id link) and is looked up again on every scan,
  because `eventN` changes after a reconnect.
- USB: as now (the USB parent, e.g. `1-3.2`; a receiver's keyboard and mouse are one row).
- Other: as now (`bus:vendor:product`).

Each unit gains `bus: "bt"|"usb"|"other"` and `connected` (present in `/proc/bus/input/devices` now).
Units seen before but gone now are kept by the registry as `connected: false` so the page still lists
a sleeping mouse with its owner.

## Ownership rules

For each device, the wanted owner is, in this order:

1. **Manual** (`why: manual`): set from the page or the menu. Holds while that VM runs; dropped when it stops.
   Manual `host` holds until the device's default VM next starts (so "give me my mouse back" sticks).
2. **Seat** (`why: seat`): given with a monitor by the seat of 0.9.0. Only devices on the host at that moment.
3. **Default** (`why: default`): `input.owners[id]`, while that VM runs.
4. **Host.**

A device only goes into a VM that is running and that does not already own it through its config
(`in_vm`, as now). Gamepads are not in the registry.

### Both Ctrl (`grab-toggle`)

- A seat group: as 0.9.0. Keyboards of the group get `grab_all=on`; when QEMU lets go, the whole group
  comes back to the host and the monitor to the menu.
- A device given alone (manual or default): its keyboard gets `grab-toggle` without `grab_all`. When QEMU
  lets it go, the registry records a manual `host` for it (rule 1) and takes the object out. A mouse given
  alone has no hotkey; it comes back from the page or the menu.

## Components

### `backend/pvehomelab/owners.py` (new)

```
class Owners:
    def __init__(self, app)
    state: {id: {"owner": "host"|vmid, "why": ..., "objects": [oid], "paths": [evdev], "group": sid|None,
                 "name", "kinds", "bus", "connected"}}
    manual: {id: "host"|vmid}
    def wanted(self, unit, running: set[int]) -> ("host"|vmid, why)     # pure, the rules above
    async def reconcile(self)                # scan, compare wanted with actual, object_del/object_add
    async def set_owner(self, id, owner)     # manual; then reconcile
    async def give_group(self, sid, vmid)    # the seat: devices on the host now -> one group
    async def take_group(self, sid)          # Both Ctrl / menu focus
    def vm_stopped(self, vmid)               # objects went with QEMU; drop manual entries for it
    def view(self, user) -> [rows for the API]
```

- Object ids: `phl-<first 8 hex of sha1(id)>-<n>` (stable per device, so a restart of the menu can
  `object_del` what it left behind; on start, `reconcile` deletes `phl-*` objects it does not know via `info qom-tree`/`qom-list /objects`).
- A device that disappeared (Bluetooth asleep): `object_del` (QEMU would hold a dead fd), keep its owner;
  when it reappears with a new `eventN`, `object_add` again for the same owner.
- One `asyncio.Lock` around every reconcile; changes are pushed as `{"type": "devices"}` on the seat SSE.

### Triggers

- A watcher task scanning `/proc/bus/input/devices` every 2 s (a string compare; reconcile only on change).
- VM start/stop: the existing launcher loop (`launch.py`, `adopt` every ~30 s, plus launch/stop from the
  menu right away) calls `reconcile()` / `vm_stopped()`.
- A watcher of grabs (as `Passer._watch`) for keyboards given out, per device or per group.

### `inputs.py` / `Passer`

`parse_devices` + `uniq`, `units()` identity as above. `Passer.give` / `take_back` / `forget` keep their
signatures for `launch.py` and call `Owners.give_group` / `take_group` / `vm_stopped`; gamepads stay in `Passer`.

### Settings

`input.owners: {<device id>: <vmid>}` in the `launch` group schema (`settings.py`), saved in the overlay
`/etc/pve-homelab/settings.yaml`. Needs `Sys.Modify`, like `input.devices`.

### API (`app.py`)

| Route | Who | What |
|---|---|---|
| `GET /api/devices` | any session | rows: id, name, kinds, bus, connected, owner, why, default, `can` (owners this user may pick) |
| `POST /api/devices/{id}/owner` `{owner: "host"\|vmid}` | `VM.Console` on the VM it leaves and the VM it goes to | manual owner |
| `PUT /api/devices/{id}/default` `{vmid\|null}` | `Sys.Modify` | default VM |

`input.mode: off` → 409 on POST, the page says it is off. Unknown device → 404; VM not running → 409.

### UI

- **Phone page** `web/devices/index.html` + `devices.js` (served by the menu like other pages, same sign-in):
  a list of devices (icon by kind, a Bluetooth mark, "asleep" when not connected), owner as a segmented
  choice *Host / VM name…* (only running VMs the user may use), a "default" mark, and *As by default*.
  Live through the SSE. Works at 375 px.
- **Menu on the host:** Settings → Systems, the input list grows the same owner choice and, for admins,
  the default VM. Keyboard and gamepad navigation as the rest of Settings.
- Strings `set.devices.*` in `web/i18n/en.json` and `uk.json`.

## Demo and tools

- `demo.py`: two Bluetooth devices with `uniq` (a keyboard and a mouse) beside the USB ones; `demo_monitor`
  records `object_add`/`object_del` so tests see which VM has what.
- `tools/input_probe.py --owners`: the registry now (id, owner, why, objects).

## Testing

- `tests/test_owners.py` (pure `wanted()` and reconcile against the demo monitor): default follows the VM's
  start and stop; manual beats default and is dropped on stop; manual host sticks until the default VM starts
  again; the seat takes only devices on the host and Both Ctrl returns only its group; a lone keyboard let go
  becomes manual host; a Bluetooth device disappearing → `object_del`, reappearing with a new `eventN` →
  `object_add` to the same owner; restart cleans unknown `phl-*` objects.
- `tests/test_input.py`: `uniq` → `bt:<mac>`, two identical BT mice are two rows.
- API: rights (`VM.Console` both ends, `Sys.Modify` for defaults), 404/409.
- `tools/check_web.py`, `tools/ui_check.py --start-demo` with the devices page at 375 px.
- On the host: pair a BT mouse; `input_probe.py --owners`; switch it into VM 102 and back from the phone;
  turn the mouse off and on (it returns to the same owner); stop 102 (it is on the host).

## Risks to check on the host first

- QEMU `input-linux` for a mouse alone (no keyboard with `grab_all`): it grabs at `object_add`; verify with
  `input_probe.py` before building the UI.
- Some BT mice reconnect with a short gap; the 2 s scan means up to ~2 s before input reaches the VM again.
