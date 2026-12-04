// Per-user settings panel. Every change is applied live and saved to the user's file.
// Sign-in screen settings for the whole host live in the "login" section (admins only).

import * as W from './widgets.js';
import * as BG from './backgrounds.js';
import * as F from './fonts.js';
import { arrange, moved } from './order.js';
import { current as currentLang } from './i18n.js';
import { label as updLabel, check as updCheck } from './updates.js';
import { $, $$, icon, esc, AVATARS, toast, confirmBox, keepFocus, t } from './ui.js';
import * as SYS from './system.js';

const ZONES = {
  login: { title: 'set.layout.zone_login', sub: 'set.layout.zone_login_sub' },
  side: { title: 'set.layout.zone_side', sub: 'set.layout.zone_side_sub' },
};

const SECTIONS = [
  ['look', 'i-palette', 'set.s.look'], ['ui', 'i-chip', 'set.s.ui'], ['login', 'i-lock', 'set.s.login'], ['dash', 'i-layout', 'set.s.dash'],
  ['systems', 'i-monitor', 'set.s.systems'], ['weather', 'i-cloud', 'set.s.weather'], ['system', 'i-gear', 'set.s.system', 'admin'],
  ['about', 'i-info', 'set.s.about'],
];
const sections = () => SECTIONS.filter(([, , , who]) => who !== 'admin' || app.isAdmin());
// Settings → Look: a grid of designs (grid); one opens like a folder with everything it is worn
// with (design: the current one); My designs installs and removes them (mine).
const LOOK_AT = ['grid', 'design', 'mine'];

let copyPlan = null;   // Settings → About: a settings copy chosen to put back, and what it would change
let app, current = 'look', lookAt = 'grid', updAsked = false, saveTimer, loginCfg = null, loginTimer, openW = '', stopPreview = null, logs = null, myDesigns = null, myWidgets = null;

const sw = (id, on) => `<span class="sw"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}><i></i></span>`;
const tgl = (id, on, title, sub = '') => `<label class="tgl"><span>${esc(t(title))}${sub ? `<small>${esc(t(sub))}</small>` : ''}</span>${sw(id, on)}</label>`;
const seg = (id, val, opts) => `<div class="seg" id="${id}">${opts.map(([v, label]) => `<button type="button" data-v="${v}" aria-pressed="${v === val}">${esc(label)}</button>`).join('')}</div>`;
const lead = (key, vars) => `<p class="lead">${esc(t(key, vars))}</p>`;
const grp = (title, body) => `<div class="grp"><div class="gl">${esc(t(title))}</div>${body}</div>`;
const pick = (item, lang) => (item && typeof item === 'object' ? item[lang] || item.en || Object.values(item)[0] : item) || '';

function save(changes, { relayout = false } = {}) {
  const p = app.prefs();
  Object.assign(p, changes);
  app.applyPrefs({ relayout });
  clearTimeout(saveTimer);
  $('#savedNote') && ($('#savedNote').textContent = t('set.saving'));
  saveTimer = setTimeout(async () => {
    try {
      await app.api.put('/api/prefs', p);
      $('#savedNote') && ($('#savedNote').textContent = t('set.saved'));
    } catch (e) { $('#savedNote') && ($('#savedNote').textContent = t('set.save_failed')); toast(e.message, true); }
  }, 400);
}

function saveLogin(changes) {
  Object.assign(loginCfg.settings, changes);
  app.setLoginSettings(loginCfg.settings);
  clearTimeout(loginTimer);
  loginTimer = setTimeout(async () => {
    try { app.setLoginSettings(await app.api.put('/api/login-settings', loginCfg.settings)); $('#savedNote').textContent = t('set.saved'); }
    catch (e) { $('#savedNote') && ($('#savedNote').textContent = t('set.save_failed')); toast(e.message, true); }
  }, 400);
}

// Sort mode + a reorderable list with visibility switches (web services, systems).
function orderEditor(kind, list, p, hidden, label) {
  const mode = p.sort?.[kind] || 'manual';
  const rows = arrange(kind, list, p);
  const key = (x) => (kind === 'systems' ? String(x.vmid) : x.key);
  return `<div class="grp"><div class="gl">${t('set.sort')}</div>
      ${seg(`sort-${kind}`, mode, [['manual', t('set.sort_manual')], ['name', t('set.sort_name')], ['status', t('set.sort_status')]])}
      <p class="lead" style="margin:.7em 0 0">${esc(t('set.order_hint'))}</p></div>
    <div class="olist">${rows.map((x, i) => `<div class="orow">${label(x)}
      <button type="button" data-omv="${kind}|${esc(key(x))}|-1" ${i === 0 || mode !== 'manual' ? 'disabled' : ''} title="${t('set.layout.up')}">${icon('i-up')}</button>
      <button type="button" data-omv="${kind}|${esc(key(x))}|1" ${i === rows.length - 1 || mode !== 'manual' ? 'disabled' : ''} title="${t('set.layout.down')}">${icon('i-down')}</button>
      <span class="sw" title="${esc(t('set.visible'))}"><input type="checkbox" data-vis="${kind}|${esc(key(x))}" ${hidden.includes(key(x)) ? '' : 'checked'} aria-label="${esc(t('set.visible'))}"><i></i></span>
    </div>`).join('')}</div>`;
}

// One option of a widget as a form field (types are described in core/widgets.js).
function optField(w, o, val) {
  const id = `${w.id}|${o.key}`;
  const lbl = esc(w.t(o.label));
  const hint = o.hint ? `<small>${esc(w.t(o.hint))}</small>` : '';
  const ph = o.placeholder ? ` placeholder="${esc(w.t(o.placeholder))}"` : '';
  const choices = typeof o.choices === 'function' ? o.choices(app, currentLang()) : o.choices || [];
  switch (o.type) {
    case 'toggle':
      return `<label class="tgl"><span>${lbl}${hint}</span><span class="sw"><input type="checkbox" data-wo="${esc(id)}" ${val ? 'checked' : ''}><i></i></span></label>`;
    case 'select':
      return `<div class="fld">${lbl}<select data-wo="${esc(id)}">${choices.map(([v, k]) => `<option value="${esc(v)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(w.t(k))}</option>`).join('')}</select>${hint}</div>`;
    case 'checks':
      return `<div class="fld">${lbl}<div class="checks">${choices.map(([v, k]) => `<label><input type="checkbox" data-wochk="${esc(id)}|${esc(v)}" ${(val || []).includes(v) ? 'checked' : ''}> ${esc(w.t(k))}</label>`).join('')}</div>${hint}</div>`;
    case 'number':
      return `<div class="fld">${lbl}<input type="number" data-wo="${esc(id)}" value="${esc(val)}" ${o.min != null ? `min="${o.min}"` : ''} ${o.max != null ? `max="${o.max}"` : ''}>${hint}</div>`;
    case 'list': case 'textarea':
      return `<div class="fld">${lbl}<textarea rows="4" data-wo="${esc(id)}"${ph}>${esc(val ?? '')}</textarea>${hint}</div>`;
    default:
      return `<div class="fld">${lbl}<input type="${o.type === 'date' ? 'date' : 'text'}" data-wo="${esc(id)}" value="${esc(val ?? '')}"${ph}>${hint}</div>`;
  }
}

