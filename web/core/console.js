// Full-screen view of a guest inside the menu: a VM's display or a container's terminal
// (noVNC over the backend's websocket relay, with the user's own Proxmox ticket).
import RFB from '/vendor/novnc/core/rfb.js';
import { $, t } from './ui.js';

let rfb = null;
let shown = null;        // the VM on screen
let lent = null;         // the devices stream, while a VM is on screen

// With no mouse left to the host (given to a VM, its Bluetooth adapter given away whole, or asleep),
// the menu's own cursor stays frozen where it was: it goes, and the VM's own cursor (drawn into its
// picture) is the one to follow. A mouse still with the host moves it, so then it stays.
async function mouseIn(api) {
  try {
    const d = await api.get('/api/devices');
    // a keyboard's own pointer interface (many have one) is not a mouse anyone moves
    const hostHasOne = d.devices.some((x) => x.connected && x.kinds.includes('mouse') && !x.kinds.includes('keyboard') && x.owner === 'host');
    $('.scr-console').classList.toggle('lent', !!shown && !hostHasOne);
  } catch {}
}

function watchMouse(api) {
  stopWatching();
  if (!window.EventSource) return;
  lent = new EventSource('/api/devices/events');
  lent.onmessage = () => mouseIn(api);
}

// And whatever the list says: a cursor that has not moved for a while over the system is not the one
// in use. It goes, and comes back with the first move.
let idle = null;
function stillCursor() {
  const scr = $('.scr-console');
  scr.classList.remove('idle');
  clearTimeout(idle);
  if (shown) idle = setTimeout(() => scr.classList.add('idle'), 3000);
}

function stopWatching() {
  clearTimeout(idle);
  $('.scr-console')?.classList.remove('idle');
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
    const scr = $('.scr-console');
    scr.onpointermove = stillCursor;
    stillCursor();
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
