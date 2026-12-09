// Full-screen view of a guest inside the menu: a VM's display or a container's terminal
// (noVNC over the backend's websocket relay, with the user's own Proxmox ticket).
import RFB from '/vendor/novnc/core/rfb.js';
import { $, t } from './ui.js';

let rfb = null;
let shown = null;        // the VM on screen
let lent = null;         // the devices stream, while a VM is on screen

// While this host's mouse is given to the VM on screen (the devices app, or the seat), the menu's own
// cursor stays frozen where it was: it goes, and the VM's own cursor (drawn into its picture) is the
// one to follow.
async function mouseIn(api) {
  try {
    const d = await api.get('/api/devices');
    const there = d.devices.some((x) => x.connected && x.kinds.includes('mouse') && x.owner === shown);
    $('.scr-console').classList.toggle('lent', there);
  } catch {}
}

function watchMouse(api) {
  stopWatching();
  if (!window.EventSource) return;
  lent = new EventSource('/api/devices/events');
  lent.onmessage = () => mouseIn(api);
}

function stopWatching() {
  if (lent) lent.close();
  lent = null;
  $('.scr-console')?.classList.remove('lent');
}

export async function open(api, vm, onClosed) {
  close();
  $('#consoleName').textContent = vm.name;
  $('#consoleState').textContent = t('console.connecting');
  const type = vm.type === 'lxc' ? 'lxc' : 'qemu';
  const { token, password } = await api.post(`/api/console/${vm.vmid}?type=${type}`);
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/console/ws/${token}`;
  rfb = new RFB($('#vnc'), url, { credentials: { password }, wsProtocols: ['binary'] });
  rfb.scaleViewport = true;
  rfb.resizeSession = true;
  rfb.background = '#000';
  rfb.addEventListener('connect', () => { $('#consoleState').textContent = ''; rfb.focus(); });
  if (type === 'qemu') {
    shown = vm.vmid;
    watchMouse(api);
  }
  rfb.addEventListener('disconnect', (e) => {
    const was = rfb;
    rfb = null;
    if (was) onClosed(t(e.detail.clean ? 'console.closed' : 'console.lost'));
  });
}

export function close() {
  shown = null;
  stopWatching();
  const r = rfb;
  rfb = null;
  if (r) r.disconnect();
  $('#vnc').innerHTML = '';
}

export const isOpen = () => !!rfb;
export const focus = () => rfb?.focus();