// The options form of one widget in a zone, next to a live preview of it.
function widgetPanel(p, z, id) {
  const w = W.all()[id];
  const stored = p.widget_opts?.[id] || {};
  const form = w.options.length
    ? w.options.map((o) => optField(w, o, stored[o.key] ?? o.default)).join('')
    : `<p class="mute" style="font-size:.85em">${t('set.w.none')}</p>`;
  return `<div class="wcfg"><div class="wform">${form}</div>
    <div class="wprevbox"><div class="gl">${t('set.w.preview')}</div><div class="wprev" data-wprev="${z}|${id}"></div></div></div>`;
}

// A widget zone editor (login screen, dashboard side column).
function zone(p, z) {
  const ids = p.layout[z] || [];
  const reg = W.all();
  const avail = W.allowed(z).filter((w) => !ids.includes(w.id));
  return `<div class="zbox"><div class="zt">${icon(z === 'login' ? 'i-lock' : 'i-layout')}${t(ZONES[z].title)}</div><div class="zs">${t(ZONES[z].sub)}</div>
    ${ids.map((id, i) => `<div class="wrow${openW === `${z}|${id}` ? ' open' : ''}"><span class="grip">⋮⋮</span><span class="nm">${esc(reg[id]?.title || id)}</span>
      <button type="button" class="wgear" data-wcfg="${z}|${id}" aria-expanded="${openW === `${z}|${id}`}" title="${t('set.w.configure')}">${icon('i-gear')}</button>
      <button type="button" data-mv="${z}|${i}|-1" ${i === 0 ? 'disabled' : ''} title="${t('set.layout.up')}">${icon('i-up')}</button>
      <button type="button" data-mv="${z}|${i}|1" ${i === ids.length - 1 ? 'disabled' : ''} title="${t('set.layout.down')}">${icon('i-down')}</button>
      <button type="button" data-rm="${z}|${i}" title="${t('set.layout.remove')}">${icon('i-x')}</button></div>
      ${openW === `${z}|${id}` && reg[id] ? widgetPanel(p, z, id) : ''}`).join('') || `<div class="mute" style="font-size:.85em;padding:.4em 0">${t('set.layout.empty')}</div>`}
    <div class="addw"><select id="add-${z}" aria-label="${esc(t(ZONES[z].title))}">${avail.length ? avail.map((w) => `<option value="${w.id}">${esc(w.title)}</option>`).join('') : `<option value="">${t('set.layout.all_added')}</option>`}</select>
    <button class="btn" type="button" data-add="${z}" ${avail.length ? '' : 'disabled'}>${icon('i-plus')}${t('set.layout.add')}</button></div></div>`;
}

/* ---------------- look: tiles are mini monitors (backgrounds.js) ---------------- */
const lookOf = (p, over = {}) => {
  const look = { skin: p.skin || 'dusk', bg: p.background || 'scene', clock: p.clock || 'digital', fonts: p.fonts || {}, ...over };
  return { ...look, opts: optsOf(p, look.skin) };
};
// A theme's own settings as this person chose them, the defaults for the rest (the page does the same).
function optsOf(p, skin) {
  const chosen = p.theme_opts?.[skin] || {};
  return Object.fromEntries((themeOf(skin)?.options || []).map((o) => [o.key, o.values.includes(chosen[o.key]) ? chosen[o.key] : o.default]));
}
const monitor = (look) => BG.mini(look, F.css(look.fonts));
const tile = (attr, sel, look, name, sub = '') => `
  <button type="button" class="skin${sel ? ' sel' : ''}" ${attr}>${monitor(look)}
    <span>${esc(name)}${sub ? `<small>${esc(sub)}</small>` : ''}</span></button>`;

// A theme may name the background and clock that go with it (@background, @clock in its header);
// with them it is worn with its own fonts. A theme that names nothing is the live scene and the
// digital clock.
const themeOf = (id) => app.pub().themes.find((th) => th.id === (id || 'dusk'));
const known = (list, id) => !!id && app.pub()[list].some((d) => d.id === id);
const fontOk = (id) => (id && F.all().some((m) => m.id === id) ? id : '');
function designedLook(th) {
  return { background: known('backgrounds', th?.background) ? th.background : 'scene',
    clock: known('clocks', th?.clock) ? th.clock : 'digital', fonts: { ui: '', display: '' } };
}
const wornNow = (p) => ({ background: p.background || 'scene', clock: p.clock || 'digital',
  fonts: { ui: p.fonts?.ui || '', display: p.fonts?.display || '' } });

// Each design is a folder of its own: putting one on brings what it was last worn with
// (prefs.looks), else what it was designed with; what a design named but is gone stays as designed.
function themeChanges(p, id) {
  const look = designedLook(themeOf(id));
  const was = p.looks?.[id] || {};
  if (known('backgrounds', was.background)) look.background = was.background;
  if (known('clocks', was.clock)) look.clock = was.clock;
  if (was.fonts) look.fonts = { ui: fontOk(was.fonts.ui), display: fontOk(was.fonts.display) };
  return { skin: id, ...look };
}
// What the tile of a design shows: the current look for the one worn, what it would bring for the rest.
function lookFor(p, id) {
  if (id === (p.skin || 'dusk')) return lookOf(p);
  const ch = themeChanges(p, id);
  return { skin: id, bg: ch.background, clock: ch.clock, fonts: ch.fonts, opts: optsOf(p, id) };
}
// Putting another design on keeps how the current one was worn, for coming back to it.
function putOn(p, id) {
  const cur = p.skin || 'dusk';
  if (id === cur) return;
  const looks = { ...(p.looks || {}), [cur]: wornNow(p) };
  save({ ...themeChanges({ ...p, looks }, id), looks });
}
// "As designed": the design's own background, clock, fonts and settings again.
function resetDesign(p) {
  const id = p.skin || 'dusk';
  const looks = { ...(p.looks || {}) };
  const opts = { ...(p.theme_opts || {}) };
  delete looks[id];
  delete opts[id];
  save({ ...designedLook(themeOf(id)), looks, theme_opts: opts });
}

// The design's own settings (@option lines) as segmented buttons.
function themeOptions(p, lang) {
  const th = themeOf(p.skin);
  if (!th?.options?.length) return '';
  const mine = p.theme_opts?.[th.id] || {};
  return grp('set.look.theme_opts', (th.options || []).map((o) => `<div class="topt"><span>${esc(pick(o.label, lang) || o.key)}</span>${seg(`to-${o.key}`,
    o.values.includes(mine[o.key]) ? mine[o.key] : o.default,
    o.values.map((v, i) => [v, (o.names?.[lang] || o.names?.en || [])[i] || v]))}</div>`).join(''));
}

const backBtn = (label) => `<button class="chipbtn" type="button" id="lookBack">${icon('i-arrow', 'i lkback')}${esc(t(label))}</button>`;
const hoverHint = () => `<p class="lead hint">${icon('i-monitor')}${esc(t('set.look.hover'))}</p>`;

