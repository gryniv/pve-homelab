// The brightness of this screen's monitor, over DDC/CI (as its own buttons would set it).
// Only the screens plugged into the host have one; elsewhere the widget says so.
export default {
  zones: ['side', 'login'],
  public: 'local',
  every: 60,
  async source({ app }) {
    try { return await app.api.get('/api/seat/brightness'); }
    catch (e) { if (e.status === 403 || e.status === 404) return null; throw e; }
  },
  render(d, { ui, t }) {
    if (!d) return `<h4>${t('title')}</h4><div class="mute" style="font-size:.85em">${t('none')}</div>`;
    const pct = Math.round((100 * d.value) / (d.max || 100));
    return `<h4>${t('title')}</h4><div class="br">${ui.icon('i-sun')}
      <input type="range" min="0" max="${d.max || 100}" step="1" value="${d.value}" aria-label="${ui.esc(t('title'))}">
      <output>${pct}%</output></div>`;
  },
  after(box, d, { app, ui }) {
    const r = box.querySelector('input[type=range]');
    if (!r || !d) return;
    const out = box.querySelector('output');
    let busy = false, next = null;
    // one request at a time; while it is out, only the latest position waits (the backend
    // coalesces too, but a dragged slider need not send fifty requests)
    const send = async (v) => {
      if (busy) { next = v; return; }
      busy = true;
      try { await app.api.put('/api/seat/brightness', { value: v }); }
      catch (e) { ui.toast(e.message, true); }
      busy = false;
      if (next !== null) { const n = next; next = null; send(n); }
    };
    r.addEventListener('input', () => {
      out.textContent = Math.round((100 * r.value) / (d.max || 100)) + '%';
      send(Number(r.value));
    });
  },
};
