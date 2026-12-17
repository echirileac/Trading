// Edison Growth: layout extras on top of the shared page code (app.js).
// app.js fills every element by id (it was written for the Classic page, now archived in archive/classic/); this file adds the views (Markets, Market, Alerts, Track record),
// the detail tabs, the Plan a trade drawer, the market tiles, the all-markets alert feed and a few summaries.
// It reads data only through window.MW, never changes the data files, and keeps its own settings under 'eg-*' keys.
(() => {
  const MW = window.MW;
  if (!MW) return;
  const $ = (id) => document.getElementById(id);
  const get = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } };
  const put = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };
  const el = (tag, attrs = {}, text) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    return n;
  };
  const svgIcon = (inner, cls) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.8'); s.setAttribute('stroke-linecap', 'round'); if (cls) s.setAttribute('class', cls); s.innerHTML = inner; return s; };
  // filled crossed bell (Material "notifications_off", Apache-2.0); also used by app.js's market strip
  const BELL_OFF_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20 18.69 7.84 6.14 5.27 3.49 4 4.76l2.8 2.8v.01c-.52.99-.8 2.16-.8 3.42v5l-2 2v1h13.73l2 2L21 19.72l-1-1.03zM12 22c1.11 0 2-.89 2-2h-4c0 1.11.89 2 2 2zm6-7.32V11c0-3.08-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68c-.15.03-.29.08-.42.12-.1.03-.2.07-.3.11h-.01c-.01 0-.01 0-.02.01-.23.09-.46.2-.68.31 0 0-.01 0-.01.01L18 14.68z"/></svg>';
  let S = MW.state();
  const nameOf = (m) => (!m ? '' : m.id === 'NATGAS' ? 'NATGAS' : m.name || m.id);
  const dirOf = (x) => (x > 0.15 ? 1 : x < -0.15 ? -1 : 0);
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const narrowNav = window.matchMedia('(max-width: 760px)'); // phones: bottom tab bar

  // ---------- views ----------
  const VIEWS = ['markets', 'market', 'alerts', 'record'];
  function setView(v, opts = {}) {
    if (!VIEWS.includes(v)) v = 'market';
    const was = document.body.dataset.view;
    if (v === 'alerts' && was !== 'alerts') UNREAD_SINCE = AL_SEEN; // before the badge marks them seen: these rows get a dot
    if (was && was !== v) document.body.dataset.dir = VIEWS.indexOf(v) > VIEWS.indexOf(was) ? 'fwd' : 'back'; // slide in from that side
    document.body.dataset.view = v; put('eg-view', v);
    document.querySelectorAll('.eg-nav button').forEach((b) => { if (b.dataset.go === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    drawBadge(); // first: the badge changes the Alerts button's width, and the pill is sized from it
    movePill(!was);
    if (v === 'alerts') loadFeed();
    if (v === 'record' && S.DATA) requestAnimationFrame(() => drawTrackViz(S.DATA, S.H)); // measured once the page is visible
    if (v === 'markets') syncMarketsView();
    if (v !== 'market') closeDrawer(false);
    if (was !== v) {
      if (v === 'market' || v === 'record') requestAnimationFrame(() => MW.render()); // charts and sparklines measured while hidden need a redraw
      if (!opts.keepScroll) window.scrollTo({ top: 0 });
      if (opts.focus) { const h = document.querySelector(`.eg-view[data-view="${v}"] h1`) || document.querySelector(`.eg-view[data-view="${v}"] h2, .eg-view[data-view="${v}"] .sym`); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); } }
    }
  }
  document.querySelectorAll('.eg-nav button').forEach((b) => b.addEventListener('click', () => { replay(b, 'eg-bounce'); setView(b.dataset.go, { focus: true }); }));

  // ---------- tab bar selection pill (glides between tabs) ----------
  function movePill(instant) {
    const nav = document.querySelector('.eg-nav'), b = nav && nav.querySelector('button[aria-current="page"]');
    if (!nav) return;
    let pill = nav.querySelector('.eg-nav-pill');
    if (!pill) { pill = document.createElement('span'); pill.className = 'eg-nav-pill'; pill.setAttribute('aria-hidden', 'true'); nav.prepend(pill); nav.classList.add('has-pill'); instant = true; }
    if (!b || !b.offsetWidth) { pill.hidden = true; return; }
    pill.hidden = false;
    if (narrowNav.matches) { // phones: CSS places the pill from the tab's index, so it follows the bar as it grows and shrinks
      pill.style.width = pill.style.height = pill.style.translate = '';
      nav.style.setProperty('--eg-i', [...nav.querySelectorAll('button')].indexOf(b));
      return;
    }
    if (instant || calm.matches) pill.classList.add('instant');
    pill.style.width = b.offsetWidth + 'px'; pill.style.height = b.offsetHeight + 'px';
    pill.style.translate = `${b.offsetLeft}px ${b.offsetTop}px`;
    if (instant || calm.matches) { void pill.offsetWidth; pill.classList.remove('instant'); }
  }
  narrowNav.addEventListener('change', () => movePill(true));
  { let t; window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => movePill(true), 80); }); }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => movePill(true));

  // ---------- phones: the bottom tab bar is always shown; it shrinks while scrolling down, grows while scrolling up ----------
  // The top bar (phones only): away from the top of the page it folds into a round menu button on the left, whichever
  // way you scroll; the button opens the full bar again (until the next scroll down, a tap outside it or Esc), and the
  // full bar comes back on its own near the top. The script only switches body.eg-bar-min (after 24 px down, so small
  // wobbles do nothing); the folding itself is a CSS transition. A keyboard user inside the bar keeps it open.
  let barHoldUntil = 0; // a scroll the page makes itself (a tab tapped while the tab row is stuck) does not fold the bar
  {
    const nav = document.querySelector('.eg-nav'), bar = document.querySelector('.eg-bar'), burger = document.getElementById('eg-burger');
    let lastY = window.scrollY, acc = 0, ticking = false, quietUntil = 0;
    const compact = (on) => document.body.classList.toggle('eg-nav-compact', on);
    const isMin = () => document.body.classList.contains('eg-bar-min');
    const setMin = (on) => {
      if (!bar || isMin() === on) return;
      document.body.classList.toggle('eg-bar-min', on);
      quietUntil = performance.now() + 450; // the bar changing size moves the page a little: that is not the user scrolling
      if (burger) burger.setAttribute('aria-expanded', String(!on));
      document.dispatchEvent(new Event('eg:bar')); // the sticky tab row and day switches move with it
    };
    const keysInBar = () => { // keyboard focus on a top bar control (not a tab, and not a tap that left focus behind)
      const a = document.activeElement;
      if (!bar || !bar.contains(a) || a === burger || (nav && nav.contains(a))) return false;
      try { return a.matches(':focus-visible'); } catch { return true; }
    };
    const FOLD_AT = 60;
    const update = () => {
      ticking = false;
      const y = window.scrollY, dy = y - lastY; lastY = y;
      if (!narrowNav.matches || y < FOLD_AT) { acc = 0; compact(false); setMin(false); return; } // computers: the bar stays full
      if (!dy) return;
      if (performance.now() < quietUntil) { acc = 0; return; }
      if (Math.sign(dy) !== Math.sign(acc)) acc = 0; // direction changed: start counting again
      acc += dy;
      const atEnd = window.innerHeight + y >= document.documentElement.scrollHeight - 4;
      if (acc > 24) { if (narrowNav.matches && !atEnd) compact(!(nav && nav.contains(document.activeElement))); if (!keysInBar()) setMin(true); }
      else if (acc < -12) { compact(false); if (!isMin() && performance.now() > barHoldUntil && !keysInBar()) setMin(true); }
      if (atEnd) compact(false);
    };
    window.addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    narrowNav.addEventListener('change', () => { compact(false); setMin(narrowNav.matches && window.scrollY >= FOLD_AT); });
    if (bar) {
      if (narrowNav.matches && window.scrollY >= FOLD_AT) setMin(true); // opened part-way down the page (a reload keeps the scroll position)
      if (burger) burger.addEventListener('click', () => {
        acc = 0; setMin(false);
        const first = bar.querySelector('.eg-brand'); if (first && burger.matches(':focus-visible')) first.focus({ preventScroll: true });
      });
      const fold = () => { if (narrowNav.matches && window.scrollY >= FOLD_AT && !isMin()) setMin(true); };
      document.addEventListener('pointerdown', (e) => { if (!bar.contains(e.target)) fold(); }, { passive: true });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && narrowNav.matches && bar.contains(document.activeElement) && window.scrollY >= FOLD_AT && !isMin()) { setMin(true); if (burger) burger.focus({ preventScroll: true }); } });
      bar.addEventListener('focusin', () => { if (keysInBar()) setMin(false); });
      const setH = () => document.documentElement.style.setProperty('--eg-bar-h', bar.offsetHeight + 'px');
      setH();
      if (window.ResizeObserver) new ResizeObserver(setH).observe(bar); else window.addEventListener('resize', setH);
    }
  }

  // ---------- haptic tick: Android vibrates; iPhone (Safari 18+): toggling a hidden switch gives a light tick ----------
  let HAP = null;
  function tick() {
    try {
      if (navigator.vibrate) { navigator.vibrate(8); return; }
      if (!HAP) {
        const box = document.createElement('div'); box.setAttribute('aria-hidden', 'true');
        box.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none';
        const inp = document.createElement('input'); inp.type = 'checkbox'; inp.id = 'eg-hap'; inp.tabIndex = -1; inp.setAttribute('switch', '');
        inp.addEventListener('focus', () => inp.blur());
        HAP = document.createElement('label'); HAP.htmlFor = 'eg-hap';
        box.append(inp, HAP); document.body.append(box);
      }
      HAP.click();
    } catch { /* no haptics: fine */ }
  }

  // ---------- phones: press and hold the tab bar, slide to a tab, let go to open it (like the iOS tab bar) ----------
  // A quick tap works as before. Holding (or sliding sideways) lifts the selection pill, which follows the finger;
  // the tab under the finger lights up with a small haptic tick, and letting go opens it.
  {
    const nav = document.querySelector('.eg-nav');
    const buttons = () => [...nav.querySelectorAll('button[data-go]')];
    const btnAt = (x) => { // nearest tab by x, so the finger may drift above or below the bar
      let best = null, d = Infinity;
      for (const b of buttons()) { const r = b.getBoundingClientRect(), dd = Math.abs(x - (r.left + r.width / 2)); if (dd < d) { d = dd; best = b; } }
      return best;
    };
    let st = null, eatClick = false;
    const follow = () => { // every frame while dragging: the pill sits under the finger (also while the bar grows)
      if (!st || !st.drag) return;
      const pill = nav.querySelector('.eg-nav-pill');
      if (pill) {
        const r = nav.getBoundingClientRect(), base = r.left + nav.clientLeft + 5, w = pill.offsetWidth;
        const room = nav.clientWidth - 10 - w;
        pill.style.translate = `${Math.min(Math.max(st.x - base - w / 2, 0), room)}px 0`;
      }
      const b = btnAt(st.x);
      if (b && b !== st.over) { if (st.over) st.over.classList.remove('eg-hover'); st.over = b; b.classList.add('eg-hover'); tick(); }
      st.raf = requestAnimationFrame(follow);
    };
    const startDrag = () => {
      if (!st || st.drag) return;
      clearTimeout(st.timer); st.drag = true;
      document.body.classList.remove('eg-nav-compact');
      nav.classList.add('eg-drag');
      try { nav.setPointerCapture(st.id); } catch { /* fine */ }
      follow();
    };
    const end = (commit) => {
      if (!st) return;
      const s = st; st = null; clearTimeout(s.timer); cancelAnimationFrame(s.raf);
      if (!s.drag) return; // a plain tap: the normal click opens the tab
      eatClick = true; setTimeout(() => { eatClick = false; }, 450);
      nav.classList.remove('eg-drag');
      buttons().forEach((b) => b.classList.remove('eg-hover'));
      const pill = nav.querySelector('.eg-nav-pill'); if (pill) pill.style.translate = ''; // springs into the tab's slot
      const b = commit && s.over;
      if (b && b.dataset.go !== document.body.dataset.view) { replay(b, 'eg-bounce'); setView(b.dataset.go, { focus: true }); }
      else movePill();
    };
    nav.addEventListener('pointerdown', (e) => {
      if (!narrowNav.matches || e.button !== 0 || st) return;
      st = { id: e.pointerId, x: e.clientX, y: e.clientY, drag: false, over: null, raf: 0, timer: setTimeout(startDrag, 260) };
    });
    nav.addEventListener('pointermove', (e) => {
      if (!st || e.pointerId !== st.id) return;
      if (!st.drag) {
        if (Math.abs(e.clientX - st.x) > 10) { st.x = e.clientX; startDrag(); }
        else if (Math.abs(e.clientY - st.y) > 16) end(false);
        return;
      }
      st.x = e.clientX;
    });
    nav.addEventListener('pointerup', (e) => { if (st && e.pointerId === st.id) end(true); });
    nav.addEventListener('pointercancel', (e) => { if (st && e.pointerId === st.id) end(false); });
    nav.addEventListener('click', (e) => { if (eatClick) { eatClick = false; e.stopPropagation(); e.preventDefault(); } }, true); // the drag already chose
    nav.addEventListener('contextmenu', (e) => { if (narrowNav.matches) e.preventDefault(); });
  }

  // ---------- every one-choice switch works like the tab bar, the iOS way ----------
  // A selection pill springs to the chosen option (also when the buttons are redrawn, as the news and alert filters are).
  // On a one-row switch: pressing the chosen option lifts the pill and dragging moves it under the finger; holding or
  // sliding from any option does the same. Each option passed gives a haptic tick, and letting go picks the option under
  // the pill. Pressing another option dims it until you let go; a plain tap still picks it as before. The indicator
  // toggles (several can be on) are not one-choice switches and keep their own look.
  {
    const GROUPS = [['.seg', 'fill'], ['.eg-seg', 'fill'], ['.rk-pick', 'fill'], ['#pc-view', 'thumb'], ['#pc-tf', 'chip'], ['#filters', 'chip'], ['#eg-news-f', 'chip'], ['#eg-al-f', 'chip']];
    const ON = 'button[aria-selected="true"], button[aria-pressed="true"]';
    const btns = (g) => [...g.querySelectorAll('button')].filter((b) => b.offsetWidth);
    const oneRow = (g) => { const b = btns(g); return b.length > 1 && b.every((x) => x.offsetTop === b[0].offsetTop); };
    function place(g, instant) {
      let pill = g._pill;
      if (!pill) { pill = g._pill = document.createElement('span'); pill.className = 'eg-sg-pill'; pill.setAttribute('aria-hidden', 'true'); instant = true; }
      if (pill.parentNode !== g) { g.prepend(pill); void getComputedStyle(pill).translate; } // put back after a redraw: glides on from where it was
      g.classList.toggle('eg-sg-row', oneRow(g));
      const b = g.querySelector(ON);
      if (!b || !b.offsetWidth) { pill.hidden = true; g.classList.remove('has-pill'); return; }
      if (pill.hidden) { pill.hidden = false; instant = true; }
      g.classList.add('has-pill');
      if (g._drag) return; // the finger moves it
      instant = instant || calm.matches;
      if (instant) pill.classList.add('instant');
      pill.style.borderRadius = getComputedStyle(b).borderRadius;
      pill.style.width = b.offsetWidth + 'px'; pill.style.height = b.offsetHeight + 'px';
      pill.style.translate = `${b.offsetLeft}px ${b.offsetTop}px`;
      if (instant) { void pill.offsetWidth; pill.classList.remove('instant'); }
    }
    const mo = new MutationObserver((list) => {
      const todo = new Set();
      for (const m of list) {
        const g = m.target.closest && m.target.closest('.eg-sg');
        if (!g) continue;
        if (m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].every((n) => n === g._pill)) continue;
        todo.add(g);
      }
      todo.forEach((g) => place(g));
    });
    const ro = new ResizeObserver((es) => es.forEach((e) => { // shown, hidden or resized: jump into place (no glide)
      const g = e.target, k = Math.round(e.contentRect.width) + 'x' + Math.round(e.contentRect.height);
      if (g._size !== k) { g._size = k; place(g, true); }
    }));

    function bindDrag(g) {
      let st = null, eat = false;
      const nearest = (x) => {
        let best = null, d = Infinity;
        for (const b of btns(g)) { const r = b.getBoundingClientRect(), dd = Math.abs(x - (r.left + r.width / 2)); if (dd < d) { d = dd; best = b; } }
        return best;
      };
      const follow = () => { // every frame while dragging: the pill sits under the finger and takes the size of the option below it
        if (!st || !st.drag) return;
        const pill = g._pill, list = btns(g), b = nearest(st.x);
        if (pill && list.length) {
          if (b && b !== st.over) { if (st.over) st.over.classList.remove('eg-sg-over'); st.over = b; b.classList.add('eg-sg-over'); tick(); }
          if (b) { pill.style.width = b.offsetWidth + 'px'; pill.style.borderRadius = getComputedStyle(b).borderRadius; }
          const w = b ? b.offsetWidth : pill.offsetWidth, r = g.getBoundingClientRect(), last = list[list.length - 1];
          const x = Math.min(Math.max(st.x - r.left - g.clientLeft - w / 2, list[0].offsetLeft), last.offsetLeft + last.offsetWidth - w);
          pill.style.translate = `${x}px ${list[0].offsetTop}px`;
        }
        st.raf = requestAnimationFrame(follow);
      };
      const startDrag = () => {
        if (!st || st.drag) return;
        clearTimeout(st.timer); st.drag = true; g._drag = true;
        st.first.classList.remove('eg-sg-down');
        st.over.classList.add('eg-sg-over');
        g.classList.add('eg-sg-drag', 'eg-sg-lift');
        try { g.setPointerCapture(st.id); } catch { /* fine */ }
        follow();
      };
      const end = (commit) => {
        if (!st) return;
        const s = st; st = null; clearTimeout(s.timer); cancelAnimationFrame(s.raf);
        s.first.classList.remove('eg-sg-down');
        g.classList.remove('eg-sg-lift', 'eg-sg-drag');
        if (!s.drag) return; // a plain tap: the normal click picks the option
        g._drag = false;
        g.querySelectorAll('.eg-sg-over').forEach((b) => b.classList.remove('eg-sg-over'));
        const b = commit && s.over && s.over.isConnected ? s.over : null;
        if (b && !b.matches(ON)) b.click(); // the option's own handler does the rest
        eat = true; setTimeout(() => { eat = false; }, 450); // the browser's click after letting go: the drag already chose
        place(g); // springs into the chosen option's slot
      };
      g.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || st || !g.classList.contains('eg-sg-row') || !g.classList.contains('has-pill')) return;
        const b = e.target.closest('button');
        if (!b || !g.contains(b)) return;
        const thumb = b.matches(ON);
        st = { id: e.pointerId, x: e.clientX, y: e.clientY, drag: false, thumb, first: b, over: b, raf: 0, timer: setTimeout(startDrag, 260) };
        if (thumb) g.classList.add('eg-sg-lift'); else b.classList.add('eg-sg-down');
      });
      g.addEventListener('pointermove', (e) => {
        if (!st || e.pointerId !== st.id) return;
        if (!st.drag) {
          const dx = Math.abs(e.clientX - st.x), dy = Math.abs(e.clientY - st.y);
          if (dx > (st.thumb ? 4 : 10) && dx > dy) { st.x = e.clientX; startDrag(); } else if (dy > 12) end(false);
          return;
        }
        st.x = e.clientX;
      });
      g.addEventListener('pointerup', (e) => { if (st && e.pointerId === st.id) end(true); });
      g.addEventListener('pointercancel', (e) => { if (st && e.pointerId === st.id) end(false); });
      g.addEventListener('lostpointercapture', (e) => { if (st && st.drag && e.pointerId === st.id) end(true); });
      g.addEventListener('click', (e) => { if (eat) { eat = false; e.stopPropagation(); e.preventDefault(); } }, true);
      g.addEventListener('contextmenu', (e) => { if (st) e.preventDefault(); });
    }

    const enhance = (g, kind) => {
      if (g._sg) return;
      g._sg = true; g.classList.add('eg-sg'); g.dataset.sg = kind;
      mo.observe(g, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed', 'aria-selected'] });
      ro.observe(g); bindDrag(g); place(g, true);
    };
    GROUPS.forEach(([sel, kind]) => document.querySelectorAll(sel).forEach((g) => enhance(g, kind)));
    const all = () => document.querySelectorAll('.eg-sg').forEach((g) => place(g, true));
    { let t; window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(all, 80); }); }
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(all);
  }

  // ---------- back to top: shown once the page has scrolled more than one screen ----------
  {
    const btn = $('eg-top'); let ticking = false;
    const update = () => { ticking = false; btn.toggleAttribute('data-off', window.scrollY < Math.max(600, window.innerHeight)); };
    window.addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    btn.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: calm.matches ? 'auto' : 'smooth' });
      const first = document.querySelector('.eg-bar a, .eg-bar button'); if (first) first.focus({ preventScroll: true });
    });
    update();
  }

  // ---------- detail tabs (News, Timeframes, Key levels, Events, Sources, Method) ----------
  const tabs = [...document.querySelectorAll('.eg-tablist [role="tab"]')];
  function setTab(t, focus, user) {
    // a tab tapped while the row is stuck: show the new panel from its top, under the row. Only for a tap or a key:
    // the page also calls setTab on every redraw (each refresh, and each resize, which iOS fires whenever its toolbar
    // shows or hides while scrolling), and those must never move the page.
    const keep = user && tabHeadStuck();
    let b = tabs.find((x) => x.dataset.tab === t && !x.hidden) || tabs.find((x) => !x.hidden);
    tabs.forEach((x) => { const on = x === b; x.setAttribute('aria-selected', String(on)); x.tabIndex = on ? 0 : -1; $(x.getAttribute('aria-controls')).hidden = !on; });
    put('eg-tab', b.dataset.tab);
    if (b.dataset.tab === 'levels' && S.DATA) drawLevelViz(S.DATA, S.H); // measured only once the tab is visible
    if (b.dataset.tab === 'method' && S.DATA && S.DATA.forecast) drawMethod(S.DATA, S.H); // the chart is sized to the visible panel
    tabIntoView(b, !focus);
    if (keep) tabHeadToTop();
    if (focus) b.focus({ preventScroll: true });
  }
  tabs.forEach((b, i) => {
    b.addEventListener('click', () => setTab(b.dataset.tab, false, true));
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const vis = tabs.filter((x) => !x.hidden), k = vis.indexOf(b);
      setTab(vis[(k + (e.key === 'ArrowRight' ? 1 : vis.length - 1)) % vis.length].dataset.tab, true, true);
    });
  });
  // "Patterns and hit rates" in the timeframes card jumps to the Timeframes tab (app.js then scrolls to it)
  document.addEventListener('click', (e) => { if (e.target.closest('a[href="#tf-card"]')) { setView('market', { keepScroll: true }); setTab('tf'); } }, true);

  // ---------- small helpers for the market view ----------
  // ---------- micro-animations: only for changes, never on every refresh ----------
  function enter(box, sel = ':scope > *') {
    if (calm.matches || !box) return;
    [...box.querySelectorAll(sel)].filter((n) => !n.hidden).slice(0, 14).forEach((n, i) => {
      n.classList.remove('eg-enter'); n.style.setProperty('--i', i); void n.offsetWidth; n.classList.add('eg-enter');
      const done = (e) => { if (e.target !== n) return; n.classList.remove('eg-enter'); n.removeEventListener('animationend', done); };
      n.addEventListener('animationend', done);
    });
  }
  function replay(node, cls) {
    if (calm.matches || !node) return;
    node.classList.remove(cls); void node.offsetWidth; node.classList.add(cls);
    const done = (e) => { if (e.target !== node) return; node.classList.remove(cls); node.removeEventListener('animationend', done); }; // ignore children's animations
    node.addEventListener('animationend', done);
  }
  // Telegram-style rolling digits: the characters that changed slide in from below (up) or above (down);
  // the last two decimals stay dimmed. Without a direction it only lays the text out.
  function rollDigits(node, text, prev, dir) {
    const dimN = /\.\d{2,}$/.test(text) ? 2 : 0, off = text.length - (prev ? prev.length : 0);
    const frag = document.createDocumentFragment();
    let dim = null;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i], was = prev ? prev[i - off] : ch;
      let n = document.createTextNode(ch);
      if (dir && was !== ch && /\d/.test(ch)) {
        const box = el('span', { class: 'eg-rd' }), inner = el('span', { class: 'eg-ri' + (dir < 0 ? ' eg-ri-down' : '') }, ch);
        inner.style.animationDelay = (text.length - 1 - i) * 22 + 'ms';
        box.append(inner); n = box;
      }
      if (dimN && i === text.length - dimN) { dim = el('span', { class: 'dim' }); frag.append(dim); }
      (dim || frag).append(n);
    }
    node.replaceChildren(frag);
  }
  let LAST_PX = { id: null, v: null, txt: '' };
  function tickPrice(D) {
    const id = (D.meta && D.meta.id) || S.CUR_ID, v = D.price && D.price.last, node = $('price');
    const same = LAST_PX.id === id, dir = same && LAST_PX.v != null && v != null && v !== LAST_PX.v && !calm.matches ? Math.sign(v - LAST_PX.v) : 0;
    const txt = node.textContent;
    rollDigits(node, txt, same ? LAST_PX.txt : null, dir);
    if (dir) { node.classList.remove('eg-tick-up', 'eg-tick-down'); replay(node, dir > 0 ? 'eg-tick-up' : 'eg-tick-down'); }
    const swapped = LAST_PX.id && !same;
    LAST_PX = { id, v, txt };
    return swapped;
  }
  const TILE_PX = {};
  let LADDER_KEY = '';

  const whenOf = (e) => {
    const t = e.at ? Date.parse(e.at) : Date.parse(e.date + 'T12:00:00Z');
    const day = e.allDay || !e.at ? MW.dayName(e.date) : new Date(t).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const dd = Math.round((new Date(new Date(t).toDateString()) - new Date(new Date().toDateString())) / 864e5);
    const rel = dd <= 0 ? (e.at && t > Date.now() && t - Date.now() < 36e5 * 12 ? `in ${Math.max(1, Math.round((t - Date.now()) / 36e5))} h` : 'today') : dd === 1 ? 'tomorrow' : `in ${dd} days`;
    return `${day} · ${rel}`;
  };
  function nextEvent(D) {
    const now = Date.now();
    const evs = (D.events || []).filter((e) => (e.at ? Date.parse(e.at) : Date.parse(e.date + 'T23:59:59Z')) >= now)
      .sort((a, b) => (a.at || a.date) < (b.at || b.date) ? -1 : 1);
    if (evs[0]) return { name: evs[0].name.replace(/ \(expected date\)/, ''), when: whenOf(evs[0]) + (evs[0].moved && evs[0].usual ? ` · ${evs[0].expected ? 'expected to move' : 'moved'} from ${MW.dayName(evs[0].usual.date)}${evs[0].why ? ` (${evs[0].why})` : ''}` : '') };
    const ed = D.meta && D.meta.earnings && D.meta.earnings.date;
    if (ed && Date.parse(ed + 'T23:59:59Z') >= now) return { name: 'Earnings report', when: whenOf({ date: ed, allDay: true }) };
    return null;
  }
  function drawEvent(D) {
    const ev = nextEvent(D);
    $('eg-event').hidden = !ev;
    if (ev) { $('eg-event-n').textContent = ev.name; $('eg-event-w').textContent = ev.when; }
  }
  // low/high of the last n daily bars (the current session included): the fixed yardstick the forecast is drawn on,
  // so the bands move along it from day to day instead of always filling the bar
  function recentRange(daily, n = 20) {
    const rows = (daily || []).slice(-n).filter((r) => r && r.c > 0);
    if (rows.length < 5) return null;
    const lo = Math.min(...rows.map((r) => (r.l > 0 ? r.l : r.c))), hi = Math.max(...rows.map((r) => (r.h > 0 ? r.h : r.c)));
    return hi > lo ? { lo, hi, n: rows.length } : null;
  }
  function drawLadder(D, H) {
    const box = $('eg-ladder'), h = D.forecast && D.forecast.horizons && D.forecast.horizons[H];
    box.replaceChildren();
    if (!h || h.lo90 == null || h.hi90 == null) return;
    const lo = h.lo90, hi = h.hi90, last = D.price.last, rr = recentRange(D.price.daily);
    // scale: the recent range and the forecast together, with a little room at the ends
    let a = Math.min(lo, last, rr ? rr.lo : lo), b = Math.max(hi, last, rr ? rr.hi : hi);
    const pad = 0.04 * Math.max(1e-9, b - a); a -= pad; b += pad;
    const x = (v) => Math.max(0, Math.min(100, 100 * (v - a) / Math.max(1e-9, b - a)));
    const bar = (cls, p, q) => { const d = el('div', { class: cls }); d.style.left = x(p) + '%'; d.style.width = (x(q) - x(p)) + '%'; return d; };
    const at = (cls, v) => { const d = el('div', { class: cls }); d.style.left = x(v) + '%'; return d; };
    const parts = [el('div', { class: 't' })];
    let where = '';
    if (rr) {
      // bracket over the bar marking the last 20 sessions' low and high, labelled at its ends (one centred label when narrow)
      const br = bar('r', rr.lo, rr.hi), N = rr.n, two = (x(rr.hi) - x(rr.lo)) / 100 * (box.clientWidth || 320) >= 190;
      const rl = two ? bar('rl', rr.lo, rr.hi) : el('div', { class: 'rl one' });
      if (two) rl.append(el('span', {}, `${N}-day low ${MW.usd(rr.lo)}`), el('span', {}, `high ${MW.usd(rr.hi)}`));
      else rl.append(el('span', {}, `${N}-day range ${MW.usd(rr.lo)} – ${MW.usd(rr.hi)}`));
      parts.push(rl, br);
      const up = Math.round(100 * Math.max(0, Math.min(1, (last - rr.lo) / (rr.hi - rr.lo))));
      where = ` · ${up >= 95 ? `at its ${N}-day high` : up <= 5 ? `at its ${N}-day low` : `${up}% up its ${N}-day range`}`;
    }
    const lbs = el('div', { class: 'lbs' + (rr ? ' scaled' : '') });
    lbs.append(el('div', { class: 'lb mid' }, `now ${MW.usd(last)} · centre ${MW.usd(h.center)}${where}`));
    parts.push(bar('w', lo, hi), bar('l', h.lo68, h.hi68), at('c', h.center), at('n', last), lbs);
    box.classList.toggle('has-r', !!rr);
    box.append(...parts);
    const key = ((D.meta && D.meta.id) || S.CUR_ID) + '|' + H;
    if (key !== LADDER_KEY) { LADDER_KEY = key; replay(box, 'eg-grow'); }
  }
  // ---------- detail tabs on phones: a sideways-scrolling row ----------
  function tabEdges() {
    const tabRow = document.querySelector('.eg-tablist');
    if (!tabRow) return;
    const max = tabRow.scrollWidth - tabRow.clientWidth;
    tabRow.classList.toggle('more-l', tabRow.scrollLeft > 2);
    tabRow.classList.toggle('more-r', max - tabRow.scrollLeft > 2);
  }
  function tabIntoView(b, instant) { // scroll only the tab row (not the page) so the chosen tab is fully visible
    const tabRow = document.querySelector('.eg-tablist');
    if (!tabRow || tabRow.scrollWidth <= tabRow.clientWidth) { tabEdges(); return; }
    const l = b.offsetLeft - tabRow.offsetLeft, r = l + b.offsetWidth, pad = 24;
    let to = tabRow.scrollLeft;
    if (l - pad < to) to = l - pad; else if (r + pad > to + tabRow.clientWidth) to = r + pad - tabRow.clientWidth;
    tabRow.scrollTo({ left: Math.max(0, to), behavior: instant || calm.matches ? 'auto' : 'smooth' });
    tabEdges();
  }
  {
    const tabRow = document.querySelector('.eg-tablist');
    tabRow.addEventListener('scroll', tabEdges, { passive: true });
    window.addEventListener('resize', tabEdges);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(tabEdges);
  }
  // ---------- detail tabs: the tab row sticks to the top while the card is on screen ----------
  // CSS does the sticking; the script only says where (right under the top bar on computers, where that bar is sticky;
  // the top of the screen on phones, where it scrolls away) and marks the row "stuck" so it gets a background and a hairline.
  const TAB_HEAD = document.querySelector('.eg-tabhead'), TAB_SENTRY = document.querySelector('.eg-tabsentry');
  function stickTop() { return TAB_HEAD ? parseFloat(getComputedStyle(TAB_HEAD).top) || 0 : 0; }
  function tabHeadStuck() { // where the row would be without sticking (8px above the marker, see the CSS margin) is above its sticky line
    if (!TAB_HEAD || !TAB_SENTRY || !TAB_HEAD.offsetParent) return false;
    return TAB_SENTRY.getBoundingClientRect().top - 8 < stickTop() - 1;
  }
  function tabHeadToTop() {
    const d = TAB_SENTRY.getBoundingClientRect().top - 8 - stickTop();
    if (d < 0) { barHoldUntil = performance.now() + 400; window.scrollTo({ top: window.scrollY + d, behavior: 'auto' }); }
  }
  if (TAB_HEAD) {
    const bar = document.querySelector('.eg-bar');
    const setStick = () => { // the top bar's bottom edge plus a small gap while it is stuck and shown, else 0 (also while it is
      // folded into the round button on phones: the button shares the top line with the tab row and the floating switches)
      // (the safe-area inset is added in the CSS, so it is left out here: --eg-bar-top is the bar's gap without it)
      const cs = bar && getComputedStyle(bar);
      const shown = cs && cs.position === 'sticky' && !document.body.classList.contains('eg-bar-min');
      const v = shown ? Math.round((parseFloat(cs.getPropertyValue('--eg-bar-top')) || 0) + bar.offsetHeight + 8) : 0;
      document.documentElement.style.setProperty('--eg-stick', v + 'px');
    };
    let ticking = false;
    const update = () => { ticking = false; TAB_HEAD.classList.toggle('stuck', tabHeadStuck()); };
    const soon = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };
    setStick(); update();
    window.addEventListener('scroll', soon, { passive: true });
    window.addEventListener('resize', () => { setStick(); soon(); });
    if (bar && window.ResizeObserver) new ResizeObserver(() => { setStick(); soon(); }).observe(bar);
    document.addEventListener('eg:bar', () => { setStick(); soon(); setTimeout(soon, 420); }); // again once the slide has ended
  }

  // ---------- chart card: floating 1 / 3 / 5 day switch ----------
  // Shown while the chart card is on screen but its top (with the forecast card's switch above it) has scrolled away.
  {
    const hz = document.getElementById('pc-hz'), card = document.getElementById('pc-card');
    if (hz && card) {
      let ticking = false;
      const update = () => {
        ticking = false;
        if (!hz.offsetParent) { hz.classList.remove('on'); return; }
        const line = parseFloat(getComputedStyle(hz).top) || 0, r = card.getBoundingClientRect();
        const on = r.top < line - 4 && r.bottom > line + 120;
        if (on !== hz.classList.contains('on')) {
          hz.classList.toggle('on', on); hz.setAttribute('aria-hidden', String(!on));
          hz.querySelectorAll('button').forEach((b) => b.tabIndex = on ? 0 : -1);
        }
      };
      const soon = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };
      window.addEventListener('scroll', soon, { passive: true });
      window.addEventListener('resize', soon);
      document.querySelectorAll('#pc-view button').forEach((b) => b.addEventListener('click', () => setTimeout(soon, 0)));
      soon();
    }
  }

  // ---------- track record: floating 1 / 3 / 5 day switch ----------
  // Every card on the Track record page follows the horizon, so the switch floats from when the page's own switch has
  // scrolled under the top bar until the last card leaves the screen.
  {
    const hz = document.getElementById('tr-hz'), body = document.getElementById('tr-body');
    const own = document.querySelector('.eg-view[data-view="record"] .eg-pagehead .seg');
    if (hz && body && own) {
      let ticking = false;
      const update = () => {
        ticking = false;
        let on = false;
        if (hz.offsetParent) {
          const line = parseFloat(getComputedStyle(hz).top) || 0;
          on = own.getBoundingClientRect().bottom < line && body.getBoundingClientRect().bottom > line + 120;
        }
        if (on !== hz.classList.contains('on')) {
          hz.classList.toggle('on', on); hz.setAttribute('aria-hidden', String(!on));
          hz.querySelectorAll('button').forEach((b) => b.tabIndex = on ? 0 : -1);
        }
      };
      const soon = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };
      window.addEventListener('scroll', soon, { passive: true });
      window.addEventListener('resize', soon);
      document.addEventListener('mw:render', () => setTimeout(soon, 0));
      new MutationObserver(soon).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
      soon();
    }
  }

  // ---------- key levels on a price scale ----------
  // Levels as ticks on a vertical price scale (red resistance, green support), the live price as a dashed line with
  // a pill, and the forecast range for the chosen horizon as a shaded bar: dark = likely (68%), light = possible
  // (90%). A level's dot says whether the range reaches it. Labels are spread out so close levels stay readable.
  const SVGNS = 'http://www.w3.org/2000/svg';
  const sv = (tag, attrs = {}, text) => { const n = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v); if (text != null) n.textContent = text; return n; };
  let LVZ_KEY = '';
  function lvzHighlight(i) {
    document.querySelectorAll('#eg-lvz .lvz-l').forEach((g) => g.classList.toggle('hl', g.dataset.i === String(i)));
    [...$('levels').rows].forEach((tr, k) => tr.classList.toggle('hl', k === i));
  }
  $('levels').addEventListener('mouseover', (e) => { const tr = e.target.closest('tr'); if (tr) lvzHighlight(tr.rowIndex); });
  $('levels').addEventListener('mouseleave', () => lvzHighlight(-1));
  function drawLevelViz(D, H) {
    const fig = $('eg-lvz-fig'), box = $('eg-lvz');
    const lv = (D && D.forecast && D.forecast.levels) || [], last = D && D.price && D.price.last;
    fig.hidden = !lv.length || last == null;
    if (fig.hidden) return;
    const W = Math.round(box.clientWidth);
    if (!W) return; // tab not visible yet: drawn when it opens
    const h = D.forecast.horizons && D.forecast.horizons[H];
    const rows = [...lv, { label: 'Live price', price: last, kind: 'now' }].sort((a, b) => b.price - a.price); // same order as the table
    const vals = rows.map((r) => r.price).concat(h ? [h.lo90, h.hi90] : []).filter(Number.isFinite);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    const pad = (hi - lo) * 0.05 || last * 0.01; lo -= pad; hi += pad;
    const Hh = Math.max(240, rows.length * 30 + 24), top = 12, bot = Hh - 12;
    const y = (v) => top + (hi - v) / (hi - lo) * (bot - top);
    const nowW = 68, bandX = nowW + 14, bandW = 16, tickEnd = bandX + bandW + 18, labelX = tickEnd + 20;
    const svg = sv('svg', { viewBox: `0 0 ${W} ${Hh}`, width: W, height: Hh, class: 'lvz', 'aria-hidden': 'true' });
    svg.append(sv('line', { x1: bandX + bandW / 2, x2: bandX + bandW / 2, y1: top, y2: bot, class: 'lvz-axis' }));
    if (h && h.lo90 != null) svg.append(
      sv('rect', { x: bandX, y: y(h.hi90), width: bandW, height: y(h.lo90) - y(h.hi90), class: 'lvz-b90' }),
      sv('rect', { x: bandX, y: y(h.hi68), width: bandW, height: y(h.lo68) - y(h.hi68), class: 'lvz-b68' }),
      sv('line', { x1: bandX - 3, x2: bandX + bandW + 3, y1: y(h.center), y2: y(h.center), class: 'lvz-c' }));
    const yn = y(last);
    svg.append(sv('line', { x1: nowW, x2: tickEnd + 6, y1: yn, y2: yn, class: 'lvz-now' })); // stops before the labels
    // spread labels: at least 22 px apart, kept inside the drawing
    const items = rows.map((r, i) => ({ r, i, yt: y(r.price) })).filter((it) => it.r.kind !== 'now');
    let prev = -Infinity;
    for (const it of items) { it.yl = Math.max(it.yt, prev + 22, top + 4); prev = it.yl; }
    for (let k = items.length - 1; k >= 0; k--) items[k].yl = Math.min(items[k].yl, k === items.length - 1 ? bot - 2 : items[k + 1].yl - 22);
    items.forEach((it, k) => {
      const r = it.r, res = r.kind !== 'support';
      const in68 = h && r.price >= h.lo68 && r.price <= h.hi68, in90 = h && r.price >= h.lo90 && r.price <= h.hi90;
      const g = sv('g', { class: `lvz-l ${res ? 'lvz-res' : 'lvz-sup'}${h && !in90 ? ' lvz-far' : ''}`, 'data-i': it.i });
      g.style.setProperty('--i', k);
      const pct = 100 * (r.price / last - 1);
      const t = sv('text', { x: labelX, y: it.yl + 4, class: 'lvz-t' });
      t.append(sv('tspan', { class: 'lvz-arrow' }, res ? '▲ ' : '▼ '), sv('tspan', {}, r.label + ' '), sv('tspan', { class: 'lvz-p' }, MW.usd(r.price)), sv('tspan', { class: 'lvz-d', dx: 6 }, `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`));
      g.append(sv('line', { x1: bandX - 4, x2: tickEnd, y1: it.yt, y2: it.yt, class: 'lvz-tick' }),
        sv('path', { d: `M${tickEnd} ${it.yt} L${labelX - 6} ${it.yl}`, class: 'lvz-lead' }),
        sv('circle', { cx: tickEnd, cy: it.yt, r: 3.5, class: in68 ? 'lvz-dot' : in90 ? 'lvz-ring' : 'lvz-mute' }), t);
      g.addEventListener('mouseenter', () => lvzHighlight(it.i));
      g.addEventListener('mouseleave', () => lvzHighlight(-1));
      svg.append(g);
    });
    const pill = sv('g', { class: 'lvz-nowp' }), round = window.matchMedia('(max-width: 760px)').matches ? 11 : 4;
    pill.append(sv('rect', { x: 0, y: yn - 11, width: nowW, height: 22, rx: round }), sv('text', { x: nowW / 2, y: yn + 4, 'text-anchor': 'middle' }, MW.usd(last)));
    svg.append(pill);
    const key = ((D.meta && D.meta.id) || S.CUR_ID) + '|' + H;
    if (key !== LVZ_KEY && !calm.matches) svg.classList.add('lvz-in');
    LVZ_KEY = key;
    box.replaceChildren(svg);
    // drop the distance from a label that would run past the edge
    svg.querySelectorAll('.lvz-t').forEach((t) => { if (t.getBBox().x + t.getBBox().width > W) t.lastChild.remove(); });
    const up = items.filter((it) => it.r.price > last).pop(), dn = items.find((it) => it.r.price < last);
    const near = [up && `nearest resistance ${up.r.label} at ${MW.usd(up.r.price)}`, dn && `nearest support ${dn.r.label} at ${MW.usd(dn.r.price)}`].filter(Boolean).join(', ');
    $('eg-lvz-cap').textContent = `${near ? near.charAt(0).toUpperCase() + near.slice(1) + '. ' : ''}${h ? `Bar: where the ${H}-day close is likely (dark, 68%) or possible (light, 90%). ● inside the likely range · ○ inside the wider range · faded: beyond it.` : ''}`;
  }

  // ---------- track record at a glance ----------
  // 1) bars per measure against its target (backtest and, once scored, published); 2) every recent forecast as a
  // range bar with a dot where the price closed, backtest first and the site's own published forecasts after;
  // 3) per-signal hit rates against the coin-flip line.
  let TRV_KEY = '';
  function trvRow(box, label, sub, rows, tgt, verdict, i) {
    const r = el('div', { class: 'trv-row' }), lb = el('div', { class: 'lb' }, label);
    if (sub) lb.append(el('small', {}, sub));
    const bars = el('div', { class: 'trv-bars' });
    bars.style.setProperty('--i', i);
    for (const x of rows) {
      const b = el('div', { class: 'trv-bar' + (x.pub ? ' pub' : '') + (x.v == null ? ' empty' : '') + (x.cls ? ' ' + x.cls : '') });
      const v = x.v == null ? null : Math.max(0, Math.min(100, x.v)), lab = el('b', {}, x.txt);
      if (v != null) { const f = el('i'); f.style.width = v + '%'; b.append(f); lab.style.left = v + '%'; if (v > 72) lab.classList.add('inside'); } // long bars carry their number inside
      b.append(lab);
      bars.append(b);
    }
    if (tgt != null) { const t = el('div', { class: 'trv-tgt' }); t.style.left = tgt + '%'; t.append(el('span', {}, tgt + '%')); bars.append(t); }
    r.append(lb, bars, verdict);
    box.append(r);
  }
  function drawTrackViz(D, H) {
    const card = $('eg-trv'), t = D && D.track;
    card.hidden = !t || !t.backtest;
    if (card.hidden) return;
    const B = (t.backtest && t.backtest[H]) || {}, L = (t.live && t.live[H]) || {};
    const pc = (a, b) => (b ? 100 * a / b : null), f0 = (v) => (v == null ? '—' : Math.round(v) + '%');
    const key = ((D.meta && D.meta.id) || S.CUR_ID) + '|' + H;
    card.classList.toggle('trv-in', key !== TRV_KEY && !calm.matches);
    TRV_KEY = key;

    // 1) scorecard
    const sc = $('eg-trv-score'); sc.replaceChildren();
    const k = el('p', { class: 'trv-key' });
    k.innerHTML = `<span><i></i>Backtest (${B.n || 0})</span><span><i class="pub"></i>Published (${L.n || 0})</span><span>│ target</span>`;
    sc.append(k);
    const verdict = (txt, why, cls) => { const v = el('div', { class: 'trv-verdict ' + (cls || '') }, txt); if (why) v.append(el('small', {}, why)); return v; };
    const judge = (v, tgt, kind) => {
      if (v == null) return verdict('—', 'not enough forecasts yet');
      if (kind === 'dir') return v >= 55 ? verdict('Has an edge', `${Math.round(v - 50)} points above a coin flip`, 'up') : v <= 45 ? verdict('Worse than a coin flip', `${Math.round(50 - v)} points below`, 'down') : verdict('About a coin flip', 'no reliable direction', 'flat');
      const d = v - tgt;
      return Math.abs(d) <= 4 ? verdict('Sized about right', `${d >= 0 ? '+' : ''}${Math.round(d)} points from target`, 'up') : d > 0 ? verdict('A little wide', `${Math.round(d)} points above target`, 'flat') : verdict('Too narrow', `${Math.round(-d)} points below target`, 'down');
    };
    const pubNote = L.n ? null : (t.open || []).filter((f) => f.h === H).map((f) => f.target).sort()[0];
    const rowsFor = (bv, lv) => [{ v: bv, txt: f0(bv) }, { v: lv, txt: lv == null ? (pubNote ? `first result ${MW.dayName(pubNote)}` : 'not scored yet') : f0(lv), pub: true }];
    const dirB = pc(B.dirHit, B.dirN), dirL = pc(L.dirHit, L.dirN);
    const usePub = (L.n || 0) >= 20; // verdicts read the published record once it has 20 forecasts, the backtest until then
    const basis = (v) => { const sm = v.querySelector('small'); if (sm) sm.textContent += (sm.textContent ? ' · ' : '') + (usePub ? 'published' : 'backtest'); return v; };
    trvRow(sc, 'Direction right', 'up or down called correctly', rowsFor(dirB, dirL), 50, basis(judge(usePub ? dirL : dirB, 50, 'dir')), 0);
    const i68B = pc(B.in68, B.n), i68L = pc(L.in68, L.n);
    trvRow(sc, 'Inside the likely range', 'close within the 68% range', rowsFor(i68B, i68L), 68, basis(judge(usePub ? i68L : i68B, 68)), 1);
    const i90B = pc(B.in90, B.n), i90L = pc(L.in90, L.n);
    trvRow(sc, 'Inside the wide range', 'close within the 90% range', rowsFor(i90B, i90L), 90, basis(judge(usePub ? i90L : i90B, 90)), 2);
    { // average miss vs assuming no change: shorter is better
      const m = usePub && L.mae != null ? L : B;
      if (m.mae != null && m.maeNaive != null) {
        const top = Math.max(m.mae, m.maeNaive) * 1.15;
        const better = m.mae < m.maeNaive * 0.97, worse = m.mae > m.maeNaive * 1.03;
        trvRow(sc, 'Average miss', `${m === L ? 'published' : 'backtest'}: forecast vs "no change"`,
          [{ v: 100 * m.mae / top, txt: `${m.mae.toFixed(2)}% forecast`, cls: 'pub' }, { v: 100 * m.maeNaive / top, txt: `${m.maeNaive.toFixed(2)}% no change` }], null,
          better ? verdict('Forecast helps', 'misses less than "no change"', 'up') : worse ? verdict('No better than "no change"', '', 'down') : verdict('Same as "no change"', 'shorter bar is better', 'flat'), 3);
      }
    }

    // 2) timeline: backtest forecasts, then the published ones (scored and pending)
    const box = $('eg-trv-tl'), W = Math.round(box.clientWidth);
    const pts = (t.backtest.pts && t.backtest.pts[H]) || [];
    const pub = [...(t.recent || []).filter((f) => f.h === H), ...(t.open || []).filter((f) => f.h === H)].sort((a, b) => (a.d0 < b.d0 ? -1 : 1));
    const items = pts.map(([d0, p0, c, lo68, hi68, lo90, hi90, actual]) => ({ d0, p0, c, lo68, hi68, lo90, hi90, actual }))
      .concat(pub.map((f) => ({ ...f, pub: true })));
    $('eg-trv-tl-note').textContent = pts.length
      ? `Each bar is one ${H}-day forecast: its likely and wide range, as a move from the price when it was made, and a dot where the price actually closed ${H} session${H > 1 ? 's' : ''} later. Last ${pts.length} backtest forecasts${pub.length ? `, then the site's own published ones` : ''}.`
      : 'The timeline appears after the next site update.';
    box.replaceChildren(); $('eg-trv-legend').hidden = !items.length;
    if (W && items.length) {
      const mv = (v, p0) => 100 * (v / p0 - 1);
      const ext = Math.max(...items.flatMap((f) => [mv(f.lo90, f.p0), mv(f.hi90, f.p0), f.actual != null ? mv(f.actual, f.p0) : 0]).map(Math.abs).filter(Number.isFinite), 0.5);
      const step = ext > 12 ? 5 : ext > 6 ? 2 : ext > 3 ? 1 : 0.5, lim = Math.ceil(ext / step) * step;
      const Hh = 220, padL = 40, padR = 6, top = 18, bot = Hh - 24;
      const gapSlots = pub.length && pts.length ? 1.5 : 0, n = items.length + gapSlots;
      const slot = (W - padL - padR) / n, bw = Math.max(2, Math.min(10, slot * 0.62));
      const y = (pct) => top + (lim - pct) / (2 * lim) * (bot - top);
      const svg = sv('svg', { viewBox: `0 0 ${W} ${Hh}`, width: W, height: Hh, role: 'img', 'aria-label': `${items.length} forecasts and where the price closed` });
      for (let g = -lim; g <= lim + 1e-9; g += step) {
        svg.append(sv('line', { x1: padL, x2: W - padR, y1: y(g), y2: y(g), class: Math.abs(g) < 1e-9 ? 'zero' : 'grid' }), sv('text', { x: padL - 6, y: y(g) + 4, 'text-anchor': 'end', class: 'ax' }, `${g > 0 ? '+' : ''}${+g.toFixed(1)}%`));
      }
      const x0 = (i) => padL + (i + (i >= pts.length ? gapSlots : 0) + 0.5) * slot;
      if (pub.length) {
        const xs = x0(pts.length) - slot / 2 - (gapSlots ? slot * 0.4 : 0);
        svg.append(sv('rect', { x: xs, y: top - 14, width: W - padR - xs, height: bot - top + 14, class: 'pubbg' }), sv('text', { x: W - padR - 3, y: top - 4, 'text-anchor': 'end', class: 'ax' }, 'Published'));
      }
      items.forEach((f, i) => {
        const cx = x0(i), g = sv('g', { class: 'f' + (f.actual == null ? ' pend' : '') });
        g.style.setProperty('--i', i);
        const a = f.actual != null ? mv(f.actual, f.p0) : null;
        const res = a == null ? 'pending' : f.actual >= f.lo68 && f.actual <= f.hi68 ? 'in' : f.actual >= f.lo90 && f.actual <= f.hi90 ? 'mid' : 'out';
        const s = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;
        g.append(sv('title', {}, `${f.pub ? 'Published' : 'Backtest'} · made ${MW.dayName(f.d0)}${f.target ? ` for ${MW.dayName(f.target)}` : ''}: likely ${s(mv(f.lo68, f.p0))} to ${s(mv(f.hi68, f.p0))}, ${a == null ? 'pending' : `closed ${s(a)} (${res === 'in' ? 'inside the likely range' : res === 'mid' ? 'inside the wide range' : 'outside both'})`}`),
          sv('rect', { x: cx - bw / 2, y: y(mv(f.hi90, f.p0)), width: bw, height: Math.max(1, y(mv(f.lo90, f.p0)) - y(mv(f.hi90, f.p0))), class: 'r90' }),
          sv('rect', { x: cx - bw / 2, y: y(mv(f.hi68, f.p0)), width: bw, height: Math.max(1, y(mv(f.lo68, f.p0)) - y(mv(f.hi68, f.p0))), class: 'r68' }));
        if (a != null) g.append(sv('circle', { cx, cy: y(Math.max(-lim, Math.min(lim, a))), r: Math.max(2.4, Math.min(4, bw * 0.45)), class: 'd ' + res }));
        svg.append(g);
      });
      if (pts.length) {
        svg.append(sv('text', { x: x0(0) - bw / 2, y: Hh - 6, class: 'ax' }, MW.dayName(pts[0][0])));
        svg.append(sv('text', { x: x0(pts.length - 1) + bw / 2, y: Hh - 6, 'text-anchor': 'end', class: 'ax' }, MW.dayName(pts[pts.length - 1][0])));
      }
      box.append(svg);
    }

    // 3) signals
    const sigBox = $('eg-trv-sig'); sigBox.replaceChildren();
    const names = { trend: 'Trend', momentum: 'Momentum', mtf: 'Timeframes', rsi: 'RSI', news: 'News', weather: 'Weather' };
    const sigs = Object.entries((L.n >= 20 ? L.signals : B.signals) || {}).filter(([, v]) => v && v[1] >= 10);
    $('eg-trv-sig-wrap').hidden = !sigs.length;
    sigs.sort((a, b) => b[1][0] / b[1][1] - a[1][0] / a[1][1]).forEach(([id, [hit, tot]], i) => {
      const v = 100 * hit / tot;
      trvRow(sigBox, names[id] || id, `${tot} times it pointed a way`, [{ v, txt: Math.round(v) + '%' }], 50,
        v >= 55 ? verdict('Useful', '', 'up') : v <= 45 ? verdict('Misleading', '', 'down') : verdict('Coin flip', '', 'flat'), i);
    });
  }

  function drawEdge(D, H) {
    const bt = D.track && D.track.backtest && D.track.backtest[H], lv = D.track && D.track.live && D.track.live[H];
    const p = $('eg-edge');
    const parts = [];
    if (bt && bt.dirN >= 20) parts.push(`in the backtest ${Math.round(100 * bt.dirHit / bt.dirN)}% of ${bt.dirN}`);
    if (lv && lv.dirN >= 20) parts.push(`published ${Math.round(100 * lv.dirHit / lv.dirN)}% of ${lv.dirN}`);
    p.textContent = parts.length
      ? `The lean pointed the right way ${parts.join(', ')} (50% is a coin flip). The ranges are the tested part: treat the lean as context.`
      : 'Too few scored forecasts to judge the lean yet: treat it as context. The ranges are the tested part.';
  }
  // When the model, the AI analyst and the timeframe reading point different ways: one tile per signal (tap to see
  // where it comes from) and one plain line on what that means for a trade.
  function drawDisagree(D) {
    const f = D.forecast || {}, sigs = [];
    const m = dirOf(f.score);
    sigs.push({ k: 'Model', d: m, v: m > 0 ? 'Leans up' : m < 0 ? 'Leans down' : 'Neutral', go: 'model' });
    const a = D.ai && D.ai.stance && D.ai.status !== 'off' && D.ai.status !== 'pending' && D.ai.status !== 'error' ? D.ai.stance : null;
    if (a) { const d = a === 'bullish' ? 1 : a === 'bearish' ? -1 : 0; sigs.push({ k: 'AI analyst', d, v: a.charAt(0).toUpperCase() + a.slice(1), go: 'ai' }); }
    const v = D.mtf && D.mtf.verdict;
    if (v && v.title && v.id !== 'none') sigs.push({ k: 'Timeframes', d: Math.sign(v.dir || 0), v: v.title, go: 'tf' });
    const show = new Set(sigs.map((x) => x.d)).size > 1 && sigs.length > 1;
    $('eg-disagree').hidden = !show;
    if (!show) return;
    const box = $('eg-dis-sigs'); box.replaceChildren();
    for (const x of sigs) {
      const cls = x.d > 0 ? 'up' : x.d < 0 ? 'down' : 'flat';
      const b = el('button', { type: 'button', class: 'eg-dis-sig ' + cls, title: `Show the ${x.k.toLowerCase()} reading` });
      const val = el('span', { class: 'v' }); val.append(el('i', { 'aria-hidden': 'true' }, x.d > 0 ? '▲' : x.d < 0 ? '▼' : '◆'), document.createTextNode(x.v));
      b.append(el('span', { class: 'k' }, x.k), val);
      b.addEventListener('click', () => disGo(x.go));
      box.append(b);
    }
    const name = (x) => (x.k === 'Model' ? 'the model' : x.k === 'AI analyst' ? 'the AI analyst' : 'the timeframes');
    const ups = sigs.filter((x) => x.d > 0), downs = sigs.filter((x) => x.d < 0), flats = sigs.filter((x) => !x.d);
    const list = (xs) => xs.map(name).join(' and ');
    let head, tip;
    if (ups.length && downs.length) {
      head = 'Signals point opposite ways';
      tip = `${cap(list(ups))} ${ups.length > 1 ? 'point' : 'points'} up, ${list(downs)} down. There is no edge in either direction: the forecast range is the safer guide. Wait for them to line up, or trade smaller.`;
    } else {
      const one = ups.length ? ups : downs, way = ups.length ? 'up' : 'down';
      head = 'No clear direction';
      tip = `Only ${list(one)} ${one.length > 1 ? 'point' : 'points'} ${way}; ${list(flats)} ${flats.length > 1 ? 'see' : 'sees'} no clear direction. Treat it as a weak hint, not a signal to trade.`;
    }
    $('eg-dis-h').textContent = head;
    $('eg-disagree-t').textContent = tip;
  }
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  function disGo(go) {
    const spot = (n) => { if (!n) return; n.scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth', block: 'center' }); n.classList.remove('eg-flash'); void n.offsetWidth; n.classList.add('eg-flash'); };
    if (go === 'model') spot($('bias').closest('.eg-lean') || $('bias'));
    else if (go === 'ai') spot($('ai-card'));
    else { const t = $('fc-tf'); if (t && !t.hidden && t.offsetParent) spot(t.closest('section')); else { setTab('tf'); spot($('p-tf')); } }
  }
  function drawPulse(D) {
    const p = $('eg-pulse'), t = $('eg-pulse-t');
    if (!D || !D.generatedAt) { p.className = 'eg-pulse'; t.textContent = 'No data yet'; return; }
    const age = (Date.now() - Date.parse(D.generatedAt)) / 60000;
    const stale = age > 15 || (D.price && D.price.stale);
    p.className = 'eg-pulse ' + (stale ? 'stale' : D.market === 'open' ? 'live' : '');
    const mk = D.market === 'open' ? 'Live' : D.market === 'break' ? 'Daily break' : 'Market closed';
    t.textContent = `${stale ? 'Data ' + Math.round(age) + ' min old' : mk + ' · ' + MW.ago(D.generatedAt)}`;
    p.title = $('status').textContent;
  }
  setInterval(() => drawPulse(S.DATA), 15000);

  // ---------- AI analyst: short by default, full note on request ----------
  $('eg-why').addEventListener('click', () => {
    const c = $('ai-card'), on = !c.classList.contains('full');
    c.classList.toggle('full', on);
    $('eg-why').setAttribute('aria-expanded', String(on));
    $('eg-why').textContent = on ? 'Show less' : 'Why? Read the full note';
  });

  // ---------- news filter ----------
  let NEWS_F = get('eg-newsf', 'all');
  function drawNewsFilter() {
    const lis = [...$('news').children];
    const kind = (li) => { const c = li.querySelector('.chip'); if (!c) return 'neutral'; if (li.classList.contains('off')) return 'off'; return c.classList.contains('up') ? 'bull' : c.classList.contains('down') ? 'bear' : 'neutral'; };
    const n = { all: lis.length, bull: 0, bear: 0, neutral: 0, off: 0 };
    lis.forEach((li) => { n[kind(li)]++; });
    const opts = [['all', 'All'], ['bull', '▲ Bullish'], ['bear', '▼ Bearish'], ['neutral', 'Neutral'], ['off', 'Not about this market']];
    if (!n[NEWS_F] && NEWS_F !== 'all') NEWS_F = 'all';
    const box = $('eg-news-f'); box.replaceChildren();
    for (const [k, label] of opts) {
      if (k !== 'all' && !n[k]) continue;
      const b = el('button', { type: 'button', 'aria-pressed': String(k === NEWS_F) }, `${label} ${n[k]}`);
      b.addEventListener('click', () => { NEWS_F = k; put('eg-newsf', k); drawNewsFilter(); enter($('news')); });
      box.append(b);
    }
    lis.forEach((li) => { li.hidden = NEWS_F !== 'all' && kind(li) !== NEWS_F; });
    box.hidden = lis.length < 2;
  }

  // ---------- news: stories that arrived since the last refresh of the same market drop in ----------
  let NEWS_SEEN = { id: null, keys: null };
  function markNewNews(D, mark) {
    const id = (D && D.meta && D.meta.id) || S.CUR_ID, lis = [...$('news').children];
    const keyOf = (li) => { const a = li.querySelector('a'); return a ? a.getAttribute('href') + '|' + a.textContent : null; };
    const same = NEWS_SEEN.id === id && NEWS_SEEN.keys;
    if (mark && same && !calm.matches) lis.forEach((li) => { const k = keyOf(li); if (k && !NEWS_SEEN.keys.has(k)) li.classList.add('eg-new'); });
    const keys = same ? NEWS_SEEN.keys : new Set();
    lis.forEach((li) => { const k = keyOf(li); if (k) keys.add(k); });
    NEWS_SEEN = { id, keys };
  }

  // ---------- track record: counts instead of percentages while the published sample is small ----------
  function drawTrackSmall(D, H) {
    const L = D.track && D.track.live && D.track.live[H], note = $('eg-tr-small');
    note.hidden = true;
    const meta = D.meta || { id: 'NATGAS' };
    $('eg-tr-sub').textContent = `${nameOf(meta)} · how the ${H}-day forecast has done.`;
    if (!L || !L.n || L.n >= 20) return;
    const rows = [...$('track-stats').querySelectorAll('tr')].slice(1);
    const vals = [[L.dirHit, L.dirN], [L.in68, L.n], [L.in90, L.n]];
    vals.forEach(([a, b], i) => { const cell = rows[i] && rows[i].children[1]; const bb = cell && cell.querySelector('b'); if (bb && b) { bb.textContent = `${a} of ${b}`; bb.className = 'small-n'; } });
    note.hidden = false;
    note.textContent = `Only ${L.n} published forecast${L.n > 1 ? 's have' : ' has'} been scored for ${H} day${H > 1 ? 's' : ''}, so the Published column shows counts. Percentages appear after 20; until then the Backtest column is the better guide.`;
  }

  // ---------- Plan a trade drawer ----------
  const drawer = $('eg-drawer'), planBtn = $('eg-plan');
  // On wide screens the panel sits beside the page (body.eg-plan-open makes room on the right); the charts are
  // redrawn for the new width once the slide has finished. Narrower screens keep the floating panel / bottom sheet.
  let relayT;
  const relayout = () => { clearTimeout(relayT); relayT = setTimeout(() => window.dispatchEvent(new Event('resize')), 260); };
  const scrim = $('eg-scrim');
  let closeT = null, onCloseEnd = null;
  function stopClosing() {
    clearTimeout(closeT); closeT = null;
    if (onCloseEnd) drawer.removeEventListener('animationend', onCloseEnd);
    onCloseEnd = null;
    drawer.classList.remove('out'); scrim.classList.remove('out');
  }
  function openDrawer() {
    stopClosing();
    drawer.style.translate = ''; scrim.style.opacity = '';
    drawer.hidden = false; scrim.hidden = false; planBtn.setAttribute('aria-expanded', 'true');
    document.body.classList.add('eg-plan-open'); relayout();
    drawer.focus({ preventScroll: true });
    syncDrawer(); drawLines();
  }
  function closeDrawer(focusBack = true) {
    if (drawer.hidden || drawer.classList.contains('out')) return;
    planBtn.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('eg-plan-open'); relayout(); // the page slides back while the panel leaves
    const finish = () => { stopClosing(); drawer.hidden = true; scrim.hidden = true; drawer.style.translate = ''; scrim.style.opacity = ''; drawLines(); };
    if (calm.matches) finish();
    else {
      drawer.classList.add('out'); scrim.classList.add('out');
      onCloseEnd = (e) => { if (e.target === drawer) finish(); };
      drawer.addEventListener('animationend', onCloseEnd);
      closeT = setTimeout(finish, 500);
    }
    if (focusBack) planBtn.focus({ preventScroll: true });
  }
  planBtn.addEventListener('click', () => (drawer.hidden || drawer.classList.contains('out') ? openDrawer() : closeDrawer()));
  scrim.addEventListener('click', () => closeDrawer());
  { const top = drawer.querySelector('.eg-drawer-top'); drawer.addEventListener('scroll', () => top.classList.toggle('stuck', drawer.scrollTop > 2), { passive: true }); } // hairline under the header once the form scrolls under it
  // phones: drag the sheet down by its grabber or header to close it; let go early and it springs back
  {
    const sheet = window.matchMedia('(max-width: 760px)');
    let drag = null;
    const start = (e) => {
      if (!sheet.matches || drawer.hidden || drawer.classList.contains('out') || e.target.closest('button, a, input, select')) return;
      drag = { y: e.clientY, t: e.timeStamp, dy: 0, v: 0, id: e.pointerId };
      drawer.setPointerCapture(e.pointerId); drawer.classList.add('dragging');
    };
    drawer.querySelectorAll('.eg-grab, .eg-drawer-h').forEach((n) => n.addEventListener('pointerdown', start));
    drawer.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dy = Math.max(0, e.clientY - drag.y), dt = e.timeStamp - drag.t;
      if (dt > 0) drag.v = (dy - drag.dy) / dt;
      drag.dy = dy; drag.t = e.timeStamp;
      drawer.style.translate = `0 ${dy}px`;
      scrim.style.opacity = String(1 - Math.min(1, dy / Math.max(1, drawer.offsetHeight)));
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const { dy, v } = drag; drag = null;
      drawer.classList.remove('dragging');
      if (dy > Math.min(140, drawer.offsetHeight * 0.25) || v > 0.6) closeDrawer(false);
      else { drawer.style.translate = ''; scrim.style.opacity = ''; }
    };
    drawer.addEventListener('pointerup', end); drawer.addEventListener('pointercancel', end);
  }
  $('eg-drawer-x').addEventListener('click', () => closeDrawer());
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if ($('search').classList.contains('open')) { $('search').classList.remove('open'); return; }
    if (!drawer.hidden) closeDrawer();
  });
  function syncDrawer() {
    const D = S.DATA, meta = (D && D.meta) || { id: S.CUR_ID };
    $('eg-drawer-sub').textContent = `${nameOf(meta)} · XTB · inputs stay in this browser`;
    const n = $('eg-drawer-chart'); n.replaceChildren();
    if (MW.chartView() === 'live') {
      n.append(document.createTextNode('Entry, stop and target are drawn on the Forecast view of the chart. '));
      const b = el('button', { type: 'button', class: 'btn' }, 'Show them on the chart');
      b.addEventListener('click', () => { const v = document.querySelector('#pc-view [data-v="forecast"]'); if (v) v.click(); syncDrawer(); $('pc-card').scrollIntoView({ behavior: 'smooth', block: 'center' }); });
      n.append(b);
    } else n.textContent = 'Entry, stop and target are drawn on the chart while this panel is open.';
  }
  drawer.addEventListener('input', () => setTimeout(drawLines, 0));
  drawer.addEventListener('change', () => setTimeout(drawLines, 0));
  drawer.addEventListener('click', () => setTimeout(drawLines, 0));
  document.querySelectorAll('#pc-view button').forEach((b) => b.addEventListener('click', () => setTimeout(() => { if (!drawer.hidden) syncDrawer(); drawLines(true); }, 0)));
  let LINES_KEY = '';
  function drawLines(force) {
    const D = S.DATA;
    let arr = [];
    if (D && D.price && D.price.last != null) {
      const last = D.price.last;
      if (!drawer.hidden) {
        const num = (id) => { const v = parseFloat(($(id).textContent || '').replace(/[^0-9.]/g, '')); return isFinite(v) && v > 0 ? v : null; };
        const entry = Number($('rk-entry').value) || last, stop = num('rk-stop-out'), tgt = num('rk-tgt-out');
        arr.push({ price: entry, color: '--accent', title: 'Entry', solid: true, width: 2 });
        if (stop) arr.push({ price: stop, color: '--down', title: 'Stop', width: 2 });
        if (tgt) arr.push({ price: tgt, color: '--up', title: 'Target', width: 2 });
      } else {
        const lv = (D.forecast && D.forecast.levels) || [];
        const above = lv.filter((l) => l.price > last).sort((a, b) => a.price - b.price).slice(0, 2);
        const below = lv.filter((l) => l.price < last).sort((a, b) => b.price - a.price).slice(0, 2);
        arr = [...above, ...below].map((l) => ({ price: l.price, color: '--muted', title: l.label }));
      }
    }
    const key = JSON.stringify(arr);
    if (key === LINES_KEY && !force) return;
    LINES_KEY = key; MW.setLines(arr);
  }

  // ---------- markets view: tiles + table ----------
  let MV = get('eg-mv', 'tiles') === 'table' ? 'table' : 'tiles';
  function syncMarketsView() {
    document.querySelectorAll('.eg-seg [data-mv]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mv === MV)));
    $('eg-tiles').hidden = MV !== 'tiles';
    $('ov').hidden = MV !== 'table';
    if (MV === 'table' && !$('ov').open) {
      // open the table without changing app.js's remembered open/closed state for it
      let prev = null; try { prev = localStorage.getItem('ov-open'); } catch { /* none */ }
      $('ov').open = true;
      setTimeout(() => { try { if (prev == null) localStorage.removeItem('ov-open'); else localStorage.setItem('ov-open', prev); } catch { /* ignore */ } }, 60);
    }
  }
  document.querySelectorAll('.eg-seg [data-mv]').forEach((b) => b.addEventListener('click', () => { MV = b.dataset.mv; put('eg-mv', MV); syncMarketsView(); }));
  $('eg-add').addEventListener('click', () => MW.openSearch());
  function drawTiles() {
    const I = S.INDEX; if (!I || !I.markets) return;
    const H = S.H, box = $('eg-tiles'); box.replaceChildren();
    const arrow = (c) => el('span', { class: c === 'u' ? 'up' : c === 'd' ? 'down' : 'flat' }, c === 'u' ? '▲' : c === 'd' ? '▼' : c === 's' ? '◆' : '·');
    for (const m of I.markets) {
      const b = el('button', { type: 'button', class: 'eg-tile', 'aria-current': String(m.id === S.CUR_ID), 'data-card': m.id, 'data-name': nameOf(m) }); // data-card: layout.js keeps its place and size
      const dec = m.decimals != null ? m.decimals : 3;
      const t1 = el('div', { class: 't1' }), nm = el('div');
      nm.append(el('div', { class: 'nm' }, nameOf(m)), el('div', { class: 'sb' }, `${m.id === 'NATGAS' ? 'Henry Hub' : [m.symbol, m.exchange].filter(Boolean).join(' · ')}${m.market ? ' · ' + (m.market === 'open' ? 'open' : m.market === 'break' ? 'daily break' : 'closed') : ''}`));
      t1.append(nm);
      // Telegram muted: a design-system tag with words, not a bare crossed bell (turn it back on from the market's page)
      if (m.tgOff) { const mu = el('span', { class: 'pill eg-tgoff', title: 'Telegram alerts are off for this market. Turn them on from its page.' }); mu.insertAdjacentHTML('beforeend', BELL_OFF_SVG); mu.append('Telegram off'); t1.append(mu); }
      b.append(t1);
      if (m.last == null) {
        b.append(el('div', { class: 'sb' }, m.error ? 'No data: ' + m.error : 'Preparing: data appears within a few minutes.'));
        b.addEventListener('click', () => { MW.select(m.id); setView('market', { focus: true }); });
        box.append(b); continue;
      }
      const px = el('div', { class: 'px' }), pb = el('b'), ptxt = MW.fmt(m.last, dec), pv = TILE_PX[m.id];
      rollDigits(pb, ptxt, pv && pv.txt, pv && pv.v != null && m.last !== pv.v && !calm.matches ? Math.sign(m.last - pv.v) : 0);
      TILE_PX[m.id] = { v: m.last, txt: ptxt };
      const ch = m.changePct;
      px.append(pb, el('span', { class: ch > 0 ? 'up' : ch < 0 ? 'down' : 'flat' }, ch == null ? '' : `${ch > 0 ? '▲' : ch < 0 ? '▼' : ''} ${Math.abs(ch).toFixed(2)}%`));
      b.append(px);
      const h = m.h && m.h[H];
      if (h && h.lo68 != null) {
        const rg = el('div', { class: 'rg' }), r1 = el('div', { class: 'r1' });
        r1.append(el('span', { class: 'flat' }, `${H}-day likely range`), el('span', {}, `${MW.fmt(h.lo68, dec)} – ${MW.fmt(h.hi68, dec)}`));
        const r = m.r20 && m.r20[1] > m.r20[0] ? m.r20 : null;
        if (r) {
          // drawn on the last 20 sessions' range, so the likely range and the price move along it day by day
          let a = Math.min(r[0], h.lo68, m.last), z = Math.max(r[1], h.hi68, m.last);
          const pad = 0.04 * (z - a); a -= pad; z += pad;
          const x = (v) => Math.max(0, Math.min(100, 100 * (v - a) / Math.max(1e-9, z - a)));
          const seg = (tag, p, q) => { const d = el(tag); d.style.left = x(p) + '%'; d.style.width = (x(q) - x(p)) + '%'; return d; };
          const bar = el('div', { class: 'bar on20', title: `Light: the last 20 sessions' low to high · dark: the ${H}-day likely range · dot: the price now` }), dot = el('i');
          dot.style.left = x(m.last) + '%';
          bar.append(seg('s', r[0], r[1]), seg('b', h.lo68, h.hi68), dot);
          const ends = el('div', { class: 'r20' });
          ends.append(el('span', {}, `20-day low ${MW.fmt(r[0], dec)}`), el('span', {}, `high ${MW.fmt(r[1], dec)}`));
          rg.append(r1, bar, ends); b.append(rg);
        } else {
          const bar = el('div', { class: 'bar', title: 'Where today\'s price sits inside the likely range' }), dot = el('i');
          dot.style.left = Math.max(2, Math.min(98, 100 * (m.last - h.lo68) / Math.max(1e-9, h.hi68 - h.lo68))) + '%';
          bar.append(dot); rg.append(r1, bar); b.append(rg);
        }
      }
      if (m.tf && m.tf.l) { const tf = el('div', { class: 'tf' }), a = el('span', { class: 'tfa', 'aria-label': '15 minutes, 1 hour, 1 day' }); for (const c of m.tf.l) a.append(arrow(c)); tf.append(a, el('span', { class: 'flat' }, m.tf.title || '')); b.append(tf); }
      const tags = el('div', { class: 'tags' });
      const st = m.ai && m.ai.stance;
      if (st) tags.append(el('span', { class: 'chip ' + (st === 'bullish' ? 'up' : st === 'bearish' ? 'down' : 'flat') }, 'Analyst ' + st));
      const bits = [];
      if (m.rsi != null) bits.push(`RSI ${Math.round(m.rsi)}${m.rsi >= 70 ? ' overbought' : m.rsi <= 30 ? ' oversold' : ''}`);
      if (h && h.pUp != null) bits.push(`lean ${Math.round(100 * h.pUp)}% higher`);
      if (m.ai && ((m.ai.stance === 'bullish' && m.score < -0.15) || (m.ai.stance === 'bearish' && m.score > 0.15))) bits.push('disagrees with model');
      tags.append(el('span', {}, bits.join(' · ')));
      b.append(tags);
      b.append(m.next ? el('div', { class: 'ev' }, `${m.next.name.replace(/ \(expected date\)/, '')} · ${whenOf(m.next)}`) : el('div', { class: 'ev none' }, 'No scheduled release in the next 9 days'));
      b.addEventListener('click', () => { MW.select(m.id); setView('market', { focus: true }); });
      box.append(b);
    }
    const ms = I.markets, open = ms.filter((m) => m.market === 'open').length, off = ms.filter((m) => m.tgOff).length;
    const nx = ms.filter((m) => m.next).sort((a, b) => ((a.next.at || a.next.date) < (b.next.at || b.next.date) ? -1 : 1))[0];
    // two short lines: the counts, then the next release on its own line
    $('eg-mk-sum').replaceChildren(`${ms.length} market${ms.length > 1 ? 's' : ''} · ${open} open${off ? ` · Telegram off for ${off}` : ''}`,
      ...(nx ? [el('span', { class: 'eg-mk-next' }, `Next: ${nx.next.name.replace(/ \(expected date\)/, '')} (${nameOf(nx)}) · ${whenOf(nx.next)}`)] : []));
  }

  // ---------- alerts: one feed for every market ----------
  const AL_TYPES = [['all', 'All'], ['step', 'Price steps'], ['move', 'Big moves'], ['level', 'Levels'], ['flip', 'Model lean'], ['analyst', 'Analyst'], ['news', 'News'], ['weather', 'Weather'], ['event', 'Events']];
  const AL_ICON = { move: '↗', level: '—', flip: '⇄', analyst: 'AI', event: '◷', news: '≡', weather: '°' };
  let AL_F = get('eg-alf', 'all'), AL_M = get('eg-alm', 'all');
  const FEED = { at: 0, rows: null, busy: false, markets: [] };
  async function loadFeed(force) {
    if (FEED.busy) return;
    const I = S.INDEX;
    if (!I || !I.markets) return;
    if (!force && FEED.rows && Date.now() - FEED.at < 60000) { drawFeed(); return; }
    FEED.busy = true;
    const res = await Promise.all(I.markets.map(async (m) => {
      try {
        let d = null;
        try { d = await MW.peek(`data/m/${m.id}.json`); } catch (e) { if (m.id === 'NATGAS') d = await MW.peek('data/latest.json'); else throw e; }
        return { m, A: d && d.alerts };
      } catch { return { m, A: null, fail: true } }
    }));
    FEED.busy = false; FEED.at = Date.now();
    FEED.markets = res;
    FEED.rows = [];
    for (const r of res) for (const x of (r.A && r.A.log) || []) FEED.rows.push({ ...x, id: r.m.id, name: nameOf(r.m) });
    FEED.rows.sort((a, b) => (a.t < b.t ? 1 : -1));
    document.body.classList.toggle('eg-feed-ok', res.some((r) => !r.fail));
    drawFeed(); drawTgList();
  }
  setInterval(() => { if (document.body.dataset.view === 'alerts' && !document.hidden) loadFeed(true); }, 120000);
  const FEED_SEEN = { ready: false, keys: new Set() };
  const alKey = (r) => `${r.id}|${r.t}|${r.type}|${r.text}`;
  // Last 24 hours by default; "Show older" brings back the rest of the 7 days for this visit.
  let FEED_MORE = false;
  // The market picker is made once and only updated: rebuilding it on every refresh closed the phone's picker wheel
  // (or dropped the choice) when a refresh landed while it was open. The type chips are redrawn next to it.
  let AL_SEL = null, AL_CHIPS = null, AL_OPTS = '';
  function drawFeed() {
    const fbox = $('eg-al-f');
    if (!AL_SEL) {
      AL_CHIPS = el('div', { class: 'eg-alf-chips' });
      AL_SEL = el('select', { 'aria-label': 'Market', class: 'eg-msel' });
      AL_SEL.addEventListener('change', () => { AL_M = AL_SEL.value; put('eg-alm', AL_M); drawFeed(); enter($('eg-feed'), '.eg-feed li, .eg-day'); });
      fbox.replaceChildren(AL_SEL, AL_CHIPS);
    }
    const all = FEED.rows || [];
    const recent = all.filter((r) => Date.now() - Date.parse(r.t) <= 864e5);
    const rows = FEED_MORE ? all : recent;
    const ids = FEED.markets.map((r) => r.m.id + ':' + nameOf(r.m)).join('|');
    if (ids !== AL_OPTS) { // markets changed: rebuild the options only
      AL_OPTS = ids;
      AL_SEL.replaceChildren(el('option', { value: 'all' }, 'All markets'), ...FEED.markets.map((r) => el('option', { value: r.m.id }, nameOf(r.m))));
    }
    const mk = FEED.markets.some((r) => r.m.id === AL_M) ? AL_M : 'all';
    if (AL_SEL.value !== mk) AL_SEL.value = mk;
    const inMk = (r) => mk === 'all' || r.id === mk; // the chip counts follow the chosen market
    const mkRows = rows.filter(inMk);
    AL_CHIPS.replaceChildren();
    for (const [k, label] of AL_TYPES) {
      const n = k === 'all' ? mkRows.length : mkRows.filter((r) => r.type === k).length;
      if (k !== 'all' && !n && k !== AL_F) continue;
      const b = el('button', { type: 'button', 'aria-pressed': String(k === AL_F) }, `${label} ${n}`);
      b.addEventListener('click', () => { AL_F = k; put('eg-alf', k); drawFeed(); enter($('eg-feed'), '.eg-feed li, .eg-day'); });
      AL_CHIPS.append(b);
    }
    const box = $('eg-feed'); box.replaceChildren();
    if (!FEED.rows) {
      const sk = el('ul', { class: 'eg-feed eg-skel', 'aria-hidden': 'true' });
      for (let i = 0; i < 4; i++) { const li = el('li'); li.append(el('span', { class: 'ic' }), el('div', { class: 'tx' }), el('span', { class: 'tm' })); sk.append(li); }
      box.append(el('p', { class: 'sr', role: 'status' }, 'Loading alerts…'), sk);
      return;
    }
    const match = (r) => (AL_F === 'all' || r.type === AL_F) && inMk(r);
    const list = rows.filter(match), nOld = all.filter(match).length - recent.filter(match).length;
    const span = FEED_MORE ? 'the last 7 days' : 'the last 24 hours';
    if (!list.length) { box.append(el('p', { class: 'note' }, rows.length ? `No alerts match this filter in ${span}.` : `No alerts in ${span}.`)); }
    const today = new Date().toDateString(), yest = new Date(Date.now() - 864e5).toDateString();
    let day = '', ul = null;
    for (const r of list.slice(0, 200)) {
      const d = new Date(r.t), ds = d.toDateString();
      if (ds !== day) {
        day = ds;
        const lab = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
        box.append(el('h2', { class: 'eg-day' }, ds === today ? `Today · ${lab}` : ds === yest ? `Yesterday · ${lab}` : lab));
        ul = el('ul', { class: 'eg-feed' }); box.append(ul);
      }
      const li = el('li');
      if (FEED_SEEN.ready && !FEED_SEEN.keys.has(alKey(r))) li.classList.add('eg-new'); // arrived since the last look: drops in
      if (UNREAD_SINCE && Date.parse(r.t) > UNREAD_SINCE) { li.classList.add('eg-unread'); li.setAttribute('aria-label', 'New: ' + r.name + ', ' + (r.text || '')); }
      const txt = String(r.text || '');
      const ic = r.type === 'step' ? (txt.trim().startsWith('▼') ? '▼' : '▲') : AL_ICON[r.type] || '•';
      const icCls = r.type === 'step' ? (ic === '▼' ? 'down' : 'up') : '';
      const tx = el('div', { class: 'tx' });
      tx.append(el('span', { class: 'mk' }, r.name), el('span', {}, r.type === 'step' ? txt.replace(/^[▲▼]\s*/, '') : txt));
      if (r.link && /^https?:\/\//.test(r.link)) tx.append(' ', el('a', { href: r.link, target: '_blank', rel: 'noopener noreferrer' }, 'Read'));
      li.append(el('span', { class: 'ic ' + icCls, 'aria-hidden': 'true' }, ic), tx, el('span', { class: 'tm' }, d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })));
      ul.append(li);
    }
    if (nOld) {
      const b = el('button', { class: 'btn ghost', type: 'button', 'aria-expanded': String(FEED_MORE) }, FEED_MORE ? 'Show the last 24 hours only' : `Show ${nOld} older`);
      b.addEventListener('click', () => { FEED_MORE = !FEED_MORE; drawFeed(); enter($('eg-feed'), '.eg-feed li, .eg-day'); const nb = $('eg-feed').querySelector('.more-row .btn'); if (nb) nb.focus(); });
      const row = el('div', { class: 'more-row' }); row.append(b); box.append(row);
    }
    for (const r of all) FEED_SEEN.keys.add(alKey(r));
    FEED_SEEN.ready = true;
    if (document.body.dataset.view === 'alerts' && !document.hidden) { markSeen(all.map((r) => Date.parse(r.t))); drawBadge(); }
  }
  const tgPend = () => { try { return JSON.parse(localStorage.getItem('tg-pending')) || {}; } catch { return {}; } };
  function drawTgList() {
    const card = $('eg-tg-card'), box = $('eg-tgl');
    const ms = FEED.markets.filter((r) => r.A);
    card.hidden = !ms.some((r) => r.A.telegram);
    if (card.hidden) return;
    box.replaceChildren();
    const pend = tgPend();
    for (const r of ms) {
      const id = r.m.id, on = !r.A.muted, p = pend[id], waiting = p && p.on !== on && Date.now() - p.t < 20 * 60e3;
      const want = waiting ? !p.on : !on;
      const a = el('a', { href: MW.issueUrl(`watchlist: telegram ${want ? 'on' : 'off'} ${id}`, { action: 'telegram', id, telegram: want ? 'on' : 'off' }), target: '_blank', rel: 'noopener', class: (waiting ? p.on : on) ? 'on' : '', role: 'switch', 'aria-checked': String(waiting ? p.on : on), title: `Telegram alerts for ${nameOf(r.m)}: click to turn them ${want ? 'on' : 'off'} (opens GitHub: press Create)` });
      if (waiting) a.classList.add('pending');
      a.append(el('span', { class: 'sw', 'aria-hidden': 'true' }), document.createTextNode(`${nameOf(r.m)} · ${waiting ? (p.on ? 'turning on…' : 'turning off…') : on ? 'on' : 'off'}`));
      a.addEventListener('click', () => { const q = tgPend(); q[id] = { on: want, t: Date.now() }; try { localStorage.setItem('tg-pending', JSON.stringify(q)); } catch { /* ignore */ } setTimeout(drawTgList, 0); });
      box.append(a);
    }
  }

  // ---------- theme label: Light is called Silver here ----------
  const th = $('theme');
  new MutationObserver(() => { const s = th.querySelector('span'); if (s && s.textContent === 'Light') s.textContent = 'Silver'; if (/Light/.test(th.title)) th.title = th.title.replace('Light', 'Silver'); }).observe(th, { childList: true, subtree: true, characterData: true });

  // ---------- "more" menu ----------
  document.addEventListener('click', (e) => { const m = $('eg-more'); if (m.open && !m.contains(e.target)) m.open = false; });

  // ---------- first-visit tour ----------
  const TOUR = [
    ['Welcome to Edison Growth', 'Every market in four places: Watchlist, Market, Alerts and Track record. Pick one from the top bar (the bottom bar on phones).'],
    ['The range comes first', 'The forecast leads with the likely range, where about 68% of closes land. The model\'s up/down lean is a small line under it: it has been right about half the time, so treat it as context.'],
    ['Plan a trade', 'Plan a trade opens the risk helper beside the chart. Your inputs stay in this browser. Entry, stop and target are drawn on the Forecast view of the chart.']
  ];
  let tourStep = 0;
  function showTour(i) {
    tourStep = i;
    const t = $('eg-tour');
    if (i >= TOUR.length) { t.hidden = true; put('eg-tour', 'done'); return; }
    t.hidden = false;
    $('eg-tour-h').textContent = TOUR[i][0]; $('eg-tour-p').textContent = TOUR[i][1];
    $('eg-tour-n').textContent = `${i + 1} of ${TOUR.length}`;
    $('eg-tour-next').textContent = i === TOUR.length - 1 ? 'Done' : 'Next';
  }
  $('eg-tour-next').addEventListener('click', () => showTour(tourStep + 1));
  $('eg-tour-skip').addEventListener('click', () => showTour(TOUR.length));
  $('eg-retour').addEventListener('click', () => { $('eg-more').open = false; showTour(0); $('eg-tour-next').focus(); });

  // ---------- unread alerts: badge on the Alerts tab and in the browser tab title ----------
  // "Seen" is the newest alert time the user has had on screen (not the clock), so an alert that is published a few
  // minutes after it fired still counts as new. The first visit treats everything already there as seen.
  let AL_SEEN = Number(get('eg-al-seen', 0)) || 0, BADGE_N = 0, UNREAD_SINCE = 0;
  const BASE_TITLE = () => document.title.replace(/^\(\d+\+?\) /, '');
  function alertTimes() {
    const I = S.INDEX;
    if (!I || !I.markets || !I.markets.some((m) => Array.isArray(m.alT))) return null; // older build: no badge yet
    return I.markets.flatMap((m) => (m.alT || []).map((x) => x * 1000));
  }
  function markSeen(times) {
    const newest = Math.max(AL_SEEN, ...times.filter(Number.isFinite));
    if (newest > AL_SEEN) { AL_SEEN = newest; put('eg-al-seen', String(newest)); }
  }
  function drawBadge() {
    const ts = alertTimes();
    if (!ts) return;
    if (!AL_SEEN) markSeen(ts.length ? ts : [Date.now()]);
    if (document.body.dataset.view === 'alerts' && !document.hidden) markSeen(ts);
    const n = ts.filter((t) => t > AL_SEEN).length;
    const btn = document.querySelector('.eg-nav button[data-go="alerts"]');
    if (btn) {
      let b = btn.querySelector('.eg-badge');
      if (!b) { b = el('span', { class: 'eg-badge', 'aria-hidden': 'true' }); btn.append(b); }
      const before = btn.offsetWidth;
      b.hidden = !n;
      b.textContent = n > 99 ? '99+' : String(n);
      if (btn.offsetWidth !== before) movePill(true); // the tabs moved: keep the selection pill on the current tab
      if (n) btn.setAttribute('aria-label', `Alerts, ${n} new`); else btn.removeAttribute('aria-label');
      if (n > BADGE_N) replay(b, 'eg-badge-pop');
    }
    BADGE_N = n;
    const t = BASE_TITLE();
    document.title = n ? `(${n > 99 ? '99+' : n}) ${t}` : t;
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) drawBadge(); });

  // ---------- logo: refresh the site (same page and market; the hash is kept) ----------
  $('eg-brand').addEventListener('click', () => {
    const b = $('eg-brand');
    if (b.classList.contains('eg-reloading')) return;
    if (calm.matches) { location.reload(); return; }
    b.classList.add('eg-reloading');
    setTimeout(() => location.reload(), 380); // let the spin show before the page goes
  });

  // ---------- touch ripple ----------
  const RIPPLE = '.btn, .eg-tile, .wl-card, .eg-nav button, .eg-filter button, .seg button, .eg-seg button, .eg-ui > *, .eg-tablist button, .eg-tgl a, .eg-menu a, .eg-menu button';
  document.addEventListener('pointerdown', (e) => {
    if (calm.matches || e.button > 0) return;
    const t = e.target.closest(RIPPLE);
    if (!t || t.disabled) return;
    const r = t.getBoundingClientRect(), d = Math.max(r.width, r.height) * 2.2;
    const s = el('span', { class: 'eg-ripple', 'aria-hidden': 'true' });
    s.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
    t.append(s);
    s.addEventListener('animationend', () => s.remove(), { once: true });
    setTimeout(() => s.remove(), 900);
  }, { passive: true });

  // ---------- theme change: a circle spreading from the theme button (browsers with view transitions) ----------
  let VT_PASS = false;
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('#theme');
    if (!btn || VT_PASS || calm.matches || !document.startViewTransition) return;
    e.stopImmediatePropagation();
    const r = btn.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const R = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const vt = document.startViewTransition(() => { VT_PASS = true; try { btn.click(); } finally { VT_PASS = false; } });
    vt.ready.then(() => document.documentElement.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${R}px at ${x}px ${y}px)`] },
      { duration: 520, easing: 'cubic-bezier(.4, 0, .2, 1)', pseudoElement: '::view-transition-new(root)' })).catch(() => {});
  }, true);

  // ---------- Method tab: the forecast explained with this market's live numbers ----------
  const SIG_DESC = {
    news: 'Headlines and articles from trusted outlets, last 72 hours; newer stories count more',
    trend: 'Price above or below its 20-day average',
    momentum: 'How far the price moved over the last 5 sessions',
    rsi: 'Bets on a pull-back after big runs: above 70 leans down, below 30 leans up',
    mtf: 'The 15-minute, 1-hour and daily charts read together',
    weather: 'Natural gas: is the 2-week US weather forecast colder (leans up) or warmer (leans down) than a day ago'
  };
  const sgn = (x, d = 2) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d);
  const cell = (cls, ...kids) => { const c = el('div', { role: 'cell', class: cls || null }); c.append(...kids); return c; };
  function drawMethod(D, H) {
    const f = D.forecast || {}, p = D.price || {}, meta = D.meta || {};
    $('mth-name').textContent = nameOf(meta);
    // how fresh each input is
    const fr = $('mth-fresh'); fr.replaceChildren();
    const cnbc = meta.provider === 'cnbc' || meta.id === 'NATGAS';
    [['Page', 'checks every minute'], ['Price', cnbc ? 'about every 5 min' : 'every 10–15 min'], ['News', 'about every 15 min'], ['AI analyst', 'about hourly while open']].forEach(([k, v]) => {
      const d = el('div'); d.append(el('small', {}, k), el('b', {}, v)); fr.append(d);
    });

    // step 2: signals, share and current reading
    const sigs = (f.signals || []).filter((s) => s.weight > 0);
    const box = $('mth-sigs'); box.replaceChildren();
    const maxW = Math.max(...sigs.map((s) => s.weight), 0.01);
    const hd = el('div', { role: 'row', class: 'hd' });
    hd.append(cell('', document.createTextNode('Signal')), cell('', document.createTextNode('Share')), cell('', document.createTextNode('Reading now')));
    box.append(hd);
    for (const s of sigs) {
      const r = el('div', { role: 'row', title: s.detail || '' });
      const nm = el('div'); nm.append(el('b', {}, s.name), el('small', {}, SIG_DESC[s.id] || ''));
      const w = el('div', { class: 'w' }); const wb = el('span', { class: 'bar' }); const wi = el('i'); wi.style.width = (100 * s.weight / maxW) + '%'; wb.append(wi);
      w.append(el('b', {}, Math.round(100 * s.weight) + '%'), wb);
      const v = Math.max(-1, Math.min(1, s.value || 0)), rd = el('div', { class: 'rd' });
      const db = el('span', { class: 'dv' }); const di = el('i', { class: v > 0 ? 'up' : v < 0 ? 'down' : '' });
      di.style.left = (v < 0 ? 50 + 50 * v : 50) + '%'; di.style.width = (50 * Math.abs(v)) + '%'; const dm = el('b'); dm.style.left = (50 + 50 * v) + '%'; db.append(di, dm);
      rd.append(db, el('b', {}, sgn(v)));
      r.append(cell('nm', nm), cell('', w), cell('', rd));
      box.append(r);
    }
    const sc = f.score || 0, lean = sc > 0.15 ? 'leans up' : sc < -0.15 ? 'leans down' : 'is neutral';
    $('mth-total').replaceChildren(document.createTextNode('Reading × share, added up: '), el('b', {}, `${sgn(sc)} → the model ${lean}`), document.createTextNode(' (it needs more than ±0.15 to lean).'));

    // step 3: the fan of ranges
    const hz = [1, 3, 5].map((d) => f.horizons && f.horizons[d] ? { d, ...f.horizons[d] } : null).filter(Boolean);
    const fan = $('mth-fan'); fan.replaceChildren();
    if (p.last != null && hz.length) {
      const W = Math.round(Math.max(300, Math.min(760, fan.clientWidth || 640))), Ht = W < 520 ? 230 : 250, L = 10, R = W < 520 ? 80 : 96, T = 14, B = 28; // 1 unit = 1 px, so text stays readable on phones
      const xs = (d) => L + (d / 5) * (W - L - R);
      const lo = Math.min(p.last, ...hz.map((h) => h.lo90)), hi = Math.max(p.last, ...hz.map((h) => h.hi90)), pad = (hi - lo) * 0.04;
      const ys = (v) => T + (hi + pad - v) / (hi - lo + 2 * pad) * (Ht - T - B);
      const pts = [{ d: 0, lo90: p.last, hi90: p.last, lo68: p.last, hi68: p.last, center: p.last }, ...hz];
      const poly = (a, b) => [...pts.map((q) => `${xs(q.d)},${ys(q[a])}`), ...pts.slice().reverse().map((q) => `${xs(q.d)},${ys(q[b])}`)].join(' ');
      const svg = sv('svg', { viewBox: `0 0 ${W} ${Ht}`, role: 'img', 'aria-label': `Forecast ranges for 1, 3 and 5 days from ${MW.usd(p.last)}` });
      [1, 3, 5].forEach((d) => svg.append(sv('line', { x1: xs(d), x2: xs(d), y1: T, y2: Ht - B, class: 'grid' })));
      svg.append(sv('polygon', { points: poly('hi90', 'lo90'), class: 'b90' }), sv('polygon', { points: poly('hi68', 'lo68'), class: 'b68' }));
      svg.append(sv('polyline', { points: pts.map((q) => `${xs(q.d)},${ys(q.center)}`).join(' '), class: 'ctr' }));
      svg.append(sv('circle', { cx: xs(0), cy: ys(p.last), r: 5, class: 'now' }));
      [['Now', 0], ['1 day', 1], ['3 days', 3], ['5 days', 5]].forEach(([t, d]) => svg.append(sv('text', { x: xs(d), y: Ht - 8, 'text-anchor': d === 0 ? 'start' : 'middle', class: 'ax' }, t)));
      // labels at the 5-day edge, pushed apart so they never overlap
      const h5 = hz[hz.length - 1];
      const labs = [['90% high', h5.hi90], ['68% high', h5.hi68], ['centre', h5.center], ['68% low', h5.lo68], ['90% low', h5.lo90]].map(([k, v]) => ({ k, v, y: ys(v) }));
      for (let i = 1; i < labs.length; i++) if (labs[i].y - labs[i - 1].y < 26) labs[i].y = labs[i - 1].y + 26;
      const over = labs[labs.length - 1].y - (Ht - B + 6); if (over > 0) labs.forEach((l) => { l.y -= over; });
      labs.forEach((l) => { const t = sv('text', { x: xs(5) + 10, y: l.y - 2, class: 'lv' }, MW.usd(l.v)); svg.append(t, sv('text', { x: xs(5) + 10, y: l.y + 10, class: 'lk' }, l.k)); });
      // hover: the nearest horizon's numbers
      const tip = el('div', { class: 'tip', hidden: '' }), guide = sv('line', { y1: T, y2: Ht - B, class: 'guide', visibility: 'hidden' });
      svg.append(guide);
      const onPt = (e) => {
        const r = svg.getBoundingClientRect(), x = (e.clientX - r.left) * W / r.width;
        const q = pts.reduce((a, b) => (Math.abs(xs(b.d) - x) < Math.abs(xs(a.d) - x) ? b : a));
        guide.setAttribute('x1', xs(q.d)); guide.setAttribute('x2', xs(q.d)); guide.setAttribute('visibility', 'visible');
        tip.replaceChildren(el('div', { class: 'h' }, q.d ? `${q.d} day${q.d > 1 ? 's' : ''} ahead · ${MW.dayName ? MW.dayName(q.targetDate) : q.targetDate}` : 'Now'));
        if (q.d) [['Likely (68%)', `${MW.usd(q.lo68)} – ${MW.usd(q.hi68)}`], ['Wide (90%)', `${MW.usd(q.lo90)} – ${MW.usd(q.hi90)}`], ['Centre', MW.usd(q.center)]].forEach(([k, v]) => { const d = el('div'); d.append(document.createTextNode(k + ': '), el('b', {}, v)); tip.append(d); });
        else { const d = el('div'); d.append(el('b', {}, MW.usd(p.last))); tip.append(d); }
        tip.hidden = false;
        const left = xs(q.d) * r.width / W;
        tip.style.left = Math.min(Math.max(0, left + 12), r.width - 200) + 'px'; tip.style.top = '8px';
        return q.d;
      };
      MW.chartTip(svg, onPt, () => { tip.hidden = true; guide.setAttribute('visibility', 'hidden'); });
      fan.append(svg, tip);
    }
    const sd = f.sigmaDaily || 0, drift = sc * 0.25 * sd;
    const eq = $('mth-eq'); eq.replaceChildren();
    [['Width = volatility', `${(100 * sd).toFixed(1)}% a day`, 'A blend of the last 20 and 60 sessions, with a floor per asset class. The main driver of the ranges.'],
      ['Centre = the score\'s nudge', `${sgn(100 * drift, 2)}% a day`, `Score ${sgn(sc)} × 0.25 × volatility. Kept small on purpose: the lean has no proven edge.`],
      (() => { const hh = f.horizons && f.horizons[H]; return hh && hh.tuned
        ? ['Two bands', '68% and 90%', `${H}-day ranges use self-tuned widths: 68%: ± ${hh.z68.toFixed(2)} × volatility × √days. 90%: ± ${hh.z90.toFixed(2)} × volatility × √days (standard 1 and 1.75; see step 4).`]
        : ['Two bands', '68% and 90%', '68%: ± 1 × volatility × √days. 90%: ± 1.75 × volatility × √days (1.645 covered only 87–89% in the backtest). Self-tuned widths take over once they prove better (step 4).']; })()
    ].forEach(([k, v, t]) => { const d = el('div'); d.append(el('small', {}, k), el('b', {}, v), el('p', {}, t)); eq.append(d); });

    // step 4: backtest for the chosen horizon (the 1 / 3 / 5 days switch above it)
    const BT = D.track && D.track.backtest, bt = $('mth-bt'); bt.replaceChildren();
    $('mth-bt').closest('.mth-sec').hidden = !BT;
    if (BT) {
      $('mth-bt-note').textContent = `Replaying the price signals on ${BT.sessions || BT[1]?.n || 'past'} past sessions. News cannot be replayed, so this tests the ranges more than the lean.`;
      const hz = `${H} day${H > 1 ? 's' : ''}`, b = BT[H];
      bt.setAttribute('aria-label', `Backtest results, ${hz} ahead`);
      const rows = [
        ['Likely range held the close', 'aim 68%', 68, (b) => [b.in68, b.n], (v) => (Math.abs(v - 68) <= 5 ? 'on target' : v > 68 ? 'a bit wide' : 'too narrow')],
        ['Wide range held the close', 'aim 90%', 90, (b) => [b.in90, b.n], (v) => (Math.abs(v - 90) <= 4 ? 'on target' : v > 90 ? 'a bit wide' : 'too narrow')],
        ['Lean pointed the right way', '50% = coin flip', 50, (b) => [b.dirHit, b.dirN], (v) => (v >= 55 ? 'useful' : v <= 45 ? 'worse than a coin flip' : 'coin flip')]
      ];
      for (const [name, aimTxt, aim, get2, verdictOf] of rows) {
        const r = el('div', { role: 'row' }); const nm = el('div'); nm.append(el('b', {}, name), el('small', {}, aimTxt)); r.append(cell('nm', nm));
        const [k, n] = b ? get2(b) : [0, 0]; const v = n ? 100 * k / n : null;
        if (v == null) { r.append(cell('', document.createTextNode('—'))); bt.append(r); continue; }
        const c = el('div', { class: 'bt' }); const bar = el('span', { class: 'bar' }); const fi = el('i'); fi.style.width = v + '%'; const tk = el('em'); tk.style.left = aim + '%'; bar.append(fi, tk);
        const vd = verdictOf(v);
        c.append(el('b', {}, Math.round(v) + '%'), bar, el('small', { class: vd === 'on target' || vd === 'useful' ? 'ok' : vd === 'coin flip' ? '' : 'off' }, vd), el('small', { class: 'of' }, `${k} of ${n} closes`));
        r.append(cell('', c));
        bt.append(r);
      }
    }
    drawLearn(D, H);
  }

  // step 4, continued: self-tuning ranges for the chosen horizon (scripts/learn.mjs)
  function drawLearn(D, H) {
    const box = $('mth-learn'), LN = D.learn && D.learn.h && D.learn.h[H];
    box.replaceChildren(); box.hidden = !LN;
    if (!LN) return;
    const dec = LN.decision || {}, rp = LN.replay || {}, lv = LN.live || {}, need = D.learn.liveMin || 15, hz = `${H} day${H > 1 ? 's' : ''}`;
    const pct = (z, s0) => { const v = Math.round(100 * (z / s0 - 1)); return v === 0 ? 'the same' : `${v < 0 ? '−' : '+'}${Math.abs(v)}%`; };
    const gp = (g) => `${Math.abs(Math.round(1000 * g) / 10)}%`;
    const h4 = el('h4'); h4.append(document.createTextNode(`Self-tuning ranges · ${hz}`), el('span', { class: 'st' + (dec.use ? ' on' : '') }, dec.use ? `In use since ${dec.since}` : 'Learning in shadow'));
    const p1 = el('p'); p1.append(document.createTextNode('Learned from how far past closes landed from the centre: likely range '), el('b', {}, pct(LN.z68, 1)), document.createTextNode(', wide range '), el('b', {}, pct(LN.z90, 1.75)), document.createTextNode(' vs the standard width. Newer closes count more, and it never goes past about ±25%.'));
    box.append(h4, p1);

    // standard vs self-tuned, on forecasts the learner had not seen
    const t = el('div', { class: 'cmp', role: 'table', 'aria-label': `Standard and self-tuned ranges, ${hz}` });
    const row = (k, a, b, cls) => { const r = [el('span', { class: 'k' }, k), el('span', {}, a), el('span', { class: cls || '' }, b)]; t.append(...r); };
    const group = (title, c) => {
      if (!c || !c.n) return;
      t.append(el('span', { class: 'hd' }, title), el('span', { class: 'hd' }, 'Standard'), el('span', { class: 'hd' }, 'Self-tuned'));
      row('Likely range held (aim 68%)', Math.round(c.std.in68) + '%', Math.round(c.learn.in68) + '%');
      row('Wide range held (aim 90%)', Math.round(c.std.in90) + '%', Math.round(c.learn.in90) + '%');
      row('Likely range width', c.std.w68.toFixed(1) + '%', c.learn.w68.toFixed(1) + '%');
      row('Score (lower is better)', c.std.is.toFixed(1), c.learn.is.toFixed(1), c.learn.is < c.std.is ? 'better' : '');
    };
    group(`Past year replayed · ${rp.n}`, rp);
    group(`Live log · ${lv.n}`, lv);
    if (t.childElementCount) box.append(t);

    const msg = {
      better: dec.use ? `Scored ${gp(lv.gain ?? rp.gain)} better on live closes and better in the replay, so the forecast uses the learned width. It goes back to the standard width by itself if it starts doing worse.` : '',
      'waiting-live': `Scored ${gp(rp.gain)} better in the replay. It takes over once it has also done better on ${need} live closes: ${lv.n || 0} of ${need} so far.`,
      'replay-not-better': 'Not clearly better than the standard width in the replay, so the forecast keeps the standard width.',
      'little-history': 'Not enough price history yet to test it.',
      'live-not-better': 'Better in the replay but not on live closes, so the forecast keeps the standard width.',
      'replay-worse': 'It was in use but started doing worse in the replay, so the standard width is back.',
      'live-worse': 'It was in use but started doing worse on live closes, so the standard width is back.'
    }[dec.why] || '';
    if (msg) box.append(el('p', {}, msg));
    if (dec.why === 'waiting-live') { const pb = el('span', { class: 'prog', role: 'img', 'aria-label': `${lv.n || 0} of ${need} live closes` }), i = el('i'); i.style.width = Math.min(100, 100 * (lv.n || 0) / need) + '%'; pb.append(i); box.append(pb); }
    box.append(el('p', {}, 'Score: range width plus a penalty for every close that lands outside, so narrower only wins if the ranges still hold.'));
  }

  { let t; window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => { if (!$('p-method').hidden && S.DATA && S.DATA.forecast) drawMethod(S.DATA, S.H); }, 200); }); }

  // ---------- Add a market: dim the page behind the dialog ----------
  {
    const box = $('search'), dim = $('eg-search-dim');
    const sync = () => { const on = box.classList.contains('open'); dim.hidden = !on; document.body.classList.toggle('eg-dialog-open', on); };
    new MutationObserver(sync).observe(box, { attributes: true, attributeFilter: ['class'] });
    dim.addEventListener('click', () => box.classList.remove('open'));
    sync();
  }

  // ---------- loading skeletons: shown only while a market's data is on its way ----------
  // A switch that answers within SK_DELAY never shows one (no flash); once shown it stays at least SK_MIN so it does not blink.
  // The real content is hidden (not removed) under it and redrawn when it comes back, so charts are measured at their real size.
  const SK_DELAY = 150, SK_MIN = 350;
  const sk = (w, h, cls) => { const i = el('i', { class: 'sk' + (cls ? ' ' + cls : '') }); i.style.width = w; i.style.height = h + 'px'; return i; };
  const skRow = (cls, ...kids) => { const d = el('div', { class: cls }); d.append(...kids); return d; };
  const times = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const SK_KINDS = {
    hero: () => [sk('min(200px, 55%)', 26), sk('min(220px, 70%)', 44, 'sk-big'), sk('min(130px, 40%)', 16), sk('min(170px, 50%)', 12)],
    fc: () => [
      skRow('sk-ranges', skRow('sk-col', sk('150px', 12), sk('min(230px, 70vw)', 44, 'sk-big')), skRow('sk-col', sk('100px', 12), sk('150px', 24)), skRow('sk-col', sk('60px', 12), sk('120px', 24))),
      sk('100%', 56, 'sk-block'),
      skRow('sk-line', sk('84px', 13), sk('72px', 24, 'sk-pill'), sk('min(180px, 30%)', 8)),
    ],
    news: () => [skRow('sk-filter', ...times(4, (i) => sk(['48px', '88px', '72px', '96px'][i], 32, 'sk-pill'))), ...times(5, (i) => skRow('sk-li', sk(['94%', '86%', '90%', '78%', '88%'][i], 15), sk(['62%', '48%', '70%', '40%', '56%'][i], 15), sk('min(160px, 40%)', 11)))],
    tf: () => [skRow('sk-line', sk('180px', 16), sk('72px', 24, 'sk-pill')), sk('90%', 13), skRow('sk-grid', ...times(3, () => skRow('sk-col', sk('40%', 14), sk('100%', 10), sk('100%', 10), sk('70%', 10))))],
    levels: () => [sk('80%', 13), ...times(6, (i) => skRow('sk-tr', sk(['70px', '84px', '60px', '96px', '76px', '64px'][i], 14), sk('80px', 14), sk('56px', 14)))],
    events: () => [sk('70%', 13), ...times(3, (i) => skRow('sk-li sk-ev', sk('150px', 14), sk(['50%', '38%', '44%'][i], 14)))],
    sources: () => [sk('75%', 13), ...times(5, (i) => skRow('sk-src', sk('10px', 10, 'sk-dot'), sk(['62%', '48%', '70%', '54%', '40%'][i], 14)))],
    ai: () => [sk('100%', 13), sk('96%', 13), sk('88%', 13), sk('60%', 13), sk('190px', 40, 'sk-btn')],
    session: () => [sk('85%', 12), sk('100%', 52, 'sk-block')],
    signals: () => [sk('80%', 12), ...times(5, (i) => skRow('sk-col sk-sig', sk(['40%', '52%', '36%', '46%', '30%'][i], 12), sk('100%', 8)))],
    track: () => [sk('70%', 12), ...times(5, () => sk('100%', 20))],
    tfside: () => [skRow('sk-line sk-between', sk('110px', 18), sk('150px', 26, 'sk-pill')), skRow('sk-grid sk-grid3', ...times(3, () => sk('100%', 56, 'sk-block')))],
  };
  const SK_AT = () => [
    [document.querySelector('.eg-hero-l'), 'hero'], [$('eg-fc'), 'fc'],
    [$('p-news'), 'news'], [$('p-tf'), 'tf'], [$('p-levels'), 'levels'], [$('p-events'), 'events'], [$('p-sources'), 'sources'],
    [$('ai-card'), 'ai'], [$('intra') && $('intra').closest('.card'), 'session'], [$('signals') && $('signals').closest('.card'), 'signals'], [$('fc-tf') && $('fc-tf').closest('.card'), 'tfside'],
    [$('eg-trv'), 'track'], [$('track-card'), 'track'],
  ];
  let skBuilt = false;
  function buildSkel() {
    if (skBuilt) return; skBuilt = true;
    for (const [box, kind] of SK_AT()) {
      if (!box) continue;
      box.dataset.skel = kind;
      const wrap = el('div', { class: 'eg-sk eg-sk-' + kind, 'aria-hidden': 'true' });
      wrap.append(...SK_KINDS[kind]());
      const head = box.querySelector(':scope > .fc-head, :scope > h2');
      if (head) head.after(wrap); else box.prepend(wrap);
    }
    const hero = document.querySelector('.eg-sk-hero');
    if (hero) hero.before(el('p', { class: 'sr eg-sk eg-sk-sr', role: 'status' }));
  }
  const SKEL = { on: false, at: 0, timer: 0, want: null, shown: null };
  function showSkel() {
    buildSkel();
    const m = S.INDEX && S.INDEX.markets && S.INDEX.markets.find((x) => x.id === SKEL.want);
    const sr = document.querySelector('.eg-sk-sr'); if (sr) sr.textContent = `Loading ${m ? nameOf(m) : 'market'}…`;
    document.body.classList.remove('nodata'); // the previous market had no data: its hidden cards hold the skeleton too; app.js sets it again if this one has none
    document.body.classList.add('eg-loading');
    SKEL.on = true; SKEL.at = Date.now();
  }
  function hideSkel() {
    if (!SKEL.on) return;
    SKEL.on = false;
    document.body.classList.remove('eg-loading');
    const sr = document.querySelector('.eg-sk-sr'); if (sr) sr.textContent = '';
    if (!calm.matches) { document.body.classList.add('eg-revealed'); setTimeout(() => document.body.classList.remove('eg-revealed'), 320); }
    requestAnimationFrame(() => MW.render()); // charts, gauges and the levels picture were drawn while hidden: draw them at their real size
  }
  document.addEventListener('mw:loading', (e) => {
    const id = e.detail && e.detail.id;
    if (id === SKEL.shown) return; // the regular refresh of the market already on screen: nothing to wait for
    clearTimeout(SKEL.timer); SKEL.want = id;
    if (!SKEL.on) SKEL.timer = setTimeout(showSkel, SKEL.shown == null ? 0 : SK_DELAY);
  });
  document.addEventListener('mw:loaded', (e) => {
    const id = e.detail && e.detail.id;
    if (id !== MW.state().CUR_ID) return; // another market was picked meanwhile: keep waiting for that one
    SKEL.shown = id; clearTimeout(SKEL.timer);
    if (!SKEL.on) return;
    clearTimeout(SKEL.timer);
    SKEL.timer = setTimeout(() => { if (SKEL.want === id) hideSkel(); }, Math.max(0, SKEL.at + SK_MIN - Date.now()));
  });
  // the page's first fetch started before this file ran
  if (!S.DATA) { SKEL.want = S.CUR_ID; showSkel(); } else SKEL.shown = S.CUR_ID;

  // Watchlist tiles before the market list arrives
  if (!$('eg-tiles').children.length) {
    $('eg-tiles').append(...times(4, () => {
      const t = el('div', { class: 'eg-tile eg-tile-sk', 'aria-hidden': 'true' });
      t.append(skRow('sk-line sk-between', skRow('sk-col', sk('120px', 16), sk('150px', 11)), sk('64px', 24, 'sk-pill')), sk('110px', 30, 'sk-big'), sk('100%', 8), sk('70%', 12));
      return t;
    }));
  }

  // ---------- react to the shared code ----------
  let firstRender = true;
  document.addEventListener('mw:render', (e) => {
    S = e.detail;
    const D = S.DATA, H = S.H;
    drawPulse(D);
    const tfOff = $('tf-card').hidden;
    tabs.find((b) => b.dataset.tab === 'tf').hidden = tfOff;
    setTab(get('eg-tab', 'news'));
    $('eg-why').hidden = !(D && D.ai && D.ai.status && !['off', 'pending', 'error'].includes(D.ai.status));
    if (D && D.price) {
      if (tickPrice(D)) { replay(document.querySelector('.eg-hero'), 'eg-swap'); enter($('news')); }
      markNewNews(D, true);
      drawEvent(D); drawLadder(D, H); drawLevelViz(D, H); drawTrackViz(D, H); drawEdge(D, H); drawDisagree(D); drawNewsFilter(); drawTrackSmall(D, H); drawMethod(D, H);
      if (!drawer.hidden) syncDrawer();
    } else { $('eg-event').hidden = true; $('eg-disagree').hidden = true; }
    drawLines(true);
    if (BADGE_N && !/^\(\d/.test(document.title)) document.title = `(${BADGE_N > 99 ? '99+' : BADGE_N}) ${document.title}`;
    if (firstRender && D && D.price && get('eg-tour', '') !== 'done' && !document.body.classList.contains('locked')) { firstRender = false; showTour(0); }
  });
  document.addEventListener('mw:news', () => { drawNewsFilter(); markNewNews(S.DATA, false); enter($('news')); });
  document.addEventListener('mw:index', (e) => {
    S = e.detail;
    drawBadge();
    drawTiles();
    if (document.body.dataset.view === 'alerts' && (!FEED.rows || Date.now() - FEED.at > 60000)) loadFeed(true); // first load too, when the page opens on Alerts
  });

  setView(get('eg-view', 'market'), { keepScroll: true });
  setTab(get('eg-tab', 'news'));
  syncMarketsView();
})();