const lookViews = {
  // Every design as a folder tile, and My designs as the last one.
  grid(p, lang) {
    const admin = app.isAdmin();
    const tiles = app.pub().themes.map((th) => `
      <button type="button" class="skin lkfold${(p.skin || 'dusk') === th.id ? ' sel' : ''}" data-skinpick="${th.id}">${monitor(lookFor(p, th.id))}
        <span>${esc(pick(th.name, lang))}<small>${esc(pick(th.desc, lang))}</small></span>
        <i class="lkopen" aria-hidden="true">${icon('i-chev')}</i></button>`).join('');
    const mine = `<button type="button" class="skin lkmine" data-lookmine data-needs="my_designs"><span class="mon"><span class="lkplus">${icon(admin ? 'i-plus' : 'i-box')}</span></span>
        <span>${esc(t('set.designs.title'))}<small>${esc(t(admin ? 'set.look.mine_sub' : 'set.look.mine_sub_view'))}</small></span></button>`;
    return `${hoverHint()}${grp('set.look.designs', `<div class="skins looks">${tiles}${mine}</div>`)}`;
  },
  // Inside one design: its own settings, then the background, the clock and the fonts it is worn with.
  design(p, lang) {
    const th = themeOf(p.skin) || {};
    const by = (named) => (named ? t('set.look.by_design') : '');
    const bgs = (g, title) => grp(title, `<div class="skins looks">${BG.byGroup(g).map((b) =>
      tile(`data-bgk="${b.id}"`, (p.background || 'scene') === b.id, lookOf(p, { bg: b.id }), BG.nameOf(b, lang), by(th.background === b.id))).join('')}</div>`);
    const f = p.fonts || {};
    const fonts = (slot) => `<div class="fonts">
      <button type="button" class="ftile${!f[slot] ? ' sel' : ''}" data-font="${slot}|"><span class="fs">Aa Бб 12:34</span><span class="fn">${t('set.look.font_theme')}</span></button>
      ${F.all().map((m) => `<button type="button" class="ftile${f[slot] === m.id ? ' sel' : ''}" data-font="${slot}|${m.id}">
        <span class="fs" style="font-family:${esc(m.family)}">Aa Бб 12:34</span><span class="fn">${esc(pick(m.name, lang))}</span></button>`).join('')}</div>`;
    return `<div class="lkhead">${backBtn('set.look.all')}
        <div class="lkname"><b>${esc(pick(th.name, lang) || p.skin)}</b>${th.desc ? `<small>${esc(pick(th.desc, lang))}</small>` : ''}</div>
        <button class="chipbtn" type="button" id="lookReset" title="${esc(t('set.look.reset_sub'))}">${icon('i-refresh')}${esc(t('set.look.reset'))}</button></div>
      ${hoverHint()}${themeOptions(p, lang)}
      ${bgs('scape', 'set.look.bg_scapes')}${bgs('flat', 'set.look.bg_simple')}
      ${grp('set.look.clock', `<div class="skins looks">${app.pub().clocks.map((c) =>
        tile(`data-clk="${c.id}"`, (p.clock || 'digital') === c.id, lookOf(p, { clock: c.id }), pick(c.name, lang), by(th.clock === c.id) || pick(c.desc, lang))).join('')}</div>`)}
      ${grp('set.look.font_display', fonts('display'))}${grp('set.look.font_ui', fonts('ui'))}`;
  },
};

// Your own designs (Settings → Look → My designs): what is installed, install more, remove.
const PART_LABEL = { backgrounds: 'set.look.with_bg', clocks: 'set.look.with_clock' };
const KIND_LABEL = { themes: 'set.look.tab_theme', backgrounds: 'set.look.tab_bg', fonts: 'set.look.tab_fonts', clocks: 'set.look.tab_clock', widgets: 'set.designs.kind_widgets' };
lookViews.mine = (_p, lang) => `<div class="lkhead">${backBtn('set.look.all')}</div><div id="lookMine">${myDesignsView(lang)}</div>`;
function myDesignsView(lang) {
  if (!myDesigns) {
    myDesigns = { pending: true };
    app.api.get('/api/designs').then((r) => { myDesigns = r; render(); })
      .catch((e) => { myDesigns = { error: e.message }; render(); });
  }
  const admin = app.isAdmin();
  const install = admin
    ? `<div class="dinstall"><button class="btn" type="button" id="designPick">${icon('i-plus')}<span>${esc(t('set.designs.install'))}</span></button>
        <input id="designFiles" type="file" multiple accept=".css,.js,.zip" hidden>
        <span class="mute">${esc(t('set.designs.install_hint'))}</span></div>`
    : `<p class="mute">${esc(t('set.designs.admin_only'))}</p>`;
  let list = '<p class="mute">…</p>';
  if (myDesigns.error) list = `<p class="bad">${esc(myDesigns.error)}</p>`;
  else if (!myDesigns.pending) {
    // A theme with the background and clock of yours it brings is one row, removed as one (a pack).
    const rows = myDesigns.mine.filter((d) => !d.part_of);
    const parts = (d) => (d.parts || []).map((x) => t(PART_LABEL[x.kind], { name: pick(x.name, lang) }));
    list = rows.length ? `<ul class="mylist">${rows.map((d) => `<li${d.parts ? ' class="pack"' : ''}>
        <span class="nm">${esc(pick(d.name, lang))}<small class="mute">${[t(KIND_LABEL[d.kind] || d.kind), ...parts(d)].map(esc).join(' + ')} · ${esc(d.id)}${d.replaces ? ` · ${esc(t('set.designs.replaces'))}` : ''}${d.worn ? ` · <b class="acc-text">${esc(t('set.designs.worn', { n: d.worn }))}</b>` : ''}</small></span>
        ${admin ? `<button class="chipbtn" type="button" data-rmdesign="${esc(d.kind)}|${esc(d.id)}|${esc(pick(d.name, lang))}|${d.parts ? 1 : ''}|${d.worn || 0}|${esc(parts(d).join(', '))}">${icon('i-x')}${esc(t('set.designs.remove'))}</button>` : ''}</li>`).join('')}</ul>`
      : `<p class="mute">${esc(t('set.designs.none'))}</p>`;
  }
  return grp('set.designs.title', `${lead('set.designs.lead', { folder: myDesigns.folder || '/etc/pve-homelab/designs' })}${install}${list}`);
}

