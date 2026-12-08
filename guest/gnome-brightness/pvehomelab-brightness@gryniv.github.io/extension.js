// The monitor's brightness, set by the Proxmox host over DDC/CI, as GNOME's own brightness:
// the Brightness slider in Quick Settings, the brightness keys and their on-screen level.
//
// A virtual machine has no backlight, so GNOME shows no slider. This gives GNOME's brightness
// manager a scale of its own (as it has for a laptop panel) and sends what the slider or the keys
// ask for to PVE Homelab (PUT /api/guest/brightness, with the VM's key). Changes made elsewhere
// (the menu, the monitor's buttons) are read back now and then, and when Quick Settings opens.
//
// Settings, written by install.sh: ~/.config/pve-homelab/brightness.json
//   {"url": "http://192.168.8.146:8900", "key": "<the key under brightness_keys on the host>"}

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {BrightnessScale} from 'resource:///org/gnome/shell/misc/brightnessManager.js';

const POLL_S = 30;
const STEPS = 20;

function readSettings() {
    const path = GLib.build_filenamev([GLib.get_user_config_dir(), 'pve-homelab', 'brightness.json']);
    const [, bytes] = GLib.file_get_contents(path);
    const s = JSON.parse(new TextDecoder().decode(bytes));
    if (!s.url || !s.key)
        throw new Error(`${path}: "url" and "key" expected`);
    return {url: s.url.replace(/\/+$/, ''), key: s.key};
}

export default class PveHomelabBrightness extends Extension {
    enable() {
        try {
            this._settings = readSettings();
        } catch (e) {
            console.warn(`PVE Homelab brightness: ${e.message}`);
            return;
        }
        this._session = new Soup.Session({timeout: 10});
        this._manager = Main.brightnessManager;
        this._max = 100;
        this._busy = false;
        this._next = null;
        this._fromHost = false;

        this._scale = new BrightnessScale('Brightness', 1.0, STEPS);
        this._scale.connectObject('notify::value', () => this._changed(), this);
        // GNOME drops its scale whenever the monitors change and none has a backlight: put ours back
        this._manager.connectObject('changed', () => this._install(), this);
        this._install();

        const qs = Main.panel.statusArea.quickSettings;
        qs.menu.connectObject('open-state-changed', (_m, open) => open && this._refresh(), this);

        this._refresh();
        this._poll = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, POLL_S, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        if (this._poll)
            GLib.source_remove(this._poll);
        this._poll = 0;
        Main.panel.statusArea.quickSettings?.menu.disconnectObject(this);
        this._manager?.disconnectObject(this);
        this._scale?.disconnectObject(this);
        if (this._manager && this._manager._globalScale === this._scale) {
            this._manager._globalScale = null;
            this._manager.emit('changed');
        }
        this._session?.abort();
        this._session = this._manager = this._scale = null;
    }

    _install() {
        const m = this._manager;
        if (m._globalScale || m.scales.length)   // a real backlight showed up: GNOME's own wins
            return;
        m._globalScale = this._scale;
        m.emit('changed');
    }

    _changed() {
        if (this._fromHost || this._manager?._globalScale !== this._scale)
            return;
        const level = this._scale.value;
        Main.osdWindowManager.showAll(Gio.Icon.new_for_string('display-brightness-symbolic'), null, level, -1);
        this._send(Math.round(level * this._max));
    }

    // One request at a time; while one is out only the latest value waits.
    async _send(value) {
        if (this._busy) {
            this._next = value;
            return;
        }
        this._busy = true;
        try {
            await this._call('PUT', {value});
        } catch (e) {
            console.warn(`PVE Homelab brightness: ${e.message}`);
        }
        this._busy = false;
        if (this._next !== null) {
            const v = this._next;
            this._next = null;
            this._send(v);
        }
    }

    async _refresh() {
        if (this._busy || !this._session)
            return;
        try {
            const d = await this._call('GET');
            if (this._busy || !this._scale)
                return;
            this._max = d.max || 100;
            const level = d.value / this._max;
            if (Math.abs(level - this._scale.value) > 0.001) {
                this._fromHost = true;
                this._scale.value = level;
                this._fromHost = false;
            }
        } catch (e) {
            console.debug(`PVE Homelab brightness: ${e.message}`);
        }
    }

    _call(method, body) {
        const msg = Soup.Message.new(method, `${this._settings.url}/api/guest/brightness`);
        msg.request_headers.append('Authorization', `Bearer ${this._settings.key}`);
        if (body)
            msg.set_request_body_from_bytes('application/json', new GLib.Bytes(new TextEncoder().encode(JSON.stringify(body))));
        return new Promise((resolve, reject) => {
            this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (s, res) => {
                try {
                    const bytes = s.send_and_read_finish(res);
                    const text = new TextDecoder().decode(bytes.get_data());
                    if (msg.get_status() !== Soup.Status.OK)
                        throw new Error(`${method} ${msg.get_status()}: ${text}`);
                    resolve(JSON.parse(text));
                } catch (e) {
                    reject(e);
                }
            });
        });
    }
}
