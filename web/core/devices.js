// The phone page for keyboards and mice: "Sit at" moves all of them at once, the panel below moves
// one at a time. Live through /api/devices/events; the same sign-in as the menu.
import { t, setLang, apply } from './i18n.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = (id) => `<svg class="i" aria-hidden="true"><use href="#d-${id}"/></svg>`;
const KIND = { keyboard: () => t('dev.kind_keyboard'), mouse: () => t('dev.kind_mouse'), both: () => t('dev.kind_both') };
const BUS = { bt: () => t('dev.bt'), usb: () => t('dev.usb'), other: () => '' };

let data = null;
let busy = '';          // what is moving now: "all:<owner>" or a device id
let lang = 'en';

async function call(method, path, body) {
  const r = await fetch(path, {
    method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Lang': lang },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(d.error || `Error ${r.status}`);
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
  toastTimer = setTimeout(() => (el.hidden = true), bad ? 5000 : 2200);
}

// ---------- what there is ----------
const vmName = (vmid) => data.systems.find((s) => s.vmid === vmid)?.name || String(vmid);
const where = (owner) => (owner === 'host' ? t('dev.host') : vmName(owner));
const movable = () => data.devices.filter((d) => d.why !== 'own');
// the places a device can be put: the host and the running systems this person may use
const places = () => [{ owner: 'host', name: t('dev.host'), can: true },
  ...data.systems.filter((s) => s.running).map((s) => ({ owner: s.vmid, name: s.name, can: s.can }))];
const mayLeave = (d) => d.owner === 'host' || data.systems.find((s) => s.vmid === d.owner)?.can;

function kindOf(d) {
  return d.kinds.includes('keyboard') && d.kinds.includes('mouse') ? 'both' : d.kinds.includes('keyboard') ? 'keyboard' : 'mouse';
}

// ---------- drawing ----------
function tiles() {
  const all = movable();
  return places().map((p) => {
    const here = all.filter((d) => d.owner === p.owner).length;
    const full = all.length && here === all.length;
    const sub = full ? t('dev.all_here') : here ? t('dev.here', { n: here }) : t('dev.none_here');
    const dis = !p.can || full || !!busy || !all.every(mayLeave);
    return `<button class="tile${full ? ' all' : ''}${busy === 'all:' + p.owner ? ' busy' : ''}" type="button"
        data-sit="${p.owner}" ${dis ? 'disabled' : ''} aria-pressed="${full}">
      ${icon(p.owner === 'host' ? 'host' : 'vm')}<span><b>${esc(p.name)}</b><small>${esc(sub)}</small></span></button>`;
  }).join('');
}

function row(d) {
  const ps = places();
  if (d.owner !== 'host' && !ps.some((p) => p.owner === d.owner)) ps.push({ owner: d.owner, name: vmName(d.owner), can: false });
  const meta = [KIND[kindOf(d)](), BUS[d.bus]?.() || ''].filter(Boolean).join(', ');
  const asleep = !d.connected;
  let sockets = '';
  let foot = '';
  if (d.why === 'own') {
    sockets = `<p class="own">${esc(t('dev.own', { vm: vmName(d.in_vm) }))}</p>`;
  } else {
    sockets = `<div class="sockets" role="radiogroup" aria-label="${esc(d.name)}">${ps.map((p) => {
      const on = d.owner === p.owner;
      const dis = !on && (!p.can || !mayLeave(d) || !!busy);
      return `<button class="sock${on ? ' on' : ''}${d.default === p.owner ? ' home' : ''}" type="button" role="radio"
          aria-checked="${on}" data-dev="${esc(d.id)}" data-to="${p.owner}" ${dis ? 'disabled' : ''}>
        <span class="led"></span>${esc(p.name)}</button>`;
    }).join('')}</div>`;
    const bits = [];
    if (asleep) bits.push(`<span>${esc(t('dev.asleep', { where: where(d.owner) }))}</span>`);
    if (data.admin) {
      bits.push(`<label>${esc(t('dev.default'))} <select data-default="${esc(d.id)}">
        <option value="">${esc(t('dev.default_none'))}</option>
        ${data.systems.map((s) => `<option value="${s.vmid}" ${d.default === s.vmid ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
      </select></label>`);
    } else if (d.default) {
      bits.push(`<span>${esc(t('dev.default_is', { vm: vmName(d.default) }))}</span>`);
    }
    if (d.why === 'manual' && d.default) bits.push(`<button class="link" type="button" data-reset="${esc(d.id)}">${esc(t('dev.as_default'))}</button>`);
    foot = bits.length ? `<div class="foot">${bits.join('')}</div>` : '';
  }
  return `<li class="row${asleep ? ' asleep' : ''}">
    <div class="head"><span class="kind">${icon(kindOf(d) === 'mouse' ? 'mouse' : 'keyboard')}</span>
      <span class="name"><b>${esc(d.name)}</b><small>${d.bus === 'bt' ? icon('bt') : ''}${esc(meta)}</small></span></div>
    ${sockets}${foot}</li>`;
}

function render() {
  if (!data) return;
  const note = $('#note');
  if (data.mode === 'off') {
    note.textContent = t('dev.off');
    note.hidden = false;
  } else {
    note.hidden = true;
  }
  $('#tiles').innerHTML = data.mode === 'off' ? '' : tiles();
  const kbs = data.devices.some((d) => d.kinds.includes('keyboard') && d.why !== 'own');
  $('#rows').innerHTML = data.devices.length
    ? data.devices.map(row).join('') + (kbs ? `<li class="row"><p class="own">${esc(t('dev.hotkey', { keys: t('launch.hotkey_' + data.hotkey) }))}</p></li>` : '')
    : `<li class="empty">${esc(t('dev.empty'))}</li>`;
}

// ---------- actions ----------
async function move(id, to) {
  data = await call('POST', `/api/devices/${encodeURIComponent(id)}/owner`, { owner: to });
}

async function act(fn, mark) {
  busy = mark;
  render();
  try {
    await fn();
  } catch (e) {
    toast(e.message, true);
    await load();
  } finally {
    busy = '';
    render();
  }
}

document.addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b || b.disabled || !data) return;
  if (b.dataset.sit) {
    const to = b.dataset.sit === 'host' ? 'host' : Number(b.dataset.sit);
    act(async () => {
      for (const d of movable().filter((x) => x.owner !== to)) await move(d.id, to);
      toast(t('dev.sat', { where: where(to) }));
    }, 'all:' + b.dataset.sit);
  } else if (b.dataset.dev) {
    const to = b.dataset.to === 'host' ? 'host' : Number(b.dataset.to);
    const d = data.devices.find((x) => x.id === b.dataset.dev);
    act(async () => { await move(d.id, to); toast(t('dev.moved', { name: d.name, where: where(to) })); }, d.id);
  } else if (b.dataset.reset) {
    const d = data.devices.find((x) => x.id === b.dataset.reset);
    const up = data.systems.find((s) => s.vmid === d.default)?.running;
    act(() => move(d.id, up ? d.default : 'host'), d.id);
  }
});

document.addEventListener('change', (ev) => {
  const sel = ev.target.closest('select[data-default]');
  if (!sel) return;
  act(async () => {
    data = await call('PUT', `/api/devices/${encodeURIComponent(sel.dataset.default)}/default`, { vm: sel.value ? Number(sel.value) : null });
  }, sel.dataset.default);
});

// ---------- loading and staying live ----------
async function load() {
  try {
    data = await call('GET', '/api/devices');
    render();
  } catch (e) {
    if (e.status === 401) {
      const note = $('#note');
      note.innerHTML = `${esc(t('dev.sign_in'))} <a href="/">${esc(t('dev.open_menu'))}</a>`;
      note.hidden = false;
      $('#tiles').innerHTML = '';
      $('#rows').innerHTML = '';
      return false;
    }
    toast(e.message, true);
  }
  return true;
}

function listen() {
  const es = new EventSource('/api/devices/events');
  es.onopen = () => $('#live').classList.add('on');
  es.onmessage = () => { if (!busy) load(); };
  es.onerror = () => $('#live').classList.remove('on');
}

(async () => {
  const want = new URLSearchParams(location.search).get('lang') || (navigator.language || 'en').slice(0, 2);
  await setLang(want);
  lang = document.documentElement.lang || 'en';
  document.title = t('dev.title');
  apply();
  if (await load()) listen();
})();