// Your own widgets (Settings → Dashboard → My widgets). A widget is code that runs in the menu with
// the signed-in person's rights, so installing one is for admins.
function widgetsMine() {
  if (!myWidgets) {
    myWidgets = { pending: true };
    app.api.get('/api/widgets').then((r) => { myWidgets = r; render(); })
      .catch((e) => { myWidgets = { error: e.message }; render(); });
  }
  const admin = app.isAdmin();
  const install = admin
    ? `<div class="dinstall"><button class="btn" type="button" id="widgetPick">${icon('i-plus')}<span>${esc(t('set.mywidgets.install'))}</span></button>
        <input id="widgetFiles" type="file" multiple accept=".js,.css,.json,.zip" hidden>
        <span class="mute">${esc(t('set.mywidgets.install_hint'))}</span></div>
      <p class="mute wwarn">${icon('i-info')}${esc(t('set.mywidgets.warn'))}</p>`
    : `<p class="mute">${esc(t('set.mywidgets.admin_only'))}</p>`;
  let list = '<p class="mute">…</p>';
  if (myWidgets.error) list = `<p class="bad">${esc(myWidgets.error)}</p>`;
  else if (!myWidgets.pending) {
    const reg = W.all();
    list = myWidgets.mine.length ? `<ul class="mylist" id="myWidgets">${myWidgets.mine.map((w) => {
      const name = reg[w.id]?.title || w.id;
      const notes = reg[w.id] ? [w.look && t('set.mywidgets.with_look'), w.languages?.length && w.languages.join(', ')] : [t('set.mywidgets.broken')];
      return `<li><span class="nm">${esc(name)}<small class="mute">${[w.id, ...notes].filter(Boolean).map(esc).join(' · ')}</small></span>
        ${admin ? `<button class="chipbtn" type="button" data-rmwidget="${esc(w.id)}|${esc(name)}">${icon('i-x')}${esc(t('set.designs.remove'))}</button>` : ''}</li>`;
    }).join('')}</ul>`
      : `<p class="mute">${esc(t('set.mywidgets.none'))}</p>`;
  }
  return `<h4 class="subh">${t('set.mywidgets.title')}</h4>${lead('set.mywidgets.lead', { folder: myWidgets.folder || '/etc/pve-homelab/widgets' })}${install}${list}`;
}

// After installing or removing, the page reloads (new stylesheets and lists) and comes back here.
function reloadHere(where = 'look:mine') {
  try { sessionStorage.setItem('pvehomelab.reopen', where); } catch {}
  setTimeout(() => location.reload(), 900);
}

