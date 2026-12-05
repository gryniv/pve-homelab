// The devices app (devices.<domain>, or /devices on the menu's address): which system has each
// keyboard, mouse and USB device, the host's Bluetooth, and the system this browser runs in.
import { $, $$, esc, avatar, t } from '/core/ui.js';
import { setLang, apply } from '/core/i18n.js';

const ic = (id) => `<svg class="i" aria-hidden="true"><use href="#k-${id}"/></svg>`;
let data = null;
let busy = '';           // what is moving: a device id, "bt:<mac>", "scan" or "all"
let lang = 'en';

// ---------- talking to the backend ----------
async function call(method, path, body) {
  const r = await fetch(path, {
    method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Lang': lang },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(d.error || `HTTP ${r.status}`);
    e.status = r.status;
    throw e;
  }
  return d;
}

let toastTimer;
function toast(text, bad = false) {
  const el = $('#toast');
  el.textContent = text;
  el.className = 'toast' + (bad ? ' bad' : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), bad ? 6000 : 2200);
}

async function act(mark, fn) {
  busy = mark;
  render();
  try {
    const d = await fn();
    if (d && d.devices) data = d;
  } catch (e) {
    toast(e.message, true);
    await load();
  } finally {
    busy = '';
    render();
  }
}

// ---------- what there is ----------
const vm = (vmid) => data.systems.find((s) => s.vmid === vmid);
const vmName = (vmid) => vm(vmid)?.name || String(vmid);
const where = (owner) => (owner === 'host' ? t('dev.host') : vmName(owner));
// the columns: the host and the running systems
const cols = () => [{ owner: 'host', name: t('dev.host'), sub: data.node },
  ...data.systems.filter((s) => s.running).map((s) => ({ owner: s.vmid, name: s.name, sub: `vm ${s.vmid}`, s }))];
const speed = (mbit) => (mbit == null ? '' : mbit >= 1000 ? `${mbit / 1000}G` : `${mbit}M`);

function head() {
  const here = data.here?.vmid;
  return `<thead><tr><th class="dev"></th>${cols().map((c) => `<th class="col${c.owner === here ? ' here-col' : ''}">
    <b title="${esc(c.name)}">${esc(c.name)}</b><span class="mono">${esc(c.sub)}</span></th>`).join('')}</tr></thead>`;
}

function crosspoints(row, can, mark) {
  const here = data.here?.vmid;
  return cols().map((c) => {
    const on = row.owner === c.owner;
    const ok = c.owner === 'host' ? true : can(c.s);
    const leave = row.owner === 'host' || can(vm(row.owner));
    const dis = on || !ok || !leave || !!busy;
    return `<td class="x${c.owner === here ? ' here-col' : ''}"><button class="pt${on ? ' on' : ''}${row.default === c.owner ? ' dflt' : ''}${busy === row.id && !on ? ' busy' : ''}"
      type="button" data-${mark}="${esc(row.id)}" data-to="${c.owner}" ${dis ? 'disabled' : ''} aria-pressed="${on}"
      aria-label="${esc(row.name)}: ${esc(c.name)}"><i></i></button></td>`;
  }).join('');
}

