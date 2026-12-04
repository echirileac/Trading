// Edison Growth: customisable layout. Every card on the four pages can be moved and resized; the layout is kept in this browser.
// Each page has one layout zone (.eg-zone[data-zone]) whose cards carry data-card (a stable id) and data-name (what the controls call it).
// Wide zones (960 px and up) are a 12-column grid; narrower ones are 2 columns, where a card is full or half width. Cards are packed
// like a masonry wall: the grid has 1 px rows and each card spans its own height plus the gap, so short cards fill in beside tall ones.
// Each card keeps its own columns (its lane): a card that grows or shrinks (a tab switch) only pushes the cards below it in those columns,
// and never makes a card in another column jump across. The lane is set by the order and widths, or by where the viewer drops the card.
// A zone with the class eg-even (the Watchlist tiles) uses real rows instead, so the cards in a row stretch to the tallest one (CSS in index.html).
// Moving a card only changes its CSS `order`, never its place in the page: the TradingView chart is an iframe and would reload if moved.
// Settings: localStorage 'eg-layout' = { v: 1, zones: { <zone>: { order: [ids], w: { id: span of 12 }, n: { id: 1 | 2 },
//   x: { id: first column, 0-11 }, xn: { id: 0 | 1 } } } }, only what differs from the default (x and xn are written once the viewer customises).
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
    pack(z);
    if (changed && !quiet) relayout();
  }
  // lanes: the first column of each card. Saved ones (the viewer placed the card) win; the rest are worked out from the order and
  // widths alone, never from heights, so they cannot change when a card's content does. Every card counts as one unit tall here and
  // takes the leftmost of the lowest places, which gives the default Market page its main column of 8 and side column of 4.
  const laneKey = (z) => (isWide(z) ? 'x' : 'xn');
  const isEven = (z) => z.classList.contains('eg-even');
  function lanesOf(z) {
    const n = cols(z), s = SAVED.zones[z.dataset.zone], got = (s && s[laneKey(z)]) || {}, sky = new Array(n).fill(0), out = {};
    for (const id of orderOf(z)) {
      const c = items(z).find((k) => idOf(k) === id); if (!c) continue;
      const sp = Math.min(spanOf(z, c), n);
      let x;
      if (Number.isInteger(got[id])) x = Math.max(0, Math.min(n - sp, got[id]));
      else {
        let best = Infinity;
        for (let i = 0; i + sp <= n; i++) { const t = Math.max(...sky.slice(i, i + sp)); if (t < best) { best = t; x = i; } }
      }
      const top = Math.max(...sky.slice(x, x + sp)) + 1;
      for (let i = x; i < x + sp; i++) sky[i] = top;
      out[id] = x;
    }
    return out;
  }
  const freeze = (z) => { const s = zoneSaved(z.dataset.zone); s[laneKey(z)] = lanesOf(z); return s; }; // pin every lane before a change
  // a layout saved before lanes existed: keep each card in the column it was showing in, read once the market's data is on screen
  let SETTLED = false;
  const stale = (z) => { const s = SAVED.zones[z.dataset.zone]; return !!s && !s[laneKey(z)] && !!(s.order || Object.keys(s.w || {}).length || Object.keys(s.n || {}).length); };
  function adopt(z) {
    const n = cols(z), g = gapOf(z), zr = z.getBoundingClientRect(), cw = (zr.width - g * (n - 1)) / n;
    const old = orderOf(z), vis = items(z).filter((c) => idOf(c) && c.getClientRects().length);
    const pos = new Map(vis.map((c) => { const r = c.getBoundingClientRect(); return [idOf(c), { x: Math.round((r.left - zr.left) / (cw + g)), y: r.top }]; }));
    const s = zoneSaved(z.dataset.zone), lanes = lanesOf(z);
    for (const [id, p] of pos) lanes[id] = p.x;
    const ord = [...pos.keys()].sort((a, b) => pos.get(a).y - pos.get(b).y || pos.get(a).x - pos.get(b).x); // top to bottom, as it looked
    old.forEach((id, i) => { if (!pos.has(id)) { const prev = old.slice(0, i).reverse().find((p) => ord.includes(p)); ord.splice(prev ? ord.indexOf(prev) + 1 : 0, 0, id); } });
    s.order = ord; s[laneKey(z)] = lanes; save();
  }
  // masonry: 1 px rows; each card spans its own height plus the gap and sits right below the lowest card already in its columns,
  // taken in order, so a card never moves above one that comes before it
  const gapOf = (z) => parseFloat(getComputedStyle(z).columnGap) || 18;
  function pack(z) {
    if (!z.classList.contains('eg-laid')) return;
    if (!isEven(z) && SETTLED && z.clientWidth && stale(z)) { place(z, true); adopt(z); }
    place(z, isEven(z) || stale(z)); // even rows, or an old layout still waiting to be read: the browser places the cards
  }
  function place(z, free) {
    const g = gapOf(z);
    const n = cols(z), lanes = free ? null : lanesOf(z), sky = new Array(n).fill(0);
    const byId = new Map(items(z).map((c) => [idOf(c), c]));
    const ord = [...orderOf(z).map((id) => byId.get(id)), ...items(z).filter((c) => !idOf(c))];
    for (const c of ord) {
      if (!c) continue;
      const h = c.getBoundingClientRect().height, rs = h ? Math.ceil(h + g) : 1;
      if (c.style.getPropertyValue('--eg-rows') !== String(rs)) c.style.setProperty('--eg-rows', rs);
      if (free || !idOf(c) || !c.getClientRects().length) { c.style.removeProperty('--eg-x'); c.style.removeProperty('--eg-y'); continue; }
      const sp = Math.min(spanOf(z, c), n), x = lanes[idOf(c)] ?? 0, top = Math.max(...sky.slice(x, x + sp));
      for (let i = x; i < x + sp; i++) sky[i] = top + rs;
      if (c.style.getPropertyValue('--eg-x') !== String(x + 1)) c.style.setProperty('--eg-x', x + 1);
      if (c.style.getPropertyValue('--eg-y') !== String(top + 1)) c.style.setProperty('--eg-y', top + 1);
    }
  }
  const ro = window.ResizeObserver ? new ResizeObserver((es) => {
    const todo = new Set();
    for (const e of es) {
      const t = e.target;
      if (t.classList.contains('eg-zone')) { const n = cols(t); if (String(n) !== t.style.getPropertyValue('--eg-cols')) apply(t); else todo.add(t); continue; }
      const z = t.parentElement; if (z && z.classList.contains('eg-zone')) todo.add(z);
    }
    todo.forEach(pack);
  }) : null;
  const seen = new WeakSet();
  function watch(c) { if (ro && !seen.has(c)) { seen.add(c); ro.observe(c); } }
  for (const z of zones) {
    apply(z, true);
    if (ro) ro.observe(z);
    new MutationObserver(() => apply(z, true)).observe(z, { childList: true }); // tiles are redrawn on every refresh
  }
  window.addEventListener('resize', () => zones.forEach(pack));
  // the first market on screen (its skeleton gone): an old saved layout can now be read as it looks
  document.addEventListener('mw:loaded', () => { setTimeout(() => { SETTLED = true; zones.forEach(pack); }, 600); }, { once: true });
  setTimeout(() => { if (!SETTLED) { SETTLED = true; zones.forEach(pack); } }, 8000); // no market data at all: read it anyway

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
        const d = { ArrowUp: -1, ArrowDown: 1 }[e.key], h = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (d) { e.preventDefault(); step(z, c, d); }
        if (h) { e.preventDefault(); slide(z, c, h); }
      });
      sh.querySelector('.eg-lay-dn').addEventListener('click', () => grow(z, c, -1));
      sh.querySelector('.eg-lay-up').addEventListener('click', () => grow(z, c, 1));
      sh.querySelector('.eg-lay-corner').addEventListener('pointerdown', (e) => startSize(e, z, c));
    }
    const nm = nameOf(c);
    sh.querySelector('.eg-lay-name').textContent = nm;
    sh.querySelector('.eg-lay-grip').setAttribute('aria-label', `Move ${nm}: drag, or use the arrow keys (up and down within its column, left and right across)`);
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
  // fit (the − and + buttons): the card takes the highest place it now fits, nearest where it was (a card against the right edge keeps
  // that edge), so a card made half width on a phone goes beside the half card above it. Without fit (the corner) the left edge stays.
  function setSpan(z, c, sp, fit) {
    const id = idOf(c); if (!id) return;
    const n = cols(z), old = Math.min(spanOf(z, c), n), s = freeze(z), lanes = s[laneKey(z)], x = lanes[id];
    if (isWide(z)) s.w[id] = sp; else s.n[id] = sp;
    if (fit) {
      const want = x > 0 && x + old === n ? n - sp : x, sky = new Array(n).fill(0);
      for (const k of orderOf(z)) { // one unit per card, as in lanesOf, for the cards before this one
        if (k === id) break;
        const q = items(z).find((e) => idOf(e) === k), w = Math.min(spanOf(z, q), n), t = Math.max(...sky.slice(lanes[k], lanes[k] + w)) + 1;
        for (let i = lanes[k]; i < lanes[k] + w; i++) sky[i] = t;
      }
      let best = Infinity, bx = 0;
      for (let i = 0; i + sp <= n; i++) {
        const t = Math.max(...sky.slice(i, i + sp));
        if (t < best || (t === best && Math.abs(i - want) < Math.abs(bx - want))) { best = t; bx = i; }
      }
      lanes[id] = bx;
    }
    save(); flip(z, () => apply(z)); refreshSize(z, c);
  }
  function grow(z, c, d) {
    const list = cols(z) === 2 ? [1, 2] : SPANS, sp = Math.min(spanOf(z, c), cols(z));
    let i = list.indexOf(sp); if (i < 0) i = list.findIndex((x) => x > sp) - (d > 0 ? 1 : 0);
    const nx = list[Math.max(0, Math.min(list.length - 1, i + d))];
    if (nx !== sp) setSpan(z, c, nx, true);
  }
  // a new order and, optionally, a new lane (first column) for one card
  function setPlace(z, ord, id, x) {
    const cur = SAVED.zones[z.dataset.zone], key = laneKey(z), was = lanesOf(z);
    if (cur && cur.order && cur.order.join() === ord.join() && cur[key] && (x == null || was[id] === x)) return false;
    const s = freeze(z);
    s.order = ord; if (x != null) s[key][id] = x;
    save(); flip(z, () => apply(z)); return true;
  }
  const shown = (z, id) => { const k = items(z).find((q) => idOf(q) === id); return !!k && k.getClientRects().length > 0; };
  function step(z, c, d) { // keyboard: up and down swap with the card above or below in the same columns
    const lanes = lanesOf(z), n = cols(z), id = idOf(c), sp = (k) => Math.min(spanOf(z, items(z).find((q) => idOf(q) === k)), n);
    const meets = (k) => lanes[k] < lanes[id] + sp(id) && lanes[id] < lanes[k] + sp(k);
    const all = orderOf(z), col = all.filter((k) => k === id || (shown(z, k) && meets(k)));
    const i = col.indexOf(id), j = i + d;
    if (i < 0 || j < 0 || j >= col.length) return;
    const other = col[j], a = all.filter((k) => k !== id);
    a.splice(a.indexOf(other) + (d > 0 ? 1 : 0), 0, id);
    setPlace(z, a);
    say(`${nameOf(c)}: place ${j + 1} of ${col.length} in its column`);
    c.scrollIntoView({ block: 'nearest', behavior: calm.matches ? 'auto' : 'smooth' });
  }
  function slide(z, c, d) { // keyboard: left and right move the card sideways by its own width
    const n = cols(z), sp = Math.min(spanOf(z, c), n), x0 = lanesOf(z)[idOf(c)], x = Math.max(0, Math.min(n - sp, x0 + d * sp));
    if (x === x0) return step(z, c, d);
    setPlace(z, orderOf(z), idOf(c), x);
    say(`${nameOf(c)}: moved ${d < 0 ? 'left' : 'right'}`);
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
    const target = () => { // the card's left edge picks its columns; the card under the pointer (or the last one above it) its place
      const hit = document.elementFromPoint(x, y); if (!hit || hit.closest('.eg-zone') !== z) return;
      const t = hit.closest('.eg-zone > *');
      const n = cols(z), g = gapOf(z), zr = z.getBoundingClientRect(), cw = (zr.width - g * (n - 1)) / n, sp = Math.min(spanOf(z, c), n);
      const lane = Math.max(0, Math.min(n - sp, Math.round((x - ox - zr.left) / (cw + g))));
      const ord = orderOf(z).filter((id) => id !== idOf(c));
      let at;
      if (t === c) at = orderOf(z).indexOf(idOf(c)); // over its own placeholder: only the columns can change
      else if (t && t.parentElement === z && idOf(t)) { const b = t.getBoundingClientRect(); at = ord.indexOf(idOf(t)) + (y > b.top + b.height / 2 ? 1 : 0); }
      else { at = 0; ord.forEach((id, i) => { const k = items(z).find((q) => idOf(q) === id); if (k && k.getClientRects().length && k.getBoundingClientRect().top < y) at = i + 1; }); }
      const key = at + ':' + lane; if (key === last) return; last = key;
      ord.splice(at, 0, idOf(c));
      setPlace(z, ord, idOf(c), lane);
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
      const vis = orderOf(z).filter((id) => shown(z, id));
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