// Error journal (Settings → About): backend warnings and the screens' own errors.
function journal() {
  if (!logs) {
    logs = { pending: true };
    app.api.get('/api/logs').then((r) => { logs = r; render(); })
      .catch((e) => { logs = { denied: e.status === 403 || e.status === 401, error: e.message }; render(); });
  }
  if (logs.pending) return grp('log.title', '<p class="mute">…</p>');
  if (logs.denied) return '';
  if (logs.error) return grp('log.title', `<p class="bad">${esc(logs.error)}</p>`);
  const fmt = new Intl.DateTimeFormat(currentLang(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const src = (x) => (x.startsWith('client') ? t('log.src_client', { kind: x.split(':')[1] || '' }) : t('log.src_server'));
  const rows = logs.entries.map((e) => `<details class="lrow ${e.level}">
      <summary><span class="lt">${esc(fmt.format(new Date(e.last * 1000)))}</span><span class="ls">${esc(src(e.source))}</span>
        <span class="lm">${esc(e.msg)}</span>${e.count > 1 ? `<span class="lc">×${e.count}</span>` : ''}</summary>
      <div class="ld">${[e.seat && `${t('log.seat')}: ${esc(e.seat)}`, e.user && `${t('log.user')}: ${esc(e.user)}`, e.where && esc(e.where),
        e.count > 1 && t('log.first', { t: fmt.format(new Date(e.time * 1000)) })].filter(Boolean).join(' · ')}</div>
      ${e.detail ? `<pre>${esc(e.detail)}</pre>` : ''}</details>`).join('');
  return grp('log.title', `<p class="lead" style="margin-top:0">${esc(t('log.lead', { file: logs.file }))}</p>
    <div class="lbar"><button class="chipbtn" type="button" id="logRefresh">${icon('i-refresh')}${t('log.refresh')}</button>
      ${logs.can_clear && logs.entries.length ? `<button class="chipbtn" type="button" id="logClear">${icon('i-x')}${t('log.clear')}</button>` : ''}
      <span class="mute">${t('log.count', { n: logs.entries.length })}</span></div>
    <div class="llist">${rows || `<p class="ok" style="margin:.4em 0">${t('log.empty')}</p>`}</div>`);
}

const UI_SCALES = [30, 40, 50, 60, 70, 80, 90, 100, 110, 125, 140, 160];
const UI_TOASTS = [2, 3, 5, 8];

const views = {
  system: () => SYS.view(),
  ui(p) {
    const u = p.ui;
    const now = new Date();
    const sample = { long: now.toLocaleDateString(currentLang(), { weekday: 'long', day: 'numeric', month: 'long' }),
      short: now.toLocaleDateString(currentLang(), { day: 'numeric', month: 'short', year: 'numeric' }), iso: now.toLocaleDateString('sv-SE') };
    return `<h3>${t('set.s.ui')}</h3>${lead('set.ui.lead')}
      ${grp('set.ui.size', seg('uiScale', String(u.scale), UI_SCALES.map((n) => [String(n), `${n}%`])))}
      ${grp('set.ui.feel', tgl('uiCalm', u.motion === 'calm', 'set.ui.calm', 'set.ui.calm_sub')
        + tgl('uiConfirm', u.confirm, 'set.ui.confirm', 'set.ui.confirm_sub'))}
      ${grp('set.ui.time', `<div class="grp2">${seg('uiClock', u.clock, [['24', t('set.ui.h24')], ['12', t('set.ui.h12')]])}</div>
        <div class="grp2" style="margin-top:.6em">${seg('uiDate', u.date, ['long', 'short', 'iso'].map((k) => [k, sample[k]]))}</div>`)}
      ${grp('set.ui.sections', tgl('uiSecSystems', u.sections.systems, 'set.ui.sec_systems')
        + tgl('uiSecWeb', u.sections.web, 'set.ui.sec_web') + tgl('uiSecGuests', u.sections.guests, 'set.ui.sec_guests'))}
      ${grp('set.ui.toasts', seg('uiToast', String(u.toast_sec), UI_TOASTS.map((n) => [String(n), t('set.ui.sec_n', { n })])))}`;
  },
  look(p) {
    const lang = currentLang();
    if (lookAt === 'design') F.all().forEach((m) => F.load(m.id));
    return `<h3>${t('set.s.look')}</h3>
      ${lookAt === 'grid' ? `<div class="lookbar">${lead('set.look.lead')}<span class="sp"></span>${seg('langSeg', lang, app.pub().languages.map((l) => [l.code, l.name]))}</div>` : ''}
      ${lookViews[lookAt](p, lang)}`;
  },
  login(p) {
    const L = loginCfg?.settings;
    const host = !loginCfg || loginCfg.pending ? `<p class="mute">…</p>` : !loginCfg.can_edit ? `<p class="lead">${esc(t('set.login.admin_only'))}</p>` : `
      <div class="fld" style="max-width:30em">${t('set.login.title')}<input id="lTitle" value="${esc(L.title)}" placeholder="${esc(t('set.login.title_ph'))}" maxlength="80"></div>
      <div class="grp"><div class="gl">${t('set.login.avatars')}</div>${seg('lAv', L.avatars, [['large', t('set.login.av_large')], ['small', t('set.login.av_small')]])}</div>
      ${tgl('lRemember', L.remember_last, 'set.login.remember', 'set.login.remember_sub')}
      ${tgl('lOther', L.other_user, 'set.login.other', 'set.login.other_sub')}
      ${tgl('lDate', L.date, 'set.login.date')}
      ${tgl('lHost', L.hostline, 'set.login.hostline')}`;
    return `<h3>${t('set.s.login')}</h3>${lead('set.login.lead')}
      ${grp('set.login.me', `${tgl('pShow', p.show_on_login, 'set.account.show', 'set.account.show_sub')}
        <div class="gl" style="margin-top:1em">${t('set.account.avatar')}</div>
        <div class="avpick">${AVATARS.map((a, i) => `<button type="button" style="background:${a}" aria-pressed="${p.avatar === i}" data-av="${i}" title="${esc(t('set.account.color', { n: i + 1 }))}"></button>`).join('')}</div>`)}
      <div class="zones one">${zone(p, 'login')}</div>
      ${grp('set.login.host', host)}`;
  },
  dash(p) {
    return `<h3>${t('set.s.dash')}</h3>${lead('set.dash.lead')}
      <div class="zones one">${zone(p, 'side')}</div>
      ${app.nodeUpdatesAllowed() ? grp('set.dash.top', tgl('pPveUpd', p.top?.pve_updates !== false, 'set.dash.pve_updates', 'set.dash.pve_updates_sub')) : ''}
      <div data-needs="my_widgets">${widgetsMine()}</div>
      <h4 class="subh">${t('set.dash.services')}</h4>${lead('set.services.lead')}
      ${orderEditor('services', app.services(), p, p.hidden_services,
        (x) => `<img src="/icons/${esc(x.icon || x.key)}.svg" alt="" onerror="this.style.visibility='hidden'"><span class="nm">${esc(x.name)}<small>${esc(x.host)}</small></span>`)}`;
  },
  systems(p) {
    return `<h3>${t('set.s.systems')}</h3>${lead('set.systems.lead', { tag: '«' + (app.pub().systems_tag || 'seat') + '»' })}
      ${grp('set.systems.launch', `${seg('gpuSeg', p.launch.gpu, [['auto', t('set.launch.gpu_auto')], ['igpu', t('set.launch.gpu_igpu')]])}
        <p class="lead" style="margin:.6em 0 0">${esc(t('set.launch.lead'))}</p>${tgl('pAsk', p.launch.ask, 'set.launch.ask', 'set.launch.ask_sub')}`)}
      ${app.pub().input?.mode !== 'off' && !app.pub().seat.remote ? grp('set.input.title', `${tgl('pInput', p.launch.pass_input, 'set.input.pass', 'set.input.pass_sub')}${inputList()}`) : ''}
      ${app.pub().input?.mode !== 'off' && app.pub().seat.remote ? grp('dev.title', `<a class="btn ghost" href="/devices">${icon('i-ext')}${esc(t('dev.phone'))}</a>`) : ''}
      ${orderEditor('systems', app.systems(), p, (p.hidden_systems || []).map(String),
        (x) => `<span class="nm">${esc(x.name)}<small>VM ${x.vmid} · ${esc(t(x.status === 'running' ? 'guest.running' : 'guest.stopped'))}</small></span>`)}`;
  },
  weather(p) {
    const cfg = app.pub().weather;
    return `<h3>${t('set.s.weather')}</h3>${lead('set.weather.lead', { city: cfg.city })}
      <form id="wxForm" class="wxform"><div class="fld">${t('set.weather.city')}<input id="wxCity" value="${esc(p.weather.city)}" placeholder="${esc(cfg.city)}"></div>
      <div class="fld">${t('set.weather.units')}<select id="wxUnits"><option value="">${t('set.weather.units_default')}</option><option value="c" ${p.weather.units === 'c' ? 'selected' : ''}>°C, m/s</option><option value="f" ${p.weather.units === 'f' ? 'selected' : ''}>°F, mph</option></select></div>
      <button class="btn" type="submit">${t('set.weather.save')}</button></form>
      ${grp('set.weather.behaviour', `${tgl('pWx', p.weather_react, 'set.look.wx', 'set.look.wx_sub')}${tgl('pSky', p.sky_by_time, 'set.look.sky', 'set.look.sky_sub')}`)}
      ${grp('set.weather.saver', `<p class="lead" style="margin-top:0">${esc(t('set.saver.lead', { n: app.pub().saver_after_min }))}</p>
        ${tgl('pFx', p.saver.fx, 'set.saver.fx', 'set.saver.fx_sub')}${tgl('pClock', p.saver.clock, 'set.saver.clock')}
        <div style="margin-top:1em"><button class="btn" type="button" id="showSaver">${icon('i-moon')}${t('set.saver.show')}</button></div>`)}`;
  },
  about() {
    const a = app.about(), pub = app.pub(), u = app.updateStatus();
    // the update status comes 2.5 s after signing in: an admin who is here sooner gets it now, once
    if (!u && app.isAdmin() && pub.app.repo && !updAsked) {
      updAsked = true;
      updCheck().then(() => { if (current === 'about') render(); });
    }
    const row = (k, v) => `<div class="kv"><span class="mute">${esc(t(k))}</span><b>${v}</b></div>`;
    const repo = a.repo || (pub.app.repo ? `https://github.com/${pub.app.repo}` : '');
    return `<h3>${esc(a.name || 'PVE Homelab')}</h3>${lead('about.lead')}
      <div class="grp about-box">
        ${row('about.version', `v${esc(pub.app.version)}${u?.available ? ` · <span class="acc-text">${esc(t('about.update_new', { v: updLabel(u) }))}</span>` : u?.enabled ? ` · ${esc(t('about.update_ok'))}` : ''}${app.isAdmin() && (u ? u.enabled : !!pub.app.repo)
          ? ` · <button class="lnk" type="button" id="updCheck" data-needs="app_updates">${icon('i-refresh')}<span>${esc(t('about.update_check'))}</span></button>` : ''}`)}
        ${a.author ? row('about.author', a.author_url ? `<a href="${esc(a.author_url)}" target="_blank" rel="noopener">${esc(a.author)}</a>` : esc(a.author)) : ''}
        ${row('about.repo', repo ? `<a href="${esc(repo)}" target="_blank" rel="noopener">${esc(repo.replace(/^https?:\/\//, ''))}</a>` : esc(t('about.none')))}
        ${row('about.license', esc(a.license || t('about.none')))}
        ${row('about.host', `Proxmox VE ${esc(pub.version)} · ${esc(pub.node)}`)}
      </div>
      ${app.isAdmin() && u?.enabled && u.channel === 'release' ? grp('about.updates', tgl('pAutoUpd', !!u.auto, 'about.auto', 'about.auto_sub')) : ''}
      ${app.isAdmin() ? grp('copy.title', copyView()) : ''}
      <div class="grp"><div class="gl">${t('about.credits')}</div>
        <div class="mute credits">noVNC (MPL-2.0) · Meteocons, Bas Milius (MIT) · dashboard-icons, homarr-labs · Open-Meteo · Google Fonts (OFL) · cage · Chromium</div></div>
      <div class="aboutbtns"><button class="btn ghost" type="button" id="showHelp">${icon('i-info')}${t('help.title')}</button>
        ${pub.feedback ? `<button class="btn ghost" type="button" id="writeAuthor">${icon('i-note')}${t('fb.button')}</button>` : ''}</div>
      <div style="margin-top:1.6em">${journal()}</div>`;
  },
};

// The keyboards, mice and gamepads of this host: which go with the monitor, which a VM has of its own,
// and who has each keyboard and mouse now (the host or a running system), switched right here.
let inputs = null;
let devs = null;
function inputList() {
  if (!inputs) {
    inputs = { pending: true };
    Promise.all([app.api.get('/api/input'), app.api.get('/api/devices').catch(() => null)])
      .then(([r, d]) => { inputs = r; devs = d; if (current === 'systems') render(); })
      .catch(() => { inputs = { units: [] }; });
    return `<p class="mute">…</p>`;
  }
  if (inputs.pending) return `<p class="mute">…</p>`;
  const admin = app.isAdmin();
  const kinds = (u) => u.kinds.map((k) => t('set.input.kind_' + k)).join(' + ');
  const rowOf = (id) => devs?.devices.find((d) => d.id === id);
  const places = devs ? [{ owner: 'host', name: t('dev.host'), can: true },
    ...devs.systems.filter((s) => s.running).map((s) => ({ owner: s.vmid, name: s.name, can: s.can }))] : [];
  const owner = (u) => {
    const d = rowOf(u.id);
    if (!d || d.why === 'own' || devs.mode === 'off') return '';
    return `<div class="seg devseg">${places.map((p) => `<button type="button" data-devown="${esc(u.id)}" data-to="${p.owner}"
      aria-pressed="${d.owner === p.owner}" ${!p.can && d.owner !== p.owner ? 'disabled' : ''}>${esc(p.name)}</button>`).join('')}</div>`;
  };
  return `<ul class="inlist">${inputs.units.map((u) => `<li>
      <span class="nm">${esc(u.name)}<small>${esc(kinds(u))} · <code>${esc(u.id)}</code>${u.usb ? '' : ` · ${esc(t('set.input.no_usb'))}`}</small>${owner(u)}</span>
      ${u.in_vm ? `<span class="pill dim">${esc(t('set.input.in_vm', { vm: u.in_vm }))}</span>`
        : admin ? `<span class="sw"><input type="checkbox" data-inunit="${esc(u.id)}" ${u.chosen ? 'checked' : ''} aria-label="${esc(u.name)}"><i></i></span>`
        : `<span class="pill ${u.chosen ? 'here' : 'dim'}">${esc(t(u.chosen ? 'set.input.goes' : 'set.input.stays'))}</span>`}</li>`).join('')}</ul>
    <p class="lead hint">${icon('i-info')}${esc(t('set.input.hint', { keys: t('launch.hotkey_' + (inputs.hotkey || 'ctrl-ctrl')) }))}</p>
    ${devs ? `<p class="lead hint">${icon('i-ext')}${esc(t('dev.phone_kiosk'))}</p>` : ''}`;
}

// A copy of the menu's settings: download one, or choose one and put back the parts you tick.
const COPY_PARTS = ['users', 'looks', 'host', 'config'];
function copyView() {
  if (!copyPlan) {
    return `<p class="lead">${esc(t('copy.lead'))}</p><div class="aboutbtns">
      <a class="btn ghost" id="copyGet" href="/api/backup/export" download>${icon('i-dl')}${esc(t('copy.download'))}</a>
      <label class="btn ghost" for="copyFile">${icon('i-refresh')}${esc(t('copy.restore'))}</label>
      <input type="file" id="copyFile" accept=".tar.gz,.tgz,application/gzip" hidden></div>`;
  }
  const m = copyPlan.manifest || {};
  const when = m.created ? new Date(m.created * 1000).toLocaleString(currentLang()) : '';
  const rows = COPY_PARTS.filter((k) => copyPlan.parts[k]).map((k) => {
    const n = copyPlan.parts[k];
    const on = k !== 'config' || !copyPlan.other_node;
    return `<label class="tgl"><span>${esc(t('copy.part_' + k))}<small>${esc(t('copy.counts', { n: n.new, c: n.changed, s: n.same }))}</small></span>
      <span class="sw"><input type="checkbox" data-copy-part="${k}" ${on ? 'checked' : ''}><i></i></span></label>`;
  }).join('');
  return `<p class="lead">${esc(t('copy.from', { node: m.node || '?', when, v: m.version || '?' }))}</p>
    ${copyPlan.other_node ? `<p class="lead hint">${icon('i-info')}${esc(t('copy.other_node'))}</p>` : ''}
    ${rows || `<p class="mute">${esc(t('copy.empty'))}</p>`}
    <div class="aboutbtns"><button class="btn" type="button" id="copyApply">${esc(t('copy.apply'))}</button>
      <button class="btn ghost" type="button" id="copyCancel">${esc(t('copy.cancel'))}</button></div>`;
}

function bindCopy() {
  const get = $('#copyGet');
  if (get) get.href = '/api/backup/export?seat=' + encodeURIComponent(app.pub().seat.id);
  const file = $('#copyFile');
  if (file) {
    file.onchange = async () => {
      const f = file.files[0];
      if (!f) return;
      const fd = new FormData();
      fd.append('file', f, f.name);
      try { copyPlan = await app.api.post('/api/backup/inspect', fd); } catch (e) { toast(e.message, true); }
      render();
    };
  }
  $('#copyCancel') && ($('#copyCancel').onclick = () => { copyPlan = null; render(); });
  $('#copyApply') && ($('#copyApply').onclick = async () => {
    const parts = $$('[data-copy-part]').filter((c) => c.checked).map((c) => c.dataset.copyPart);
    if (!parts.length) return;
    const ok = await confirmBox(t('copy.confirm'), t('copy.confirm_text', { parts: parts.map((k) => t('copy.part_' + k)).join(', ') }), t('copy.apply'));
    if (!ok) return;
    try {
      const r = await app.api.post('/api/backup/apply', { token: copyPlan.token, parts });
      copyPlan = null;
      toast(t('copy.done', { n: r.written, snap: r.snapshot }));
      if (r.restart) toast(t('copy.restart'));
      setTimeout(() => location.reload(), 1800);
    } catch (e) { copyPlan = null; toast(e.message, true); render(); }
  });
}

// The previous or next section (a gamepad's shoulder buttons).
export function step(dir) {
  const list = sections();
  const i = list.findIndex(([id]) => id === current);
  current = list[(i + dir + list.length) % list.length][0];
  render();
  $(`[data-sp="${current}"]`)?.focus();
}

function bind(p) {
  const box = $('#settingsBox');
  if (current === 'about' && app.isAdmin()) bindCopy();
  if (current === 'system') SYS.bind(app, render);
  const setUi = (ch) => save({ ui: { ...p.ui, ...ch } });
  const segBind = (id, fn) => $$(`#${id} button`).forEach((b) => (b.onclick = () => { fn(b.dataset.v); render(); }));
  const chk = (id, fn) => { const el = $('#' + id); if (el) el.onchange = () => fn(el.checked); };
  // keyboard and mouse for systems
  chk('pInput', (on) => save({ launch: { ...p.launch, pass_input: on } }));
  $$('[data-devown]').forEach((b) => (b.onclick = async () => {
    const to = b.dataset.to === 'host' ? 'host' : Number(b.dataset.to);
    try {
      devs = await app.api.post(`/api/devices/${encodeURIComponent(b.dataset.devown)}/owner`, { owner: to });
      render();
    } catch (e) { toast(e.message, true); }
  }));
  $$('[data-inunit]').forEach((c) => (c.onchange = async () => {
    const all = $$('[data-inunit]');
    const picked = all.filter((x) => x.checked).map((x) => x.dataset.inunit);
    try {
      await app.api.put('/api/system/settings', { set: { 'input.devices': picked.length === all.length ? [] : picked } });
      inputs = null;
      render();
    } catch (e) { toast(e.message, true); }
  }));
  // interface
  segBind('uiScale', (v) => setUi({ scale: Number(v) }));
  segBind('uiClock', (v) => setUi({ clock: v }));
  segBind('uiDate', (v) => setUi({ date: v }));
  segBind('uiToast', (v) => setUi({ toast_sec: Number(v) }));
  chk('uiCalm', (on) => setUi({ motion: on ? 'calm' : 'full' }));
  chk('uiConfirm', (on) => setUi({ confirm: on }));
  chk('uiSecSystems', (on) => setUi({ sections: { ...p.ui.sections, systems: on } }));
  chk('uiSecWeb', (on) => setUi({ sections: { ...p.ui.sections, web: on } }));
  chk('uiSecGuests', (on) => setUi({ sections: { ...p.ui.sections, guests: on } }));
  // look
  segBind('langSeg', (v) => { save({ lang: v }); app.useLang(v); });
  $$('[data-skinpick]', box).forEach((b) => (b.onclick = () => { putOn(p, b.dataset.skinpick); lookGo('design'); }));
  $$('[data-lookmine]', box).forEach((b) => (b.onclick = () => { myDesigns = null; lookGo('mine'); }));
  $('#lookBack') && ($('#lookBack').onclick = () => lookGo('grid'));
  $('#lookReset') && ($('#lookReset').onclick = () => { resetDesign(p); render(); });
  const th = themeOf(p.skin);
  (th?.options || []).forEach((o) => segBind(`to-${o.key}`, (v) => {
    save({ theme_opts: { ...(p.theme_opts || {}), [th.id]: { ...(p.theme_opts?.[th.id] || {}), [o.key]: v } } });
  }));
  $$('[data-bgk]', box).forEach((b) => (b.onclick = () => { save({ background: b.dataset.bgk }); render(); }));
  $$('[data-clk]', box).forEach((b) => (b.onclick = () => { save({ clock: b.dataset.clk }); render(); }));
  $$('[data-font]', box).forEach((b) => (b.onclick = () => {
    const [slot, id] = b.dataset.font.split('|');
    save({ fonts: { ...(p.fonts || {}), [slot]: id } }); render();
  }));
  BG.hydrate(box, app.locale());
  // login
  chk('pShow', (v) => save({ show_on_login: v }));
  $$('[data-av]').forEach((b) => (b.onclick = () => { save({ avatar: +b.dataset.av }); render(); }));
  segBind('lAv', (v) => saveLogin({ avatars: v }));
  chk('lRemember', (v) => saveLogin({ remember_last: v }));
  chk('lOther', (v) => saveLogin({ other_user: v }));
  chk('lDate', (v) => saveLogin({ date: v }));
  chk('lHost', (v) => saveLogin({ hostline: v }));
  $('#lTitle') && ($('#lTitle').oninput = (e) => saveLogin({ title: e.target.value.trim() }));
  // dash / systems
  segBind('gpuSeg', (v) => save({ launch: { ...p.launch, gpu: v } }));
  chk('pAsk', (v) => save({ launch: { ...p.launch, ask: v } }));
  for (const kind of ['services', 'systems']) segBind(`sort-${kind}`, (v) => save({ sort: { ...(p.sort || {}), [kind]: v } }));
  $$('[data-omv]').forEach((b) => (b.onclick = async () => {
    const [kind, key, d] = b.dataset.omv.split('|');
    const list = kind === 'systems' ? app.systems() : app.services();
    await app.saveOrder(kind, moved(kind, list, p, key, { delta: +d }));
    render();
  }));
  $$('[data-vis]').forEach((c) => (c.onchange = () => {
    const [kind, key] = c.dataset.vis.split('|');
    const field = kind === 'systems' ? 'hidden_systems' : 'hidden_services';
    const cur = (p[field] || []).map(String);
    save({ [field]: c.checked ? cur.filter((x) => x !== key) : [...cur, key] });
  }));
  // weather & saver
  chk('pWx', (v) => save({ weather_react: v }));
  chk('pSky', (v) => save({ sky_by_time: v }));
  chk('pFx', (v) => save({ saver: { ...p.saver, fx: v } }));
  chk('pClock', (v) => save({ saver: { ...p.saver, clock: v } }));
  chk('pPveUpd', (v) => save({ top: { ...p.top, pve_updates: v } }));
  $('#showSaver') && ($('#showSaver').onclick = () => app.go('saver'));
  $('#wxForm') && ($('#wxForm').onsubmit = async (e) => {
    e.preventDefault();
    save({ weather: { city: $('#wxCity').value.trim(), units: $('#wxUnits').value } });
    try { await app.weather(true); toast(t('set.weather.updated')); app.applyPrefs({ relayout: true }); } catch (err) { toast(err.message, true); }
  });
  $('#showHelp') && ($('#showHelp').onclick = () => app.showHelp());
  $('#updCheck') && ($('#updCheck').onclick = async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    b.querySelector('span').textContent = t('about.update_checking');
    try {
      const u = await app.checkUpdate();
      toast(u.available ? t('upd.remind', { v: updLabel(u) }) : u.error ? u.error : t('about.update_none'), !!u.error);
    } catch (err) { toast(err.message, true); }
    render();
  });
  // installing new releases by night (the pve-homelab-update timer), for admins
  chk('pAutoUpd', async (v) => {
    try {
      await app.api.put('/api/update/auto', { auto: v });
      const u = app.updateStatus();
      if (u) u.auto = v;
      toast(t(v ? 'about.auto_on' : 'about.auto_off'));
    } catch (err) { toast(err.message, true); render(); }
  });
  $('#writeAuthor') && ($('#writeAuthor').onclick = (e) => app.showFeedback(e.currentTarget));
  // my designs
  $('#designPick') && ($('#designPick').onclick = () => $('#designFiles').click());
  $('#designFiles') && ($('#designFiles').onchange = async (e) => {
    const files = [...e.target.files];
    if (!files.length) return;
    const form = new FormData();
    files.forEach((f) => form.append('file', f, f.name));
    try {
      const r = await app.api.post('/api/designs', form);
      toast(t('set.designs.installed', { list: r.installed.map((d) => d.id).join(', ') }));
      reloadHere();
    } catch (err) { toast(err.message, true); e.target.value = ''; }
  });
  $$('[data-rmdesign]').forEach((b) => (b.onclick = async () => {
    const [kind, id, name, pack, worn, ...rest] = b.dataset.rmdesign.split('|');
    const list = rest.join('|');
    const text = [pack && t('set.designs.confirm_pack', { list }), +worn && t('set.designs.confirm_worn', { n: +worn }),
      t('set.designs.confirm_text')].filter(Boolean).join(' ');
    if (!(await confirmBox(t('set.designs.confirm_remove', { name }), text, t('set.designs.remove')))) return;
    try { await app.api.del(`/api/designs/${kind}/${id}${pack ? '?pack=1' : ''}`); toast(t('set.designs.removed', { name })); reloadHere(); }
    catch (err) { toast(err.message, true); }
  }));
  // my widgets
  $('#widgetPick') && ($('#widgetPick').onclick = () => $('#widgetFiles').click());
  $('#widgetFiles') && ($('#widgetFiles').onchange = async (e) => {
    const files = [...e.target.files];
    if (!files.length) return;
    const form = new FormData();
    files.forEach((f) => form.append('file', f, f.name));
    try {
      const r = await app.api.post('/api/widgets', form);
      toast(t('set.designs.installed', { list: r.installed.map((w) => w.id).join(', ') }));
      reloadHere('dash');
    } catch (err) { toast(err.message, true); e.target.value = ''; }
  });
  $$('[data-rmwidget]').forEach((b) => (b.onclick = async () => {
    const [id, name] = b.dataset.rmwidget.split('|');
    if (!(await confirmBox(t('set.designs.confirm_remove', { name }), t('set.mywidgets.confirm_text'), t('set.designs.remove')))) return;
    try { await app.api.del(`/api/widgets/${id}`); toast(t('set.designs.removed', { name })); reloadHere('dash'); }
    catch (err) { toast(err.message, true); }
  }));
  $('#logRefresh') && ($('#logRefresh').onclick = () => { logs = null; render(); });
  $('#logClear') && ($('#logClear').onclick = async () => {
    if (!(await confirmBox(t('log.clear_q'), t('log.clear_text'), t('log.clear')))) return;
    try { await app.api.del('/api/logs'); logs = null; render(); } catch (e) { toast(e.message, true); }
  });
  // widget zones
  $$('[data-wcfg]', box).forEach((b) => (b.onclick = () => { openW = openW === b.dataset.wcfg ? '' : b.dataset.wcfg; render(); }));
  const setOpt = (id, key, v) => {
    const all = { ...(p.widget_opts || {}) };
    all[id] = { ...(all[id] || {}), [key]: v };
    save({ widget_opts: all }, { relayout: true });
    preview();
  };
  $$('[data-wo]', box).forEach((el) => (el.onchange = () => {
    const [id, key] = el.dataset.wo.split('|');
    setOpt(id, key, el.type === 'checkbox' ? el.checked : el.type === 'number' ? +el.value : el.value);
  }));
  $$('[data-wochk]', box).forEach((el) => (el.onchange = () => {
    const [id, key] = el.dataset.wochk.split('|');
    setOpt(id, key, $$(`[data-wochk^="${id}|${key}|"]`, box).filter((c) => c.checked).map((c) => c.dataset.wochk.split('|')[2]));
  }));
  const preview = () => {
    stopPreview?.();
    stopPreview = null;
    const el = $('[data-wprev]', box);
    if (!el) return;
    const [z, id] = el.dataset.wprev.split('|');
    const inner = document.createElement('div');
    el.replaceChildren(inner);
    stopPreview = W.mount(inner, id, z, { app, opts: p.widget_opts });
  };
  preview();
  const lay = () => JSON.parse(JSON.stringify(p.layout));
  $$('[data-mv]').forEach((b) => (b.onclick = () => {
    const [z, i, d] = b.dataset.mv.split('|'); const L = lay(); const a = L[z]; const j = +i + +d;
    [a[i], a[j]] = [a[j], a[i]]; save({ layout: L }, { relayout: true }); render();
  }));
  $$('[data-rm]').forEach((b) => (b.onclick = () => {
    const [z, i] = b.dataset.rm.split('|'); const L = lay(); L[z].splice(+i, 1); save({ layout: L }, { relayout: true }); render();
  }));
  $$('[data-add]').forEach((b) => (b.onclick = () => {
    const z = b.dataset.add, v = $('#add-' + z).value;
    if (v) { const L = lay(); (L[z] ||= []).push(v); save({ layout: L }, { relayout: true }); render(); }
  }));
}

export function render() {
  keepFocus($('#settingsBox'), draw);
}

// Into a design, into My designs or back to the grid: from the top, with the way back focused.
// A tile is focused back only for the keyboard: focusing one also starts its preview.
function lookGo(where) {
  const from = lookAt;
  const keys = !!document.activeElement?.matches?.(':focus-visible');
  lookAt = where;
  render();
  $('#settingsBox .scont') && ($('#settingsBox .scont').scrollTop = 0);
  if (where !== 'grid') $('#lookBack')?.focus({ preventScroll: true });
  else if (keys) $(from === 'mine' ? '[data-lookmine]' : `[data-skinpick="${CSS.escape(app.prefs().skin || 'dusk')}"]`)?.focus();
}

// Esc inside a design or My designs goes back to the grid; true if it did.
export function back() {
  if (current !== 'look' || lookAt === 'grid') return false;
  lookGo('grid');
  return true;
}

function draw() {
  stopPreview?.();
  stopPreview = null;
  const p = app.prefs();
  const me = app.me();
  const av = app.avatarOf(me);
  if (!sections().some(([id]) => id === current)) current = 'look';
  if (current === 'system') SYS.ensure(app, render);
  if (loginCfg && loginCfg.for !== me.id) loginCfg = null;
  if (current === 'login' && !loginCfg) {
    loginCfg = { for: me.id, pending: true };
    app.api.get('/api/login-settings').then((r) => { loginCfg = { ...r, for: me.id }; render(); }).catch((e) => { loginCfg = null; toast(e.message, true); });
  }
  $('#settingsBox').innerHTML = `
    <nav class="snav">
      <div class="me2"><span class="av" style="background:${av.bg}">${av.inner}</span><div><b>${esc(me.name)}</b><small>${esc(me.id)}</small></div></div>
      ${sections().map(([id, ic, label]) => `<button type="button" data-sp="${id}" aria-selected="${id === current}">${icon(ic)}${t(label)}</button>`).join('')}
      <span class="sp"></span><span class="saved" id="savedNote">${t('set.saved_hint')}</span>
    </nav>
    <div class="scont"><button class="chipbtn sclose" type="button" id="sClose">${icon('i-x')}${t('set.close')}</button>${views[current](p)}</div>`;
  $$('[data-sp]').forEach((b) => (b.onclick = () => { current = b.dataset.sp; if (current === 'about') { logs = null; updAsked = false; } render(); }));
  $('#sClose').onclick = () => app.go('dash');
  bind(p);
}

// tab: grid, design or mine; the old tab names still land where those things now are.
export function open(section, tab) {
  if (section) current = section;
  const at = { theme: 'grid', bg: 'design', fonts: 'design', clock: 'design' }[tab] || tab;
  if (at && LOOK_AT.includes(at)) lookAt = at;
  render();
}

export function init(a) { app = a; }