function defaultPick(row, kind) {
  if (!data.admin) return row.default ? `<span class="dflt">${esc(t('dev.default_is', { vm: vmName(row.default) }))}</span>` : '';
  return `<label class="dflt">${esc(t('dv.default'))}<select data-default="${kind}" data-id="${esc(row.id)}">
    <option value="">—</option>${data.systems.map((s) => `<option value="${s.vmid}" ${row.default === s.vmid ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
  </select></label>`;
}

// ---------- keyboards and mice (shared through the host) ----------
function inputKind(d) { return d.kinds.includes('keyboard') ? 'keyboard' : 'mouse'; }

function inputRows() {
  const rows = data.devices;
  if (!rows.length) return `<p class="empty">${esc(t('dev.empty'))}</p>`;
  const can = (s) => s?.can;
  return `<table>${head()}<tbody>${rows.map((d) => {
    const meta = `${d.id}${d.kinds.length > 1 ? ' · ' + d.kinds.join('+') : ''}`;
    const tags = (d.bus === 'bt' ? `<span class="tag bt">${ic('bluetooth')}BT</span>` : '')
      + (!d.connected ? `<span class="tag">${esc(t('dv.asleep'))}</span>` : '');
    const left = `<td class="dev"><span class="nm">${ic(inputKind(d))}<b title="${esc(d.name)}">${esc(d.name)}</b></span>
      <span class="meta mono">${esc(meta)}</span>${tags}${d.why === 'own' ? '' : defaultPick(d, 'input')}</td>`;
    if (d.why === 'own') {
      return `<tr>${left}<td class="own" colspan="${cols().length}">${ic('lock')}${esc(t('dev.own', { vm: vmName(d.in_vm) }))}</td></tr>`;
    }
    return `<tr class="${d.connected ? '' : 'asleep'}">${left}${crosspoints(d, can, 'in')}</tr>`;
  }).join('')}</tbody></table>`;
}

// ---------- USB, whole ----------
function depth(row, all) {
  let n = 0;
  for (let p = row.parent; p && n < 4; p = all.find((r) => r.id === p)?.parent) n++;
  return Math.min(n, 2);
}

function usbRows() {
  const rows = data.usb || [];
  if (!rows.length) return `<p class="empty">${esc(t('dv.usb_none'))}</p>`;
  const can = (s) => s?.can_usb;
  // a hub first, then what hangs off it
  const ordered = [];
  const add = (parent) => rows.filter((r) => (r.parent || null) === parent).forEach((r) => { ordered.push(r); add(r.id); });
  add(null);
  rows.filter((r) => !ordered.includes(r)).forEach((r) => ordered.push(r));
  return `<table>${head()}<tbody>${ordered.map((d) => {
    const meta = [d.id, `${d.vid}:${d.pid}`, speed(d.speed), d.drivers.join(',')].filter(Boolean).join(' · ');
    const tags = (d.kind === 'bluetooth' ? `<span class="tag bt">${ic('bluetooth')}${esc(t('dv.bt_adapter'))}</span>` : '')
      + (d.inputs?.length && d.why !== 'own' ? `<span class="tag warn">${esc(t('dv.has_input'))}</span>` : '')
      + (!d.connected ? `<span class="tag">${esc(t('dv.unplugged'))}</span>` : '');
    const left = `<td class="dev"><span class="nm">${ic(d.kind)}<b title="${esc(d.maker ? d.maker + ' ' + d.name : d.name)}">${esc(d.name)}</b></span>
      <span class="meta mono" title="${esc(meta)}">${esc(meta)}</span>${tags}${d.hub || d.why === 'own' ? '' : defaultPick(d, 'usb')}</td>`;
    const cls = `depth${depth(d, rows)}${d.hub ? ' hub' : ''}${d.connected ? '' : ' asleep'}`;
    if (d.hub) return `<tr class="${cls}">${left}<td class="own" colspan="${cols().length}">${esc(t('dv.hub'))}</td></tr>`;
    if (d.why === 'own') {
      return `<tr class="${cls}">${left}<td class="own" colspan="${cols().length}">${ic('lock')}${esc(t('dev.own', { vm: vmName(d.in_vm) }))}</td></tr>`;
    }
    return `<tr class="${cls}">${left}${crosspoints(d, can, 'usb')}</tr>`;
  }).join('')}</tbody></table>`;
}

// ---------- Bluetooth ----------
function btIcon(icon) { return icon.startsWith('audio') ? 'audio' : icon.includes('keyboard') ? 'keyboard' : icon.includes('mouse') ? 'mouse' : 'bluetooth'; }

function btView() {
  const b = data.bt || {};
  if (!b.adapter) {
    const away = (data.usb || []).find((u) => u.kind === 'bluetooth' && u.owner !== 'host');
    $('#btSub').textContent = '';
    return `<p class="note">${esc(away ? t('dv.bt_away', { vm: vmName(away.owner) }) : t('dv.bt_none'))}</p>`;
  }
  const a = b.adapter;
  $('#btSub').textContent = t('dv.bt_sub');
  const admin = data.admin;
  const scan = busy === 'scan';
  const list = b.devices.length ? b.devices.map((d) => {
    const m = d.mac;
    const acts = !admin ? '' : (d.paired
      ? (d.connected ? `<button class="btn" type="button" data-bt="disconnect" data-mac="${m}">${esc(t('dv.disconnect'))}</button>`
        : `<button class="btn acc" type="button" data-bt="connect" data-mac="${m}">${esc(t('dv.connect'))}</button>`)
        + `<button class="btn" type="button" data-bt="remove" data-mac="${m}">${esc(t('dv.forget'))}</button>`
      : `<button class="btn acc" type="button" data-bt="pair" data-mac="${m}">${esc(t('dv.pair'))}</button>`);
    const bat = d.battery != null ? ` · <span class="bat"><s style="--b:${d.battery / 100}"></s>${d.battery}%</span>` : '';
    return `<li>${ic(btIcon(d.icon))}<span><span class="nm"><b>${esc(d.name)}</b></span>
      <span class="meta"><span class="dot${d.connected ? ' ok' : ''}"></span>${esc(t(d.connected ? 'dv.connected' : d.paired ? 'dv.paired' : 'dv.nearby'))}
      · <span class="mono">${esc(m)}</span>${bat}</span></span>
      <span class="acts">${busy === 'bt:' + m ? `<span class="btn busy">${ic('scan')}</span>` : acts}</span></li>`;
  }).join('') : `<li class="empty">${esc(t('dv.bt_empty'))}</li>`;
  return `<div class="adapter">${ic('bluetooth')}<span><b>${esc(a.name)}</b> <span class="mono">${esc(a.mac)}</span></span>
    <span class="st">${a.powered ? `<b>●</b> ${esc(t('dv.powered'))}` : esc(t('dv.off'))}</span><span class="sp"></span>
    ${admin ? `<button class="btn${scan ? ' busy' : ''}" type="button" id="btScan" ${busy ? 'disabled' : ''}>${ic('scan')}${esc(t(scan ? 'dv.scanning' : 'dv.scan'))}</button>` : ''}
    </div><ul class="btlist">${list}</ul>`;
}

// ---------- drawing ----------
function render() {
  if (!data) return;
  $('#node').textContent = data.node || 'pve';
  const here = $('#here');
  if (data.here) {
    here.hidden = false;
    here.innerHTML = `<span class="at">${esc(t('dv.you_are_in'))}</span><b>${esc(data.here.name)}</b>
      <button type="button" id="allHere" ${busy || !vm(data.here.vmid)?.can ? 'disabled' : ''}>${esc(t('dv.all_here'))}</button>`;
  } else here.hidden = true;
  const off = data.mode === 'off';
  $('#note').hidden = !off;
  if (off) $('#note').textContent = t('dev.off');
  $('#secInput').hidden = off;
  $('#mxInput').innerHTML = off ? '' : inputRows();
  $('#secUsb').hidden = false;
  $('#mxUsb').innerHTML = usbRows();
  $('#secBt').hidden = false;
  $('#bt').innerHTML = btView();
}

// ---------- actions ----------
const owner = (v) => (v === 'host' ? 'host' : Number(v));
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b || b.disabled) return;
  if (b.dataset.in) {
    const id = b.dataset.in;
    act(id, () => call('POST', `/api/devices/${encodeURIComponent(id)}/owner`, { owner: owner(b.dataset.to) }));
  } else if (b.dataset.usb) {
    const id = b.dataset.usb;
    act(id, () => call('POST', `/api/usb/${encodeURIComponent(id)}/owner`, { owner: owner(b.dataset.to) }));
  } else if (b.id === 'allHere') {
    const to = data.here.vmid;
    act('all', async () => {
      let d = data;
      for (const x of data.devices.filter((x) => x.why !== 'own' && x.owner !== to)) {
        d = await call('POST', `/api/devices/${encodeURIComponent(x.id)}/owner`, { owner: to });
      }
      toast(t('dev.sat', { where: where(to) }));
      return d;
    });
  } else if (b.id === 'btScan') {
    act('scan', () => call('POST', '/api/bt/scan'));
  } else if (b.dataset.bt) {
    const { bt, mac } = b.dataset;
    act('bt:' + mac, () => call('POST', `/api/bt/${mac}/${bt}`));
  }
});

document.addEventListener('change', (ev) => {
  const sel = ev.target.closest('select[data-default]');
  if (!sel) return;
  const path = sel.dataset.default === 'usb' ? 'usb' : 'devices';
  act(sel.dataset.id, () => call('PUT', `/api/${path}/${encodeURIComponent(sel.dataset.id)}/default`,
    { vm: sel.value ? Number(sel.value) : null }));
});

// ---------- signing in (this site keeps its own cookie) ----------
let tfa = null;
let picked = '';

async function showLogin(msg = '') {
  for (const id of ['secInput', 'secUsb', 'secBt']) $('#' + id).hidden = true;
  $('#login').hidden = false;
  const err = $('#loginErr');
  err.hidden = !msg;
  err.textContent = msg;
  let users = [];
  try { users = (await call('GET', '/api/public')).users || []; } catch {}
  $('#people').innerHTML = users.map((u, i) => {
    const a = avatar(u, i);
    return `<button class="person" type="button" data-user="${esc(u.id)}" aria-pressed="false">
      <span class="av" style="background:${a.bg}">${a.inner.includes('<svg') ? `<svg viewBox="0 0 24 24"><use href="#k-lock"/></svg>` : a.inner}</span>
      <span>${esc(u.name || u.id)}</span></button>`;
  }).join('');
  $$('.person').forEach((p) => (p.onclick = () => {
    picked = p.dataset.user;
    $$('.person').forEach((x) => x.setAttribute('aria-pressed', String(x === p)));
    $('#user').value = picked;
    $('#pw').focus();
  }));
  $('#user').hidden = users.length > 0 && !!picked;
  (users.length ? $('.person') : $('#user')).focus();
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#loginErr');
  err.hidden = true;
  try {
    if (tfa) {
      await call('POST', '/api/login/tfa', { id: tfa.id, kind: $('#tfaKind').value, code: $('#tfaCode').value });
    } else {
      const user = picked || $('#user').value.trim();
      const r = await call('POST', '/api/login', { user, password: $('#pw').value });
      $('#pw').value = '';
      if (r.tfa) {
        tfa = r.tfa;
        $('#tfaKind').innerHTML = tfa.methods.map((m) => `<option value="${m}">${esc(t('login.tfa_' + m))}</option>`).join('');
        $('#tfaBox').hidden = false;
        $('#tfaCode').focus();
        return;
      }
    }
    tfa = null;
    $('#tfaBox').hidden = true;
    $('#login').hidden = true;
    if (await load()) listen();
  } catch (x) {
    err.textContent = x.message;
    err.hidden = false;
    if ([404, 410].includes(x.status)) { tfa = null; $('#tfaBox').hidden = true; }
  }
});

// ---------- loading and staying live ----------
async function load() {
  try {
    data = await call('GET', '/api/devices');
    render();
    return true;
  } catch (e) {
    if (e.status === 401) { showLogin(); return false; }
    toast(e.message, true);
    return false;
  }
}

let es = null;
function listen() {
  if (es) return;
  es = new EventSource('/api/devices/events');
  es.onopen = () => $('#live').classList.add('on');
  es.onmessage = () => { if (!busy) load(); };
  es.onerror = () => $('#live').classList.remove('on');
}

(async () => {
  const want = new URLSearchParams(location.search).get('lang') || (navigator.language || 'en').slice(0, 2);
  await setLang(want);
  lang = document.documentElement.lang || 'en';
  document.title = t('dv.title');
  apply();
  if (await load()) listen();
})();
