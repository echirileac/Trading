// Edison Growth: customisable layout. Every card on the four pages can be moved and resized; the layout is kept in this browser.
// Each page has one layout zone (.eg-zone[data-zone]) whose cards carry data-card (a stable id) and data-name (what the controls call it).
// Wide zones (960 px and up) are a 12-column grid; narrower ones are 2 columns, where a card is full or half width. Cards are packed
// like a masonry wall: the grid has 1 px rows and each card spans its own height plus the gap, so short cards fill in beside tall ones.
// A zone with the class eg-even (the Watchlist tiles) uses real rows instead, so the cards in a row stretch to the tallest one (CSS in index.html).
// Moving a card only changes its CSS `order`, never its place in the page: the TradingView chart is an iframe and would reload if moved.
// Settings: localStorage 'eg-layout' = { v: 1, zones: { <zone>: { order: [ids], w: { id: span of 12 }, n: { id: 1 | 2 } } } }, only what differs from the default.
(() => {
  const KEY = 'eg-layout';
  const WIDE_AT = 960; // zone width where the 12-column grid starts (the old two-column split started at about 978)
  const SPANS = [3, 4, 6, 8, 9, 12];
  const SPAN_TXT = { 3: '¼', 4: '⅓', 6: '½', 8: '⅔', 9: '¾', 12: 'Full' };
  // defaults: the page as it was before cards could be moved (hero across the top, a main column of 8 and a side column of 4)
  const DEF = {
    market: { order: ['hero', 'forecast', 'disagree', 'chart', 'details', 'ai', 'session', 'timeframes', 'signals'],
      w: { hero: 12, forecast: 8, disagree: 8, chart: 8, details: 8, ai: 4, session: 4, timeframes: 4, signals: 4 } },
    markets: { order: [], w: {}, wDef: 4, nDef: (z) => (z.clientWidth >= 600 ? 1 : 2) }, // tiles: three a row on a desktop, two on a tablet
    alerts: { order: ['telegram', 'feed', 'how'], w: {} },
    record: { order: ['glance', 'log'], w: {} },
  };
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const load = () => { try { const j = JSON.parse(localStorage.getItem(KEY)); return j && j.v === 1 && j.zones ? j : { v: 1, zones: {} }; } catch { return { v: 1, zones: {} }; } };
  let SAVED = load();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(SAVED)); } catch { /* private mode: this visit only */ } };
  let EDIT = false; // customising (set below)
  const zoneSaved = (name) => (SAVED.zones[name] ||= { order: null, w: {}, n: {} });

  const zones = [...document.querySelectorAll('.eg-zone[data-zone]')];
  const items = (z) => [...z.children].filter((c) => c.nodeType === 1 && !c.classList.contains('eg-lay-ghost'));
  const idOf = (c) => c.dataset.card || '';
  const isWide = (z) => z.clientWidth >= WIDE_AT || (!z.clientWidth && window.innerWidth >= WIDE_AT + 80); // hidden page: guess from the window
  const cols = (z) => (isWide(z) ? 12 : 2);

  function orderOf(z) { // saved order, then the default, then the page's own order for cards neither knows (a new market's tile)
    const name = z.dataset.zone, d = DEF[name] || { order: [] }, s = SAVED.zones[name];
    const ids = items(z).map(idOf).filter(Boolean);
    const out = [];
    for (const id of [...((s && s.order) || []), ...d.order, ...ids]) if (ids.includes(id) && !out.includes(id)) out.push(id);
    return out;
  }
  function spanOf(z, c) {
    const name = z.dataset.zone, d = DEF[name] || {}, s = SAVED.zones[name] || {}, id = idOf(c);
    if (isWide(z)) return (s.w && s.w[id]) || (d.w && d.w[id]) || d.wDef || 12;
    return (s.n && s.n[id]) || (typeof d.nDef === 'function' ? d.nDef(z) : 2);
  }

  // ---------- apply: order, width, and the masonry row span ----------
  let relayT = 0;
  const relayout = () => { clearTimeout(relayT); relayT = setTimeout(() => window.dispatchEvent(new Event('resize')), 200); }; // charts measure themselves on resize
  function apply(z, quiet) {
    const n = cols(z), ord = orderOf(z);
    z.classList.add('eg-laid');
    z.classList.toggle('eg-narrow', n === 2);
    z.style.setProperty('--eg-cols', n);
    let changed = false;
    for (const c of items(z)) {
      const id = idOf(c), i = ord.indexOf(id), sp = Math.min(spanOf(z, c), n);
      const o = String(i < 0 ? 900 : i);
      if (c.style.order !== o) c.style.order = o;
      if (c.style.getPropertyValue('--eg-span') !== String(sp)) { c.style.setProperty('--eg-span', sp); changed = true; }
      watch(c);
      if (EDIT) addShield(z, c);
    }
    for (const c of items(z)) fit(c, z);
    if (changed && !quiet) relayout();
  }
  // masonry: 1 px rows, each card spans its own height plus the gap
  const gapOf = (z) => parseFloat(getComputedStyle(z).columnGap) || 18;
  function fit(c, z) {
    const h = c.getBoundingClientRect().height;
    const rs = h ? Math.ceil(h + gapOf(z)) : 1;
    if (c.style.getPropertyValue('--eg-rows') !== String(rs)) c.style.setProperty('--eg-rows', rs);
  }
  const ro = window.ResizeObserver ? new ResizeObserver((es) => {
    for (const e of es) {
      const t = e.target;
      if (t.classList.contains('eg-zone')) { const n = cols(t); if (String(n) !== t.style.getPropertyValue('--eg-cols')) apply(t); continue; }
      const z = t.parentElement; if (z && z.classList.contains('eg-zone')) fit(t, z);
    }
  }) : null;
  const seen = new WeakSet();
  function watch(c) { if (ro && !seen.has(c)) { seen.add(c); ro.observe(c); } }
  for (const z of zones) {
    apply(z, true);
    if (ro) ro.observe(z);
    new MutationObserver(() => apply(z, true)).observe(z, { childList: true }); // tiles are redrawn on every refresh
  }
  window.addEventListener('resize', () => zones.forEach((z) => items(z).forEach((c) => fit(c, z))));

  // ---------- customise mode ----------
  const viewZone = () => document.querySelector(`.eg-view[data-view="${document.body.dataset.view}"] .eg-zone`);
  const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICON_GRIP = svg('<circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/>');
  const ICON_MINUS = svg('<path d="M6 12h12"/>'), ICON_PLUS = svg('<path d="M6 12h12M12 6v12"/>');
  const ICON_CORNER = svg('<path d="M20 10v10H10M20 20 12 12"/>');
  const nameOf = (c) => c.dataset.name || 'Card';
  const sizeTxt = (z, c) => { const sp = Math.min(spanOf(z, c), cols(z)); return cols(z) === 2 ? (sp === 2 ? 'Full' : '½') : SPAN_TXT[sp] || sp + '/12'; };

  function addShield(z, c) {
    let sh = c.querySelector(':scope > .eg-lay');
    if (!sh) {
      sh = document.createElement('div'); sh.className = 'eg-lay';
      sh.innerHTML = `<div class="eg-lay-bar"><button type="button" class="btn icon eg-lay-grip">${ICON_GRIP}</button><span class="eg-lay-name"></span>`
        + `<span class="eg-lay-size"><button type="button" class="btn icon eg-lay-dn">${ICON_MINUS}</button><b aria-live="polite"></b><button type="button" class="btn icon eg-lay-up">${ICON_PLUS}</button></span></div>`
        + `<button type="button" class="eg-lay-corner" tabindex="-1" aria-hidden="true">${ICON_CORNER}</button>`;
      c.append(sh);
      sh.addEventListener('click', (e) => e.stopPropagation()); // a layout button inside a market tile must not open the market
      const grip = sh.querySelector('.eg-lay-grip');
      grip.addEventListener('pointerdown', (e) => startMove(e, z, c));
      grip.addEventListener('keydown', (e) => {
        const d = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key];
        if (d) { e.preventDefault(); step(z, c, d); }
      });
      sh.querySelector('.eg-lay-dn').addEventListener('click', () => grow(z, c, -1));
      sh.querySelector('.eg-lay-up').addEventListener('click', () => grow(z, c, 1));
      sh.querySelector('.eg-lay-corner').addEventListener('pointerdown', (e) => startSize(e, z, c));
    }
    const nm = nameOf(c);
    sh.querySelector('.eg-lay-name').textContent = nm;
    sh.querySelector('.eg-lay-grip').setAttribute('aria-label', `Move ${nm}: drag, or use the arrow keys`);
    sh.querySelector('.eg-lay-grip').title = 'Drag to move';
    sh.querySelector('.eg-lay-dn').setAttribute('aria-label', `Make ${nm} narrower`);
    sh.querySelector('.eg-lay-up').setAttribute('aria-label', `Make ${nm} wider`);
    refreshSize(z, c);
  }
  function refreshSize(z, c) {
    const sh = c.querySelector(':scope > .eg-lay'); if (!sh) return;
    const sp = Math.min(spanOf(z, c), cols(z)), list = cols(z) === 2 ? [1, 2] : SPANS;
    sh.querySelector('.eg-lay-size b').textContent = sizeTxt(z, c);
    sh.querySelector('.eg-lay-dn').disabled = sp <= list[0];
    sh.querySelector('.eg-lay-up').disabled = sp >= list[list.length - 1];
  }
  function setSpan(z, c, sp) {
    const s = zoneSaved(z.dataset.zone), id = idOf(c); if (!id) return;
    if (isWide(z)) s.w[id] = sp; else s.n[id] = sp;
    save(); flip(z, () => apply(z)); refreshSize(z, c);
  }
  function grow(z, c, d) {
    const list = cols(z) === 2 ? [1, 2] : SPANS, sp = Math.min(spanOf(z, c), cols(z));
    let i = list.indexOf(sp); if (i < 0) i = list.findIndex((x) => x > sp) - (d > 0 ? 1 : 0);
    const nx = list[Math.max(0, Math.min(list.length - 1, i + d))];
    if (nx !== sp) setSpan(z, c, nx);
  }
  function setOrder(z, ord) {
    const s = zoneSaved(z.dataset.zone);
    if (s.order && s.order.join() === ord.join()) return false;
    s.order = ord; save(); flip(z, () => apply(z)); return true;
  }
  function step(z, c, d) { // keyboard: one place earlier or later
    const ord = orderOf(z).filter((id) => { const x = items(z).find((k) => idOf(k) === id); return x && x.offsetParent; }); // visible cards only
    const all = orderOf(z), id = idOf(c), i = ord.indexOf(id), j = i + d;
    if (i < 0 || j < 0 || j >= ord.length) return;
    const other = ord[j], a = all.filter((x) => x !== id);
    a.splice(a.indexOf(other) + (d > 0 ? 1 : 0), 0, id);
    setOrder(z, a);
    say(`${nameOf(c)}: place ${j + 1} of ${ord.length}`);
    c.scrollIntoView({ block: 'nearest', behavior: calm.matches ? 'auto' : 'smooth' });
  }
  // smooth moves: remember where each card was, apply, then slide them from there (FLIP)
  function flip(z, fn) {
    if (calm.matches || !Element.prototype.animate) return fn();
    const before = new Map(items(z).map((c) => [c, c.getBoundingClientRect()]));
    fn();
    for (const [c, r] of before) {
      if (c.classList.contains('eg-lay-src')) continue;
      const n = c.getBoundingClientRect(), dx = r.left - n.left, dy = r.top - n.top;
      if (Math.abs(dx) + Math.abs(dy) > 1) c.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
  }

  // drag to move: the card stays in the grid as the drop placeholder; a light copy follows the pointer
  function startMove(e, z, c) {
    if (e.button !== 0) return;
    e.preventDefault();
    const grip = e.currentTarget; grip.setPointerCapture(e.pointerId);
    const r = c.getBoundingClientRect();
    const ghost = document.createElement('div'); ghost.className = 'eg-lay-ghost';
    ghost.textContent = nameOf(c);
    const gw = Math.min(r.width, 420), gh = Math.min(r.height, 160);
    ghost.style.width = gw + 'px'; ghost.style.height = gh + 'px';
    const ox = Math.min(e.clientX - r.left, gw - 20), oy = Math.min(e.clientY - r.top, gh - 20);
    document.body.append(ghost); c.classList.add('eg-lay-src'); document.body.classList.add('eg-lay-dragging');
    let x = e.clientX, y = e.clientY, raf = 0, last = '';
    const place = () => { ghost.style.translate = `${x - ox}px ${y - oy}px`; };
    const target = () => {
      const hit = document.elementFromPoint(x, y), t = hit && hit.closest('.eg-zone > *');
      if (!t || t === c || t.parentElement !== z || !idOf(t)) return;
      const b = t.getBoundingClientRect(), cx = b.left + b.width / 2, cy = b.top + b.height / 2;
      const after = y > cy + b.height / 4 ? true : y < cy - b.height / 4 ? false : x > cx;
      const key = idOf(t) + (after ? '+' : '-'); if (key === last) return; last = key;
      const ord = orderOf(z).filter((id) => id !== idOf(c));
      ord.splice(ord.indexOf(idOf(t)) + (after ? 1 : 0), 0, idOf(c));
      setOrder(z, ord);
    };
    const tick = () => { // follows the pointer and scrolls the page near the top and bottom edges
      raf = 0;
      const edge = 70, top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--eg-stick')) || 0;
      const v = y < top + edge ? -Math.ceil((top + edge - y) / 6) : y > innerHeight - edge ? Math.ceil((y - innerHeight + edge) / 6) : 0;
      if (v) { window.scrollBy(0, v); last = ''; }
      place(); target();
      if (v) raf = requestAnimationFrame(tick);
    };
    const move = (ev) => { x = ev.clientX; y = ev.clientY; if (!raf) raf = requestAnimationFrame(tick); };
    const end = () => {
      cancelAnimationFrame(raf); ghost.remove(); c.classList.remove('eg-lay-src'); document.body.classList.remove('eg-lay-dragging');
      grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', end); grip.removeEventListener('pointercancel', end);
      const vis = orderOf(z).filter((id) => { const k = items(z).find((q) => idOf(q) === id); return k && k.offsetParent; });
      say(`${nameOf(c)}: place ${vis.indexOf(idOf(c)) + 1} of ${vis.length}`);
    };
    place();
    grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', end);
  }
  // drag the corner to resize: snaps to the nearest allowed width as the pointer moves
  function startSize(e, z, c) {
    if (e.button !== 0) return;
    e.preventDefault();
    const h = e.currentTarget; h.setPointerCapture(e.pointerId);
    document.body.classList.add('eg-lay-dragging'); c.classList.add('eg-lay-sizing');
    const move = (ev) => {
      const zr = z.getBoundingClientRect(), n = cols(z), g = gapOf(z), cw = (zr.width - g * (n - 1)) / n;
      const left = c.getBoundingClientRect().left, want = (ev.clientX - left + g) / (cw + g);
      const list = n === 2 ? [1, 2] : SPANS;
      const best = list.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));
      if (best !== Math.min(spanOf(z, c), n)) setSpan(z, c, best);
    };
    const end = () => {
      document.body.classList.remove('eg-lay-dragging'); c.classList.remove('eg-lay-sizing');
      h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', end); h.removeEventListener('pointercancel', end);
      say(`${nameOf(c)}: ${sizeTxt(z, c) === 'Full' ? 'full width' : sizeTxt(z, c) + ' width'}`);
    };
    h.addEventListener('pointermove', move); h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end);
  }

  // the bar at the bottom while customising
  const bar = document.createElement('div');
  bar.className = 'eg-laybar'; bar.hidden = true; bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Customise layout');
  bar.innerHTML = '<div class="eg-laybar-t"><b>Customise this page</b><span class="eg-laybar-h">Drag a card by its handle to move it. Drag its corner, or use − and +, to resize.</span></div>'
    + '<div class="eg-laybar-b"><button type="button" class="btn" id="eg-lay-reset">Reset</button><button type="button" class="btn main" id="eg-lay-done">Done</button></div>'
    + '<span class="sr" aria-live="polite" id="eg-lay-say"></span>';
  document.body.append(bar);
  const say = (t) => { const s = document.getElementById('eg-lay-say'); s.textContent = ''; setTimeout(() => { s.textContent = t; }, 30); };
  const btn = document.getElementById('eg-customise');

  function setEdit(on) {
    EDIT = on;
    document.body.classList.toggle('eg-editing', on);
    bar.hidden = !on;
    if (btn) btn.setAttribute('aria-pressed', String(on));
    for (const z of zones) {
      if (on) apply(z, true);
      else items(z).forEach((c) => { const sh = c.querySelector(':scope > .eg-lay'); if (sh) sh.remove(); });
    }
    if (on) { const f = viewZone() && viewZone().querySelector('.eg-lay-grip'); say('Customising this page. Press Done when finished.'); if (f && !btn) f.focus({ preventScroll: true }); }
    else if (btn) btn.focus({ preventScroll: true });
  }
  if (btn) btn.addEventListener('click', () => setEdit(!EDIT));
  document.getElementById('eg-lay-done').addEventListener('click', () => setEdit(false));
  document.getElementById('eg-lay-reset').addEventListener('click', () => {
    const z = viewZone(); if (!z) return;
    delete SAVED.zones[z.dataset.zone]; save();
    flip(z, () => apply(z)); items(z).forEach((c) => refreshSize(z, c));
    say('This page is back to the default layout.');
  });
  document.addEventListener('keydown', (e) => { if (EDIT && e.key === 'Escape' && !document.body.classList.contains('eg-plan-open')) setEdit(false); });
  // while customising, a tap on a card (a market tile, a tab, a link) does nothing: only the layout controls work
  document.addEventListener('click', (e) => {
    if (!EDIT) return;
    const t = e.target.closest && e.target.closest('.eg-zone > *');
    if (t && !e.target.closest('.eg-lay-bar, .eg-lay-corner')) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  // a different page while customising: its cards get controls too (zones are applied on view change by the resize observer)
  new MutationObserver(() => { if (EDIT) zones.forEach((z) => apply(z, true)); }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });

  window.EGLayout = { reset: () => { SAVED = { v: 1, zones: {} }; save(); zones.forEach((z) => apply(z)); }, edit: setEdit };
})();
