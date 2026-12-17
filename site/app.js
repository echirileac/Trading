(() => {
  const $ = (id) => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  let DATA = null, DATA_ID = null, lastFetch = 0;
  let H = Number((location.hash.match(/^#([135])d$/) || [])[1] || 1); // 1-day forecast unless the address picks another

  let DEC = 3, CUR = '$';
  const usd = (v, d) => (v == null || !isFinite(v) ? '—' : CUR + Number(v).toLocaleString('en-US', { minimumFractionDigits: d === undefined ? DEC : DEC > 3 ? DEC - 1 : d, maximumFractionDigits: d === undefined ? DEC : DEC > 3 ? DEC - 1 : d }));
  const fmtNum = (v, dec) => (v == null || !isFinite(v) ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }));
  const sp = (v, d = 2) => (v == null || !isFinite(v) ? '' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + '%');
  const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');
  const ago = (iso) => {
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  };
  const dayName = (ymd) => new Date(ymd + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const el = (tag, attrs = {}, text) => {
    const n = tag.startsWith('svg:') ? document.createElementNS(NS, tag.slice(4)) : document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    return n;
  };

  // ---------- watchlist + market loading ----------
  let INDEX = null, CUR_ID = null;
  const REPO = (() => { const owner = location.hostname.split('.')[0]; const name = location.pathname.split('/').filter(Boolean)[0] || ''; return { owner, name }; })();
  const issueUrl = (title, obj) => `https://github.com/${REPO.owner}/${REPO.name}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent('Requested from the market watch page. Press "Create" to apply - an automatic job updates the watchlist and closes this issue.\n\n```json\n' + JSON.stringify(obj, null, 2) + '\n```\n')}`;
  function parseHash() {
    const m = location.hash.slice(1).match(/^([A-Za-z0-9-]+)?(?:\/([135])d)?$/) || [];
    const legacy = location.hash.match(/^#([135])d$/);
    if (legacy) return { id: null, h: +legacy[1] };
    return { id: m[1] || null, h: m[2] ? +m[2] : null };
  }
  function setHash() { history.replaceState(null, '', `#${CUR_ID}/${H}d`); }
  { const ph = parseHash(); if (ph.h) H = ph.h; CUR_ID = ph.id; }

  // ---------- password lock ----------
  // With SITE_PASSWORD set on GitHub, every data file arrives as { enc: 1, kdf, iv, ct }: gzip + AES-256-GCM with a key made
  // from the password (PBKDF2-SHA256). The key, never the password, is kept on this device when "Remember" is ticked.
  const LOCK = { raw: null, asking: null };
  const LOCK_STORE = 'site-key';
  const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const b64e = (u) => btoa(String.fromCharCode(...u));
  const kdfId = (k) => `${k.alg}|${k.salt}|${k.iter}`;
  function storedKey(kdf) {
    for (const st of [sessionStorage, localStorage]) {
      try { const v = JSON.parse(st.getItem(LOCK_STORE)); if (v && v.kdf === kdfId(kdf)) return b64d(v.k); } catch { /* none */ }
    }
    return null;
  }
  function forgetKey() { LOCK.raw = null; for (const st of [sessionStorage, localStorage]) { try { st.removeItem(LOCK_STORE); } catch { /* ignore */ } } }
  async function deriveKey(pw, kdf) {
    const enc = new TextEncoder();
    const base = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(kdf.salt), iterations: kdf.iter }, base, 256));
  }
  async function openSealed(j, raw) {
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    const zipped = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64d(j.iv) }, key, b64d(j.ct));
    return JSON.parse(await new Response(new Blob([zipped]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
  }
  // Shows the password screen; resolves once the typed password opens the sample file j.
  function askPassword(j) {
    if (LOCK.asking) return LOCK.asking;
    document.body.classList.add('locked');
    const form = $('lock-form'), pw = $('lock-pw'), err = $('lock-err'), go = $('lock-go');
    if (!window.crypto?.subtle || !window.DecompressionStream) err.textContent = 'This browser is too old to open the locked site. Try a current Chrome, Safari or Firefox.';
    pw.focus();
    LOCK.asking = new Promise((resolve) => {
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (!pw.value) return;
        go.disabled = true; go.textContent = 'Checking…'; err.textContent = '';
        try {
          const raw = await deriveKey(pw.value, j.kdf);
          await openSealed(j, raw); // throws on a wrong password
          LOCK.raw = raw;
          try { ($('lock-keep').checked ? localStorage : sessionStorage).setItem(LOCK_STORE, JSON.stringify({ kdf: kdfId(j.kdf), k: b64e(raw) })); } catch { /* private mode: this tab only */ }
          pw.value = '';
          document.body.classList.remove('locked');
          LOCK.asking = null;
          resolve();
        } catch {
          err.textContent = 'Wrong password, try again.';
          pw.select();
        } finally { go.disabled = false; go.textContent = 'Unlock'; }
      };
    });
    return LOCK.asking;
  }
  // fetch + JSON + unlock: { ok, status, data }
  // Every build also pushes its data files to the repo's `site-data` branch, served by raw.githubusercontent.com within
  // about 5 minutes. GitHub Pages can serve a build 15-40 minutes late (13-14 Dec 2026), so both copies are read and the
  // newer one (by its build time) is used; either one alone is enough if the other fails.
  const MIRROR = (() => {
    const owner = location.hostname.endsWith('.github.io') ? location.hostname.split('.')[0] : '';
    const repo = location.pathname.split('/').filter(Boolean)[0];
    return owner && repo && !/\.html?$/.test(repo) ? `https://raw.githubusercontent.com/${owner}/${repo}/site-data/` : '';
  })();
  const stampOf = (j) => String(j?.at || j?.generatedAt || '');
  async function fetchJson(u) {
    const r = await fetch(u + (u.includes('?') ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store' });
    return r.ok ? { ok: true, j: await r.json() } : { ok: false, status: r.status };
  }
  async function fetchNewest(url) {
    const mirrored = MIRROR && /^data\//.test(url) ? MIRROR + url.slice(5) : '';
    const [site, mirror] = await Promise.allSettled([fetchJson(url), mirrored ? fetchJson(mirrored) : Promise.reject(new Error('no mirror'))]);
    const a = site.status === 'fulfilled' && site.value.ok ? site.value.j : null;
    const b = mirror.status === 'fulfilled' && mirror.value.ok ? mirror.value.j : null;
    if (a || b) return { ok: true, j: !a ? b : !b ? a : stampOf(b) >= stampOf(a) ? b : a };
    if (site.status === 'rejected') throw site.reason;
    return { ok: false, status: site.value.status };
  }
  async function getData(url) {
    const r = await fetchNewest(url);
    if (!r.ok) return { ok: false, status: r.status };
    const j = r.j;
    if (j?.enc !== 1) { $('lock-btn').hidden = true; return { ok: true, data: j }; }
    for (;;) {
      const raw = LOCK.raw || storedKey(j.kdf);
      if (raw) {
        try { const data = await openSealed(j, raw); LOCK.raw = raw; $('lock-btn').hidden = false; return { ok: true, data }; }
        catch { forgetKey(); } // password changed since it was saved
      }
      await askPassword(j);
    }
  }
  $('lock-btn').addEventListener('click', () => { forgetKey(); location.reload(); });

  async function load() {
    if (LOCK.asking) return; // the password screen is open: nothing to refresh yet
    try {
      const r = await getData('data/index.json');
      if (r.ok) INDEX = r.data;
    } catch { /* older deployments have no index */ }
    if (!INDEX) INDEX = { markets: [{ id: 'NATGAS', name: 'Natural gas (Henry Hub)', symbol: 'NG front month' }] };
    if (!CUR_ID || !INDEX.markets.some((m) => m.id === CUR_ID)) CUR_ID = INDEX.markets[0]?.id || 'NATGAS';
    drawWatchlist();
    await loadMarket();
  }
  // mw:loading / mw:loaded bracket each market fetch (detail.id = the market asked for), so the page can show a skeleton while a switch is pending
  const signal = (name, id) => { try { document.dispatchEvent(new CustomEvent(name, { detail: { id } })); } catch { /* old browser */ } };
  async function loadMarket() {
    const want = CUR_ID;
    signal('mw:loading', want);
    try { await loadMarketInner(); } finally { signal('mw:loaded', want); }
  }
  async function loadMarketInner() {
    try {
      let r = await getData(`data/m/${CUR_ID}.json`);
      if (!r.ok && CUR_ID === 'NATGAS') r = await getData('data/latest.json');
      if (!r.ok) throw new Error(r.status === 404 ? 'not built yet' : 'HTTP ' + r.status);
      DATA = r.data; DATA_ID = CUR_ID;
      lastFetch = Date.now();
      render();
    } catch (e) {
      // A refresh of the market already on screen that hit a network hiccup (the phone just woke up, no signal for a moment):
      // keep the numbers shown and try again shortly, instead of blanking the page.
      if (DATA && DATA_ID === CUR_ID && (e instanceof TypeError || /^HTTP 5/.test(e.message))) return;
      // No data for this market: hide every price, forecast and news section so the previous market's numbers cannot stay on screen.
      DATA = null;
      $('tg').hidden = true;
      const s = INDEX?.markets.find((m) => m.id === CUR_ID);
      document.body.classList.add('nodata');
      setHeader(s || { id: CUR_ID, name: CUR_ID });
      $('status').textContent = ''; $('dot').className = 'dot';
      const b = $('banner'); b.className = 'banner show';
      const paid = /pro or venture|\bgrow\b|upgrad|pricing/i.test(s?.error || '');
      b.textContent = paid ? `${s.name}: this listing (${s.symbol}${s.exchange ? ' on ' + s.exchange : ''}) is not in the free Twelve Data plan, so it has no price, forecast or news here. Remove it and add the US listing instead. The live chart below still works.`
        : s?.error ? `${s.name}: ${s.error}` : `${s?.name || CUR_ID}: ${e.message === 'not built yet' ? 'data is being prepared, it appears within a few minutes of adding a market' : 'could not load (' + e.message + ')'}.`;
      pcDestroy(); PC.key = null;
      setView(); tvUpdate();
      emit('mw:render');
    }
  }
  function select(id) { if (id === CUR_ID) return; CUR_ID = id; setHash(); drawWatchlist(); loadMarket(); window.scrollTo({ top: 0, behavior: 'smooth' }); }

  function setHeader(meta) {
    const isNG = meta.id === 'NATGAS';
    $('m-name').textContent = isNG ? 'NATGAS' : meta.name;
    $('m-pill').textContent = isNG ? 'Henry Hub · NYMEX front month' : [meta.symbol, meta.exchange, catName(meta.category)].filter(Boolean).join(' · ');
    document.title = `${isNG ? 'NATGAS' : meta.symbol} · live 1 / 3 / 5-day forecast`;
    const rm = $('remove');
    if (isNG) rm.hidden = true;
    else { rm.hidden = false; rm.href = issueUrl(`watchlist: remove ${meta.id}`, { action: 'remove', id: meta.id }); rm.title = `Remove ${meta.name} from the watchlist (opens GitHub)`; }
  }
  const catName = (c) => ({ energy: 'Energy', metal: 'Metal', fx: 'Forex', crypto: 'Crypto', equity: 'Stock', etf: 'ETF', index: 'Index' }[c] || '');

  const wlTick = (m) => (m.id === 'NATGAS' ? 'NATGAS' : m.symbol || m.name);
  const wlSub = (m) => (m.id === 'NATGAS' ? 'Henry Hub natural gas' : m.name || '');
  const wlOff = () => { // same filled crossed bell as the tiles' "Telegram off" tag (Material "notifications_off", Apache-2.0)
    const off = el('span', { class: 'wl-off', title: 'Telegram alerts are off for this market', role: 'img', 'aria-label': 'Telegram off' });
    off.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20 18.69 7.84 6.14 5.27 3.49 4 4.76l2.8 2.8v.01c-.52.99-.8 2.16-.8 3.42v5l-2 2v1h13.73l2 2L21 19.72l-1-1.03zM12 22c1.11 0 2-.89 2-2h-4c0 1.11.89 2 2 2zm6-7.32V11c0-3.08-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68c-.15.03-.29.08-.42.12-.1.03-.2.07-.3.11h-.01c-.01 0-.01 0-.02.01-.23.09-.46.2-.68.31 0 0-.01 0-.01.01L18 14.68z"/></svg>';
    return off;
  };
  const wlChg = (m) => { // " today" sits in its own span: the phone dropdown drops it to keep rows compact
    const c = el('div', { class: 'c ' + cls(m.changePct) }, m.changePct != null ? sp(m.changePct) : (m.error ? 'see details' : 'preparing'));
    if (m.changePct != null) c.append(el('span', { class: 'td' }, ' today'));
    return c;
  };
  // today's price line (index.json sp: { v: closes, b: previous close }), green or red with today's change, the previous
  // close as a dotted baseline. Drawn in a 100 x 24 box stretched to the card; the stroke keeps its width.
  const wlSpark = (m) => {
    const v = m.sp?.v; if (!v || v.length < 3) return null;
    const b = m.sp.b, all = b > 0 ? [...v, b] : v, lo = Math.min(...all), hi = Math.max(...all), rg = hi - lo || 1;
    const y = (c) => (1.5 + (1 - (c - lo) / rg) * 21).toFixed(2), x = (i) => ((i / (v.length - 1)) * 100).toFixed(2);
    const line = v.map((c, i) => `${x(i)},${y(c)}`).join(' ');
    const s = el('span', { class: 'sp ' + cls(m.changePct), 'aria-hidden': 'true' });
    s.innerHTML = `<svg viewBox="0 0 100 24" preserveAspectRatio="none">${b > 0 ? `<line class="bl" x1="0" x2="100" y1="${y(b)}" y2="${y(b)}"/>` : ''}`
      + `<polygon class="ar" points="0,24 ${line} 100,24"/><polyline points="${line}"/></svg>`;
    return s;
  };
  function drawWatchlist() {
    if (!INDEX || !INDEX.markets) return; // the market list has not loaded yet (e.g. the hash changed during the first load)
    const nav = $('wl'); nav.replaceChildren();
    // phones: the strip is a dropdown. The button shows the current market and opens the list (CSS hides it on wider screens,
    // where the list is laid out as the usual sideways strip).
    const cur = INDEX.markets.find((m) => m.id === CUR_ID) || INDEX.markets[0];
    const list = el('div', { class: 'wl-list', id: 'wl-list' });
    if (cur) {
      const open = nav.classList.contains('open') && INDEX.markets.length > 1;
      const tog = el('button', { class: 'wl-tog', type: 'button', 'aria-controls': 'wl-list', 'aria-expanded': String(open), 'aria-label': 'Choose a market' });
      // phones: ticker + price on the first line, the full name (muted) + today's change on the second
      tog.append(el('span', { class: 'tk' }, wlTick(cur)),
        el('span', { class: 'p' }, cur.last != null ? fmtNum(cur.last, cur.decimals ?? 3) : '…'),
        el('span', { class: 'nm' }, wlSub(cur)),
        el('span', { class: 'c ' + cls(cur.changePct) }, cur.changePct != null ? sp(cur.changePct) : ''));
      const tsp = wlSpark(cur); if (tsp) tog.append(tsp);
      if (INDEX.markets.length < 2) tog.disabled = true;
      tog.addEventListener('click', () => wlOpen(!nav.classList.contains('open')));
      nav.classList.toggle('open', open);
      nav.append(tog);
    }
    nav.append(list);
    for (const m of INDEX.markets) {
      const b = el('button', { class: 'wl-card', type: 'button', 'aria-current': String(m.id === CUR_ID) });
      const biasCol = m.score > 0.15 ? 'var(--up)' : m.score < -0.15 ? 'var(--down)' : 'var(--muted)';
      const dot = el('span', { class: 'b' }); dot.style.background = biasCol;
      const name = el('div', { class: 'n' }); name.append(dot);
      if (m.tgOff) name.append(wlOff()); // before the name so a long name's ellipsis never hides it
      name.append(document.createTextNode(m.id === 'NATGAS' ? 'NATGAS' : m.name));
      const dec = m.decimals ?? 3;
      // .tk / .nm are the phone dropdown's two lines (short ticker, then the full name); wider screens show .n
      const tk = el('div', { class: 'tk' }, wlTick(m)); if (m.tgOff) tk.append(wlOff());
      b.append(name, tk, el('div', { class: 'nm' }, wlSub(m)), el('div', { class: 's' }, m.id === 'NATGAS' ? 'Henry Hub' : m.symbol),
        el('div', { class: 'p' }, m.last != null ? fmtNum(m.last, dec) : (m.error ? 'No data' : '…')),
        wlChg(m));
      const spk = wlSpark(m); if (spk) b.append(spk);
      // Forecast on its own line, in its own colour: today's move and the model's lean for the next session are different things.
      const fh = m.changePct != null && m.h?.[H];
      if (fh && fh.pUp != null) {
        const pu = Math.round(100 * fh.pUp), up = pu >= 50, pc = up ? pu : 100 - pu;
        const lean = pc < 55 ? 'flat' : up ? 'up' : 'down';
        b.append(el('div', { class: 'f ' + lean, title: `Model forecast, not today's move: ${pu}% chance the ${H}-day target close is higher than now${pc < 55 ? ' (close to a coin flip)' : ''}` },
          `Next ${H}d: ${pc}% ${up ? 'higher' : 'lower'}`));
      }
      b.addEventListener('click', () => { wlOpen(false); select(m.id); });
      list.append(b);
    }
    // wider screens: fold the strip into one-line chips (name, price, change) and back; remembered per browser.
    // Phones already show the strip as a dropdown, so CSS hides this button there.
    const small = wlSmall();
    nav.classList.toggle('compact', small);
    const fold = el('button', { class: 'wl-fold', type: 'button', 'aria-expanded': String(!small), 'aria-label': small ? 'Expand market cards' : 'Collapse market cards', title: small ? 'Expand cards' : 'Collapse cards' });
    fold.addEventListener('click', () => { try { localStorage.setItem('wl-compact', small ? '0' : '1'); } catch { /* this visit only */ } WL_SMALL = !small; drawWatchlist(); nav.querySelector('.wl-fold')?.focus(); });
    nav.append(fold);
    drawOverview();
    emit('mw:index');
  }

  let WL_SMALL = null;
  function wlSmall() { if (WL_SMALL == null) { try { WL_SMALL = localStorage.getItem('wl-compact') === '1'; } catch { WL_SMALL = false; } } return WL_SMALL; }
  function wlOpen(on) {
    const nav = $('wl'), tog = nav.querySelector('.wl-tog');
    nav.classList.toggle('open', !!on);
    if (tog) tog.setAttribute('aria-expanded', String(!!on));
  }
  document.addEventListener('click', (e) => { const nav = $('wl'); if (nav.classList.contains('open') && (e.target === nav || !nav.contains(e.target))) wlOpen(false); }); // e.target === nav: a tap on the dimmed backdrop
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('wl').classList.contains('open')) { wlOpen(false); $('wl').querySelector('.wl-tog')?.focus(); } });

  // ---------- overview table ----------
  const disagrees = (m) => !!(m.ai && ((m.ai.stance === 'bullish' && m.score < -0.15) || (m.ai.stance === 'bearish' && m.score > 0.15)));
  let OV_SORT = { k: '', dir: -1 };
  try { OV_SORT = Object.assign(OV_SORT, JSON.parse(localStorage.getItem('ov-sort')) || {}); } catch { /* default order */ }
  function drawOverview() {
    const tb = $('ov-table'); tb.replaceChildren();
    const key = { name: (m) => (m.id === 'NATGAS' ? 'NATGAS' : m.name || '').toLowerCase(), changePct: (m) => m.changePct, lean: (m) => m.h && m.h[H] && m.h[H].pUp, rsi: (m) => m.rsi };
    const cols = [['name', 'Market'], [null, 'Price'], ['changePct', 'Today'], ['lean', `${H}-day lean`], [null, `${H}-day likely range`, 'hide-sm'], [null, 'Analyst'], [null, '15m · 1h · 1d'], ['rsi', 'RSI 14', 'hide-sm'], [null, 'Next event', 'hide-sm']];
    const head = el('tr');
    for (const [k, label, c] of cols) {
      const th = el('th', c ? { class: c } : {});
      if (k) { const b = el('button', { type: 'button', 'aria-pressed': String(OV_SORT.k === k), title: 'Sort by ' + label.toLowerCase() }, label + (OV_SORT.k === k ? (OV_SORT.dir < 0 ? ' ↓' : ' ↑') : '')); b.addEventListener('click', () => { OV_SORT = OV_SORT.k === k ? (OV_SORT.dir < 0 ? { k, dir: 1 } : { k: '', dir: -1 }) : { k, dir: k === 'name' ? 1 : -1 }; try { localStorage.setItem('ov-sort', JSON.stringify(OV_SORT)); } catch { /* ignore */ } drawOverview(); }); th.append(b); }
      else th.textContent = label;
      head.append(th);
    }
    tb.append(head);
    const rows = [...INDEX.markets];
    if (OV_SORT.k && key[OV_SORT.k]) rows.sort((a, b) => { const x = key[OV_SORT.k](a), y = key[OV_SORT.k](b); if (x == null || y == null) return (x == null) - (y == null); return (x < y ? -1 : x > y ? 1 : 0) * OV_SORT.dir; });
    for (const m of rows) {
      const tr = el('tr', { class: 'row', 'aria-current': String(m.id === CUR_ID) });
      tr.addEventListener('click', () => select(m.id));
      const dec = m.decimals ?? 3, h = m.h && m.h[H];
      const td = (cls, ...kids) => { const c = el('td', cls ? { class: cls } : {}); c.append(...kids.filter((x) => x != null)); tr.append(c); return c; };
      const sub = (t) => el('span', { class: 'sub' }, t);
      const nm = el('button', { class: 'nm', type: 'button' }, m.id === 'NATGAS' ? 'NATGAS' : m.name);
      td('', nm, sub(m.id === 'NATGAS' ? 'Henry Hub' : [m.symbol, m.exchange].filter(Boolean).join(' · ')));
      if (m.last == null) { const c = td('flat', document.createTextNode(m.error ? 'No data' : 'Preparing')); c.setAttribute('colspan', '8'); tb.append(tr); continue; }
      td('', document.createTextNode(fmtNum(m.last, dec)), sub(m.market === 'open' ? 'open' : m.market === 'break' ? 'daily break' : 'closed'));
      td(cls(m.changePct), document.createTextNode(m.changePct != null ? sp(m.changePct) : '—'));
      const leanCls = m.score > 0.15 ? 'up' : m.score < -0.15 ? 'down' : 'flat';
      td(leanCls, document.createTextNode(h ? `${Math.round(100 * h.pUp)}% higher` : '—'), sub(m.bias || ''));
      td('hide-sm', document.createTextNode(h && h.lo68 != null ? `${fmtNum(h.lo68, dec)} – ${fmtNum(h.hi68, dec)}` : '—'), h && h.events ? el('span', { class: 'sub warn' }, 'event before target') : null);
      const st = m.ai && m.ai.stance;
      td(st === 'bullish' ? 'up' : st === 'bearish' ? 'down' : 'flat', document.createTextNode(st ? st[0].toUpperCase() + st.slice(1) : '—'), disagrees(m) ? el('span', { class: 'sub warn' }, 'Disagrees with model') : null);
      { // one arrow per timeframe (15 minutes, 1 hour, 1 day) and the verdict under them
        const c = td(''), arrows = el('span', { class: 'tfa' });
        if (m.tf && m.tf.l) { for (const ch of m.tf.l) arrows.append(el('span', { class: ch === 'u' ? 'up' : ch === 'd' ? 'down' : 'flat' }, ch === 'u' ? '▲' : ch === 'd' ? '▼' : ch === 's' ? '◆' : '·')); c.append(arrows, sub(m.tf.title)); }
        else c.textContent = '—';
      }
      td('hide-sm' + (m.rsi >= 70 ? ' down' : m.rsi <= 30 ? ' up' : ''), document.createTextNode(m.rsi != null ? Math.round(m.rsi) : '—'), m.rsi >= 70 ? sub('overbought') : m.rsi <= 30 ? sub('oversold') : null);
      td('hide-sm', document.createTextNode(m.next ? m.next.name.replace(/ \(expected date\)/, '') : '—'), m.next ? sub(m.next.allDay ? dayName(m.next.date) : new Date(m.next.at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })) : null);
      tb.append(tr);
    }
  }
  { let open = window.innerWidth >= 900; try { const v = localStorage.getItem('ov-open'); if (v != null) open = v === '1'; } catch { /* default */ } $('ov').open = open; }
  $('ov').addEventListener('toggle', () => { try { localStorage.setItem('ov-open', $('ov').open ? '1' : '0'); } catch { /* ignore */ } });

  // ---------- search ----------
  let COMMODITIES = null, FILTER = '', st;
  // Common CFD names -> the market most people mean (shown first)
  const ALIASES = [
    [/^(gold|xau)/i, { symbol: 'XAU/USD', instrument_name: 'Gold Spot (US dollar)', instrument_type: 'Precious Metal', _commodity: true }],
    [/^(silver|xag)/i, { symbol: 'XAG/USD', instrument_name: 'Silver Spot (US dollar)', instrument_type: 'Precious Metal', _commodity: true }],
    [/^(platinum|xpt)/i, { symbol: 'XPT/USD', instrument_name: 'Platinum Spot (US dollar)', instrument_type: 'Precious Metal', _commodity: true }],
    [/^(palladium|xpd)/i, { symbol: 'XPD/USD', instrument_name: 'Palladium Spot (US dollar)', instrument_type: 'Precious Metal', _commodity: true }],
    [/^(copper)/i, { symbol: 'HG1', instrument_name: 'Copper Spot', instrument_type: 'Industrial Metal', _commodity: true }],
    [/^(brent|uk ?oil|ukoil)/i, { symbol: 'Brent front month', instrument_name: 'Brent crude oil (front-month futures)', instrument_type: 'Energy Resource', exchange: 'ICE', _commodity: true, _builtin: true }],
    [/^(oil|crude|wti|us ?oil|usoil)/i, { symbol: 'WTI/USD', instrument_name: 'Crude Oil WTI Spot', instrument_type: 'Energy Resource', _commodity: true }],
    [/^(bitcoin|btc)/i, { symbol: 'BTC/USD', instrument_name: 'Bitcoin / US Dollar', instrument_type: 'Digital Currency', exchange: '' }],
    [/^(ethereum|eth)/i, { symbol: 'ETH/USD', instrument_name: 'Ethereum / US Dollar', instrument_type: 'Digital Currency', exchange: '' }],
    [/^(solana|sol)/i, { symbol: 'SOL/USD', instrument_name: 'Solana / US Dollar', instrument_type: 'Digital Currency', exchange: '' }],
    [/^(dax|de ?40|ger ?40|germany ?40)/i, { symbol: 'GDAXI', instrument_name: 'DAX index (Germany 40)', instrument_type: 'Index', exchange: 'XETR' }],
    [/^(s&p|sp ?500|spx|us ?500)/i, { symbol: 'SPX', instrument_name: 'S&P 500 index (US 500)', instrument_type: 'Index', exchange: 'NYSE' }],
    [/^(nasdaq|ndx|us ?tech|us ?100)/i, { symbol: 'NDX', instrument_name: 'Nasdaq 100 index (US Tech 100)', instrument_type: 'Index', exchange: 'NASDAQ' }],
    [/^(dow|djia|dji|us ?30)/i, { symbol: 'DJI', instrument_name: 'Dow Jones Industrial Average (US 30)', instrument_type: 'Index', exchange: 'NYSE' }],
    [/^(ftse|uk ?100)/i, { symbol: 'FTSE', instrument_name: 'FTSE 100 index (UK 100)', instrument_type: 'Index', exchange: 'LSE' }],
    [/^(nikkei|jp ?225|n225)/i, { symbol: 'N225', instrument_name: 'Nikkei 225 index (Japan 225)', instrument_type: 'Index', exchange: 'JPX' }]
  ];
  function openSearch() { $('search').classList.add('open'); $('q').focus(); if (!$('results').children.length) runSearch(); }
  $('search-close').addEventListener('click', () => $('search').classList.remove('open'));
  $('q').addEventListener('input', () => { clearTimeout(st); st = setTimeout(runSearch, 300); });
  document.querySelectorAll('#filters button').forEach((b) => b.addEventListener('click', () => {
    FILTER = b.dataset.f; document.querySelectorAll('#filters button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); runSearch();
  }));
  // Twelve Data says which plan each listing needs (show_plan=true). Only known paid tiers are blocked, so an unexpected answer never hides a free market.
  const paidPlan = (r) => { const p = String(r?.access?.plan || '').trim(); return /^(grow|pro|ultra|enterprise|venture)/i.test(p) ? p : ''; };
  function catOf(r) {
    const t = (r.instrument_type || r.category || '').toLowerCase();
    if (r._commodity) return /metal/.test(t) ? 'metal' : 'energy';
    if (/physical currency/.test(t)) return 'fx';
    if (/digital currency/.test(t)) return 'crypto';
    if (/index/.test(t)) return 'index';
    if (/etf/.test(t)) return 'etf';
    return 'equity';
  }
  async function runSearch() {
    const q = $('q').value.trim();
    const ul = $('results');
    let rows = [];
    try {
      if (!COMMODITIES) COMMODITIES = (await fetch('https://api.twelvedata.com/commodities').then((r) => r.json())).data || [];
      const ql = q.toLowerCase();
      const com = COMMODITIES.filter((c) => !q || c.symbol.toLowerCase().includes(ql) || c.name.toLowerCase().includes(ql) || (c.category || '').toLowerCase().includes(ql))
        .map((c) => ({ symbol: c.symbol, instrument_name: c.name, instrument_type: c.category, exchange: '', _commodity: true }));
      let api = [];
      if (q.length >= 2) api = (await fetch(`https://api.twelvedata.com/symbol_search?symbol=${encodeURIComponent(q)}&outputsize=30&show_plan=true`).then((r) => r.json())).data || [];
      const al = q ? ALIASES.filter(([re]) => re.test(q)).map(([, r]) => ({ ...r, exchange: r.exchange || '', _alias: true })) : [];
      rows = [...al, ...com, ...api].filter((r, i, arr) => arr.findIndex((x) => x.symbol === r.symbol && (x.exchange || '') === (r.exchange || '')) === i);
    } catch (e) { ul.replaceChildren(el('li', {}, 'Search is unavailable right now (' + e.message + ').')); return; }
    const want = (r) => { const c = catOf(r); return !FILTER || (FILTER === 'commodity' ? ['metal', 'energy'].includes(c) : FILTER === 'equity' ? ['equity', 'etf'].includes(c) : c === FILTER); };
    const Q = q.toUpperCase();
    const prefer = (r) => (paidPlan(r) ? 10 : 0) + (r._alias ? -4 : r.symbol.toUpperCase() === Q && !/stock/i.test(r.instrument_type || '') || r.symbol.toUpperCase().replace('/', '') === Q.replace('/', '') ? -3
      : r._commodity && /\/USD$/.test(r.symbol) && !/gram/i.test(r.instrument_name) ? -2
      : /\/USD$/.test(r.symbol) && /physical currency|digital currency/i.test(r.instrument_type) ? -1
      : r._commodity ? 0 : /physical currency|digital currency|index/i.test(r.instrument_type) ? 1 : /^(NASDAQ|NYSE)$/i.test(r.exchange) ? 2 : 3);
    rows = rows.filter(want).filter((r) => !/warrant|certificate|structured|bond/i.test(r.instrument_type || '')).sort((a, b) => prefer(a) - prefer(b)).slice(0, 25);
    const have = new Set(INDEX.markets.map((m) => m.symbol + '|' + (m.exchange || '')));
    ul.replaceChildren(...rows.map((r) => {
      const cat = catOf(r);
      const li = el('li');
      const left = el('div');
      left.append(el('div', { class: 'rn' }, `${r.instrument_name}`), el('div', { class: 'rm' }, [r.symbol, r.exchange, r.country, catName(cat)].filter(Boolean).join(' · ')));
      const exch = ['equity', 'etf', 'index'].includes(cat) ? r.exchange : '';
      const already = have.has(r.symbol + '|' + exch) || have.has(r.symbol + '|');
      const full = INDEX.markets.filter((m) => m.id !== 'NATGAS').length >= (INDEX.maxMarkets || 8);
      const paid = paidPlan(r);
      const btn = already ? el('span', { class: 'rm' }, 'On your list')
        : paid ? el('span', { class: 'rm', title: `This listing needs the Twelve Data ${paid} plan. Pick the US listing, which is in the free plan.` }, `Paid data plan (${paid})`)
        : r._builtin ? el('span', { class: 'rm', title: 'Uses a separate free data source; ask Claude to add it back' }, 'Ask Claude to add')
        : el('a', { class: 'btn', target: '_blank', rel: 'noopener', href: issueUrl(`watchlist: add ${r.symbol}`, { action: 'add', symbol: r.symbol, name: r.instrument_name, exchange: exch, type: r.instrument_type || '', category: cat }), title: full ? 'Watchlist is full (8 markets): remove one first' : 'Opens a pre-filled request on GitHub' }, full ? 'List full' : 'Add');
      li.append(left, btn); return li;
    }));
    if (!rows.length) ul.replaceChildren(el('li', {}, q ? 'No matches. Try the symbol (e.g. XAU/USD, EUR/USD, AAPL, BTC/USD).' : 'Type to search.'));
  }

  function setTabs() {
    document.querySelectorAll('.seg button').forEach((b) => b.setAttribute('aria-selected', String(+b.dataset.h === H)));
  }
  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
    H = +b.dataset.h; setHash(); drawWatchlist(); render();
  }));
  window.addEventListener('hashchange', () => { const ph = parseHash(); if (ph.h) H = ph.h; if (ph.id && ph.id !== CUR_ID) { CUR_ID = ph.id; drawWatchlist(); loadMarket(); } else render(); });
  let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(render, 120); });

  function statusLine() {
    if (!DATA) return;
    const mk = { open: 'Market open', closed: 'Market closed', break: 'Daily break (17:00–18:00 ET)' }[DATA.market] || '';
    $('status').textContent = `${mk} · data ${ago(DATA.generatedAt)} · page checks every minute`;
    $('dot').className = 'dot' + (DATA.market === 'open' ? ' open' : '');
    const age = (Date.now() - Date.parse(DATA.generatedAt)) / 60000;
    const b = $('banner');
    if (DATA.price.stale) { b.textContent = 'Price sources did not answer on the last refresh; showing the last good price.'; b.className = 'banner show'; }
    else if (age > 15) { b.textContent = `The server data is ${Math.round(age)} minutes old (it normally refreshes every few minutes). Numbers below may be out of date.`; b.className = 'banner show'; }
    else b.className = 'banner';
  }

  // Edison Growth (index.html + edison.js) listens for these events to draw its own extras.
  const mwState = () => ({ DATA, INDEX, H, CUR_ID });
  const emit = (name) => { try { document.dispatchEvent(new CustomEvent(name, { detail: mwState() })); } catch { /* old browser */ } };
  // A table box that scrolls sideways can be reached with the keyboard (and is announced as a region); one that fits is not a tab stop.
  function scrollRegions() {
    document.querySelectorAll('.tbl-wrap').forEach((w) => {
      if (w.clientWidth && w.scrollWidth > w.clientWidth + 1) { w.tabIndex = 0; w.setAttribute('role', 'region'); w.setAttribute('aria-label', 'Table, scrolls sideways'); }
      else { w.removeAttribute('tabindex'); w.removeAttribute('role'); w.removeAttribute('aria-label'); }
    });
  }
  function render() { try { renderInner(); } finally { scrollRegions(); emit('mw:render'); } }
  function renderInner() {
    setTabs();
    if (!DATA) { if (document.body.classList.contains('nodata')) { setView(); tvUpdate(); } return; }
    document.body.classList.toggle('nodata', !DATA.price);
    if (!DATA.price) {
      $('status').textContent = 'Waiting for price data'; $('dot').className = 'dot';
      const b = $('banner'); b.className = 'banner show';
      b.textContent = 'The price sources did not answer on the last server refresh (' + ago(DATA.generatedAt) + '). The page will fill in automatically once they do.';
      pcDestroy(); PC.key = null;
      setView(); tvUpdate(); drawTg();
      return;
    }
    const meta = DATA.meta || { id: 'NATGAS', name: 'Natural gas (Henry Hub)', symbol: 'NG front month', category: 'energy' };
    const isNG = meta.id === 'NATGAS';
    DEC = meta.decimals && !isNG ? meta.decimals : 3;
    CUR = isNG || meta.provider === 'cnbc' || (meta.category !== 'fx' && /\/USD$/.test(meta.symbol || '')) || /^(NASDAQ|NYSE|NYSE ARCA|CBOE|AMEX|BATS)$/i.test(meta.exchange || '') ? '$' : '';
    setHeader(meta);
    statusLine();
    const p = DATA.price, f = DATA.forecast, h = f.horizons[H];
    const closeWord = isNG || meta.provider === 'cnbc' ? 'settlement' : 'close';
    $('price').textContent = usd(p.last);
    $('chg').className = 'chg ' + cls(p.change);
    $('chg').textContent = p.change == null ? '' : `${p.change > 0 ? '+' : p.change < 0 ? '−' : ''}${Math.abs(p.change).toFixed(DEC)} (${sp(p.changePct)})`;
    $('asof').textContent = `Last trade ${new Date(p.asOf).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })} · vs previous ${closeWord} ${usd(p.prevClose)} · ${p.source || ''}`;

    $('fc-title').textContent = `${H}-day forecast · ${closeWord} ${dayName(h.targetDate)}`;
    const bc = f.score > 0.15 ? 'up' : f.score < -0.15 ? 'down' : 'flat';
    $('bias').textContent = f.bias; $('bias').className = 'bias ' + bc;
    $('fc-center').textContent = usd(h.center, 2);
    $('fc-pct').textContent = sp(h.changePct) + ' expected';
    $('fc-pct').className = 'fc-pct ' + cls(h.changePct);
    drawLean(h.pUp);
    $('r68').textContent = `${usd(h.lo68, 2)} – ${usd(h.hi68, 2)}`;
    $('r90').textContent = `${usd(h.lo90, 2)} – ${usd(h.hi90, 2)}`;
    { // self-tuning ranges and lean: say when the published widths or centre are the learned ones
      const t = $('r-tuned'); t.hidden = !h.tuned && !h.leanTuned;
      const parts = [];
      if (h.tuned) { const pct = (z, s0) => { const v = Math.round(100 * (z / s0 - 1)); return `${v < 0 ? '−' : '+'}${Math.abs(v)}%`; }; parts.push(el('b', {}, 'Self-tuned widths'), document.createTextNode(` · likely range ${pct(h.z68, 1)}, wide range ${pct(h.z90, 1.75)} vs standard, learned from past closes (see Method)`)); }
      if (h.leanTuned && h.centerStd) { if (parts.length) parts.push(el('br')); parts.push(el('b', {}, 'Self-tuned lean'), document.createTextNode(` · centre set by signal weights learned from the track record (standard lean: ${usd(h.centerStd, 2)})`)); }
      t.replaceChildren(...parts);
    }
    drawFcTimeframes(f);
    drawEvents(h);

    drawTimeframes(); drawAI(); setView(); tvUpdate(); pcUpdate(); drawTrack(); drawIntraday(); drawSignals(); drawLevels(); drawRisk(); drawNews(); drawAlerts(); drawSources();
    $('method').textContent = DATA.method;
  }

  // Model lean on the shared gauge: centred on 50/50, marker at the chance of a higher close, fill from the centre
  // (coloured only outside the 45-55% coin-flip band), one readout ("52% higher · about a coin flip").
  function drawLean(pUp) {
    const g = $('lean-g'), read = $('lean-read');
    if (pUp == null || !isFinite(pUp)) { g.replaceChildren(); g.hidden = true; read.textContent = ''; return; }
    g.hidden = false;
    const up = Math.round(100 * pUp), dn = 100 - up, d = pUp - 0.5, side = d > 0 ? 'up' : d < 0 ? 'down' : 'flat';
    const flip = Math.abs(d) < 0.05, strength = flip ? 'about a coin flip' : Math.abs(d) < 0.15 ? 'slight lean' : 'clear lean';
    const lead = up === dn ? '50 / 50' : up > dn ? `${up}% higher` : `${dn}% lower`;
    read.replaceChildren(el('b', { class: flip ? '' : side }, lead), document.createTextNode(` · ${strength}`));
    g.replaceChildren(gauge({ pos: 100 * pUp, fill: flip ? 'flat' : side,
      labels: [[25, 'lower', 'end'], [50, 'coin flip', 'mid'], [75, 'higher', 'end']],
      aria: `Model lean: ${up}% chance of a higher close, ${dn}% lower, ${strength}` }));
    g.title = `${dn}% lower · ${up}% higher`;
  }

  // ---------- main chart ----------
  function niceStep(raw) { const p = Math.pow(10, Math.floor(Math.log10(raw))); const m = raw / p; return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p; }
  function showTip(box, tip, ev, lines) {
    tip.replaceChildren(...lines.map((l, i) => el('div', i === 0 ? { class: 'h' } : {}, l)));
    tip.hidden = false;
    const r = box.getBoundingClientRect();
    let lx = ev.clientX - r.left + 12, ly = ev.clientY - r.top - 10;
    if (ev.pointerType && ev.pointerType !== 'mouse') ly = ev.clientY - r.top - tip.offsetHeight - 28; // above the finger
    if (lx + tip.offsetWidth > box.clientWidth) lx = ev.clientX - r.left - tip.offsetWidth - 12;
    tip.style.left = Math.max(0, lx) + 'px'; tip.style.top = Math.max(0, Math.min(ly, box.clientHeight - tip.offsetHeight)) + 'px';
  }

  // Chart tooltips that work by mouse and by finger. A mouse shows the tip on hover and hides it on leave.
  // A finger shows it on tap (pointerdown) and can drag sideways to scrub; the tip stays after lifting the finger
  // and hides on a tap outside the chart, or on a second tap at the same point. Only sideways drags are taken
  // (touch-action: pan-y), so vertical swipes on the chart still scroll the page.
  // show(ev) draws the tip for the pointer and returns a key for the point it picked; hide() clears it.
  let openTouchTip = null;
  document.addEventListener('pointerdown', (e) => {
    if (openTouchTip && !openTouchTip.node.contains(e.target)) { const h = openTouchTip.hide; openTouchTip = null; h(); }
  }, { passive: true, capture: true });
  function chartTip(node, show, hide) {
    node.style.touchAction = 'pan-y';
    let down = null; // the finger currently on the chart: { id, key, wasKey, moved }
    const shownKey = () => (openTouchTip && openTouchTip.node === node ? openTouchTip.key : undefined);
    const hideAll = () => { if (openTouchTip && openTouchTip.node === node) openTouchTip = null; hide(); };
    node.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') { show(e); return; }
      const wasKey = shownKey(), key = show(e);
      down = { id: e.pointerId, key, wasKey, moved: false };
      openTouchTip = { node, hide, key };
    });
    node.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse') { show(e); return; }
      if (!down || e.pointerId !== down.id) return;
      const key = show(e);
      if (key !== down.key) down.moved = true;
      down.key = key; if (openTouchTip) openTouchTip.key = key;
    });
    node.addEventListener('pointerup', (e) => {
      if (!down || e.pointerId !== down.id) return;
      const d = down; down = null;
      if (!d.moved && d.wasKey !== undefined && d.wasKey === d.key) hideAll(); // second tap on the same point
    });
    node.addEventListener('pointercancel', (e) => { if (down && e.pointerId === down.id) down = null; }); // page scroll took over: keep the tip
    node.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
  }

  // ---------- AI analyst card ----------
  function drawAI() {
    const box = $('ai-body'); box.replaceChildren();
    const a = DATA.ai, pill = $('ai-stance');
    pill.hidden = true;
    if (!a || a.status === 'off') { box.append(el('p', { class: 'empty' }, 'AI analyst is waiting for its free Groq key: add a GROQ_API_KEY repository secret (see README).')); return; }
    // the free AI allowance is used up until a.waitUntil
    const paused = a.waitUntil && Date.parse(a.waitUntil) > Date.now() ? new Date(a.waitUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    if (a.status === 'pending') { box.append(el('p', { class: 'empty' }, paused ? `The free AI allowance is used up for now, so the first analyst note for this market is written after about ${paused}.` : 'The first analyst note for this market is being written. It appears within about 10 minutes.')); return; }
    if (a.status === 'error') { box.append(el('p', { class: 'empty' }, paused ? `The free AI allowance is used up for now; the analyst note is tried again after about ${paused}.` : `The analyst note could not be written: ${a.error || 'unknown error'}. It retries on the next refresh.`)); return; }
    pill.hidden = false;
    pill.textContent = `${a.stance[0].toUpperCase() + a.stance.slice(1)} · ${a.confidence} confidence`;
    pill.className = 'bias ' + (a.stance === 'bullish' ? 'up' : a.stance === 'bearish' ? 'down' : 'flat');
    const fScore = DATA.forecast.score;
    if ((a.stance === 'bullish' && fScore < -0.15) || (a.stance === 'bearish' && fScore > 0.15)) box.append(el('p', { class: 'ev-line', style: 'margin:10px 0 0' }, `The analyst (${a.stance}) and the quant model (${DATA.forecast.bias.toLowerCase()}) point in opposite directions here. Treat the direction as unsettled.`));
    box.append(el('h3', {}, a.headline), el('p', {}, a.summary));
    const ol = a.outlook?.[`${H}d`];
    if (ol) { const d = el('div', { class: 'ai-outlook' }); d.append(el('b', {}, `Next ${H} day${H > 1 ? 's' : ''}: `), document.createTextNode(ol)); box.append(d); }
    const cols = el('div', { class: 'cols' });
    const section = (title, items) => { if (!items?.length) return null; const d = el('div'); d.append(el('h4', {}, title)); const ul = el('ul'); items.forEach((t) => ul.append(el('li', {}, t))); d.append(ul); return d; };
    [section('Chart', a.chart), section('News flow', a.news)].forEach((d) => d && cols.append(d));
    const lv = el('div');
    if (a.levels?.support?.length || a.levels?.resistance?.length) {
      lv.append(el('h4', {}, 'Levels to watch'));
      // highest first with the live price in its place; colour by type (resistance red, support green), the nearest of
      // each type filled, and a dashed outline when the price has already crossed the level
      const row = el('div', { class: 'lv' }), now = DATA.price?.last;
      const items = [...(a.levels.resistance || []).map((v) => ({ v, t: 'r' })), ...(a.levels.support || []).map((v) => ({ v, t: 's' }))].sort((x, y) => y.v - x.v);
      const nearR = Math.min(...items.filter((x) => x.t === 'r' && x.v >= now).map((x) => x.v));
      const nearS = Math.max(...items.filter((x) => x.t === 's' && x.v <= now).map((x) => x.v));
      let placed = now == null;
      const pct = (v) => (now ? ` (${v > now ? '+' : ''}${(100 * (v / now - 1)).toFixed(1)}%)` : '');
      for (const x of items) {
        if (!placed && x.v < now) { row.append(el('span', { class: 'now', title: 'Live price' }, `Now ${fmtNum(now, DEC)}`)); placed = true; }
        const crossed = now != null && (x.t === 'r' ? x.v < now : x.v > now);
        const near = x.v === (x.t === 'r' ? nearR : nearS);
        const cls = [x.t === 'r' ? 'r down' : 's up', near ? 'near' : '', crossed ? 'crossed' : ''].filter(Boolean).join(' ');
        const what = x.t === 'r' ? 'Resistance' : 'Support';
        const title = `${what} ${fmtNum(x.v, DEC)}${pct(x.v)}${crossed ? (x.t === 'r' ? ': the price is already above it, so it may now act as support' : ': the price is already below it, so it may now act as resistance') : near ? `: the nearest ${what.toLowerCase()}` : ''}`;
        row.append(el('span', { class: cls, title }, `${x.t.toUpperCase()} ${fmtNum(x.v, DEC)}`));
      }
      if (!placed) row.append(el('span', { class: 'now', title: 'Live price' }, `Now ${fmtNum(now, DEC)}`));
      lv.append(row, el('p', { class: 'lv-key' }, 'R resistance (sellers above) · S support (buyers below) · filled = nearest · dashed = already crossed'));
      cols.append(lv);
    }
    [section('What would change the view', a.flip), section('Risks to watch', a.risks)].forEach((d) => d && cols.append(d));
    box.append(cols);
    const id = String(a.model || '');
    const pretty = (x) => x.replace(/^.*\//, '').replace(/^gpt-/i, 'GPT-').replace(/-mini$/i, ' mini').replace(/^llama-/i, 'Llama ').replace(/-versatile$/i, '').replace(/-/g, ' ');
    const model = a.provider === 'github' ? `${pretty(id)} via GitHub Models`
      : a.provider === 'groq' ? `${pretty(id)} via Groq`
      : id.replace(/^claude-/, 'Claude ').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-/g, ' ').replace(/\b(opus|sonnet|haiku|fable)\b/i, (w) => w[0].toUpperCase() + w.slice(1));
    box.append(el('div', { class: 'foot' }, `Written ${ago(a.at)} by ${model} when price was ${usd(a.price)}. It weighs the chart and news above; refreshed about every hour while the market is open (every 6 hours when closed), sooner after big moves.${paused ? ` The free AI allowance is used up for now, so this note is kept until about ${paused}.` : a.lastError ? ' Last refresh attempt failed, showing the previous note.' : ''} Market commentary, not financial advice.`));
  }

  // ---------- pro chart (TradingView Lightweight Charts) ----------
  const LWC = window.LightweightCharts;
  const PC = { main: null, rsi: null, macd: null, s: {}, key: null, themeKey: null, syncing: false, legendMap: null, n: 0, future: 0 };
  const store = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const keep = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };
  let PC_TF = store('pc-tf', '6M');
  const PC_SHOW = Object.assign({ ma20: true, ma50: true, ma200: false, bb: false, fc: true, rsi: true, macd: false }, store('pc-show', {}));
  const TF_BARS = { '1M': 22, '3M': 66, '6M': 130, '1Y': 260 };
  if (!['1D', '1W', '1M', '3M', '6M', '1Y'].includes(PC_TF)) PC_TF = '6M';

  // TradingView's default candle colours (both themes), so the Forecast view matches the Live chart
  const cssVar = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const CANDLE_UP = cssVar('--candle-up') || '#089981', CANDLE_DOWN = cssVar('--candle-down') || '#F23645'; // design system tokens
  const probeEl = document.createElement('span');
  function rgba(v) { // resolve a theme colour (incl. #rrggbbaa) to rgb()/rgba() for the chart canvas
    if (!probeEl.isConnected) { probeEl.style.display = 'none'; document.body.append(probeEl); }
    probeEl.style.color = '';
    probeEl.style.color = v.startsWith('--') ? `var(${v})` : v;
    return getComputedStyle(probeEl).color;
  }
  function sd(a) { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length); }
  const IND = {
    sma(c, n) { const o = new Array(c.length).fill(null); let t = 0; for (let i = 0; i < c.length; i++) { t += c[i]; if (i >= n) t -= c[i - n]; if (i >= n - 1) o[i] = t / n; } return o; },
    ema(c, n) { const o = new Array(c.length).fill(null); const k = 2 / (n + 1); let e = null; for (let i = 0; i < c.length; i++) { if (i === n - 1) e = c.slice(0, n).reduce((a, b) => a + b, 0) / n; else if (i >= n) e = c[i] * k + e * (1 - k); if (i >= n - 1) o[i] = e; } return o; },
    rsi(c, n = 14) {
      const o = new Array(c.length).fill(null); let g = 0, l = 0;
      for (let i = 1; i < c.length; i++) {
        const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
        if (i <= n) { g += up; l += dn; if (i === n) { g /= n; l /= n; o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } }
        else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
      }
      return o;
    },
    bb(c, n = 20, k = 2) {
      const m = IND.sma(c, n);
      const dev = m.map((v, i) => (v == null ? null : sd(c.slice(i - n + 1, i + 1))));
      return { mid: m, up: m.map((v, i) => (v == null ? null : v + k * dev[i])), lo: m.map((v, i) => (v == null ? null : v - k * dev[i])) };
    },
    macd(c) {
      const a = IND.ema(c, 12), b = IND.ema(c, 26);
      const line = c.map((_, i) => (a[i] == null || b[i] == null ? null : a[i] - b[i]));
      const start = line.findIndex((v) => v != null);
      const sig = new Array(c.length).fill(null);
      if (start >= 0) IND.ema(line.slice(start), 9).forEach((v, j) => { sig[start + j] = v; });
      return { line, sig, hist: line.map((v, i) => (v == null || sig[i] == null ? null : v - sig[i])) };
    }
  };

  function chartOpts() {
    return {
      autoSize: true,
      layout: { background: { type: 'solid', color: 'transparent' }, textColor: rgba('--muted'), fontFamily: cssVar('--font') || 'sans-serif', fontSize: 11 },
      grid: { vertLines: { color: rgba('--grid') }, horzLines: { color: rgba('--grid') } },
      rightPriceScale: { borderColor: rgba('--line'), minimumWidth: 64 },
      timeScale: { borderColor: rgba('--line'), rightOffset: 3, minBarSpacing: 2 },
      crosshair: { mode: LWC.CrosshairMode.Normal, vertLine: { color: rgba('--cursor'), labelBackgroundColor: rgba('--muted') }, horzLine: { color: rgba('--cursor'), labelBackgroundColor: rgba('--muted') } },
      localization: { priceFormatter: (v) => fmtNum(v, DEC) }
    };
  }
  function pcDestroy() { for (const k of ['main', 'rsi', 'macd']) if (PC[k]) { PC[k].remove(); PC[k] = null; } PC.s = {}; PC.pl = []; PC.fan = null; PC.fanData = null; }
  // extra horizontal lines on the Forecast view (Edison Growth draws stop / target / key levels with these)
  let EXTRA_LINES = [];
  function applyExtraLines() {
    const c = PC.s.candles; if (!c) return;
    (PC.pl || []).forEach((l) => { try { c.removePriceLine(l); } catch { /* gone */ } });
    PC.pl = EXTRA_LINES.filter((x) => x && isFinite(x.price)).map((x) => c.createPriceLine({ price: x.price, color: rgba(x.color || '--muted'), lineWidth: x.width || 1, lineStyle: x.solid ? LWC.LineStyle.Solid : LWC.LineStyle.Dashed, axisLabelVisible: x.label !== false, title: x.title || '' }));
  }
  function pcBuild() {
    pcDestroy();
    const o = chartOpts();
    const sub = { ...o, layout: { ...o.layout, attributionLogo: false }, timeScale: { ...o.timeScale, visible: false }, rightPriceScale: { ...o.rightPriceScale, scaleMargins: { top: 0.15, bottom: 0.08 } } };
    PC.main = LWC.createChart($('pc-main'), o);
    PC.rsi = LWC.createChart($('pc-rsi'), sub);
    PC.macd = LWC.createChart($('pc-macd'), sub);
    const line = (chart, color, extra = {}) => chart.addLineSeries({ color: rgba(color), lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, ...extra });
    PC.s.candles = PC.main.addCandlestickSeries({ upColor: CANDLE_UP, downColor: CANDLE_DOWN, wickUpColor: CANDLE_UP, wickDownColor: CANDLE_DOWN, borderVisible: false });
    PC.s.ma20 = line(PC.main, '--c-ma20'); PC.s.ma50 = line(PC.main, '--c-ma50'); PC.s.ma200 = line(PC.main, '--c-ma200');
    PC.s.bbU = line(PC.main, '--c-bb', { lineWidth: 1 }); PC.s.bbL = line(PC.main, '--c-bb', { lineWidth: 1 });
    PC.s.bbM = line(PC.main, '--c-bb', { lineWidth: 1, lineStyle: LWC.LineStyle.Dotted });
    PC.fan = new FanPrimitive(); PC.s.candles.attachPrimitive(PC.fan);
    PC.s.rsi = line(PC.rsi, '--accent', { lastValueVisible: true });
    PC.s.rsi.createPriceLine({ price: 70, color: rgba('--down'), lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, axisLabelVisible: false });
    PC.s.rsi.createPriceLine({ price: 30, color: rgba('--up'), lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, axisLabelVisible: false });
    PC.s.hist = PC.macd.addHistogramSeries({ priceLineVisible: false, lastValueVisible: false });
    PC.s.macd = line(PC.macd, '--accent'); PC.s.sig = line(PC.macd, '--c-signal');
    // keep the three panes panned and zoomed together
    const charts = [PC.main, PC.rsi, PC.macd];
    charts.forEach((c) => c.timeScale().subscribeVisibleLogicalRangeChange((r) => {
      if (PC.syncing || !r) return;
      PC.syncing = true; charts.forEach((d) => { if (d !== c) d.timeScale().setVisibleLogicalRange(r); }); PC.syncing = false;
    }));
    PC.main.subscribeCrosshairMove((p) => pcLegend(p && p.time, p && p.logical));
    PC.themeKey = cssVar('--bg');
  }
  function timeKey(t) { return typeof t === 'string' ? t : typeof t === 'number' ? String(t) : t && t.year ? `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}` : null; }
  function pcLegend(time, logical) {
    const L = PC.legendMap; if (!L) return;
    const box = $('pc-legend'); box.replaceChildren();
    const add = (label, val, color) => { const s1 = el('span'); if (color) s1.style.color = rgba(color); if (label) s1.append(document.createTextNode(label + ' ')); s1.append(el('b', {}, val)); box.append(s1); };
    const F = PC.fanData;
    if (F && PC_SHOW.fc && logical != null && logical > PC.n - 0.5) { // hovering the forecast fan
      const K = F.slots.length, k = Math.min(K, Math.max(1, Math.ceil(((logical - (PC.n - 1)) * K) / F.span - 0.5))), sl = F.slots[k - 1], v = F.at(sl.s);
      box.append(el('span', {}, `${sl.label} · forecast`));
      add('Centre', fmtNum(v.c, DEC), F.colorVar);
      add('Likely', `${fmtNum(v.l68, DEC)}–${fmtNum(v.h68, DEC)}`);
      add('Wide', `${fmtNum(v.l90, DEC)}–${fmtNum(v.h90, DEC)}`);
      return;
    }
    const t = (time && L.get(timeKey(time))) || L.get('__last');
    if (!t) return;
    box.append(el('span', {}, t.label));
    if (t.o != null) { add('O', fmtNum(t.o, DEC)); add('H', fmtNum(t.h, DEC)); add('L', fmtNum(t.l, DEC)); add('C', fmtNum(t.c, DEC)); if (t.chg != null) add('', sp(t.chg)); }
    if (PC_SHOW.ma20 && t.ma20 != null) add('MA20', fmtNum(t.ma20, DEC), '--c-ma20');
    if (PC_SHOW.ma50 && t.ma50 != null) add('MA50', fmtNum(t.ma50, DEC), '--c-ma50');
    if (PC_SHOW.ma200 && t.ma200 != null) add('MA200', fmtNum(t.ma200, DEC), '--c-ma200');
    if (PC_SHOW.bb && t.bbU != null) add('BB', `${fmtNum(t.bbL, DEC)}–${fmtNum(t.bbU, DEC)}`, '--c-bb');
    const md = DEC > 3 ? DEC : 3;
    $('pc-rsi-tag').textContent = t.rsi != null ? `RSI 14 · ${t.rsi.toFixed(1)}` : 'RSI 14';
    $('pc-macd-tag').textContent = t.macd != null ? `MACD 12, 26, 9 · ${t.macd.toFixed(md)} · signal ${t.sig != null ? t.sig.toFixed(md) : '—'}` : 'MACD 12, 26, 9';
  }
  // ---------- forecast fan ----------
  // The forecast card gives centre, likely (68%) and wide (90%) ranges at the target close. On the chart they become a fan
  // that starts at the latest price and widens with the square root of time, so the end of the fan is exactly the card's numbers.
  const nyFmt = (() => { try { return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch { return null; } })();
  function nyWallMs(ymd, hh, mm) { // a New York wall-clock time on a date, in ms
    const guess = Date.parse(`${ymd}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`);
    if (!nyFmt) return guess + 5 * 36e5;
    const q = Object.fromEntries(nyFmt.formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
    return guess - (Date.UTC(+q.year, q.month - 1, +q.day, +q.hour % 24, +q.minute) - guess);
  }
  function closeMs(ymd) { // when the forecast's target close happens (the same close times the server counts sessions by)
    const m = DATA.meta || {};
    if (m.category === 'crypto') return Date.parse(ymd + 'T00:00:00Z') + 864e5;
    if (m.id === 'NATGAS' || m.provider === 'cnbc') return nyWallMs(ymd, 14, 30);
    if (['equity', 'etf', 'index'].includes(m.category)) return nyWallMs(ymd, 16, 0);
    return nyWallMs(ymd, 17, 0);
  }
  function fcShape(h, L0) {
    const mH = Math.log(h.center / L0), sH = (Math.log(h.hi68) - Math.log(h.lo68)) / 2;
    const z = sH > 0 ? (Math.log(h.hi90) - Math.log(h.lo90)) / 2 / sH : 1.75;
    return (s) => { const m = mH * s, w = sH * Math.sqrt(Math.max(0, s)), e = (x) => L0 * Math.exp(x); return { c: e(m), l68: e(m - w), h68: e(m + w), l90: e(m - z * w), h90: e(m + z * w) }; };
  }
  function fanSlots(rows, intra, p, f) {
    const h = f && f.horizons && f.horizons[H];
    if (!h || !(h.center > 0) || !(h.lo68 > 0) || !(h.lo90 > 0)) return null;
    const L0 = p.last ?? rows[rows.length - 1].close;
    const T = closeMs(h.targetDate), nowMs = Math.min(Date.parse(p.asOf) || Date.now(), T - 60e3);
    const frac = (ms) => Math.min(1, Math.max(0, (ms - nowMs) / (T - nowMs)));
    const closeWord = (DATA.meta?.id === 'NATGAS' || DATA.meta?.provider === 'cnbc') ? 'settlement' : 'close';
    const target = `${dayName(h.targetDate)} ${closeWord}`;
    const slots = [], ws = []; let squeezed = false;
    if (intra) {
      const n = rows.length, lastK = rows[n - 1].k, real = Math.max(1, Math.ceil((T - lastK) / intra.bucket)), cap = Math.max(12, n);
      const count = Math.min(real, cap), step = real > cap ? (T - lastK) / count : intra.bucket;
      squeezed = real > cap;
      const fmtT = (ms) => new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
      for (let i = 1; i <= count; i++) {
        const ms = i === count ? Math.max(T, lastK + i * step) : lastK + i * step, s = frac(ms);
        ws.push({ time: Math.round(ms / 1000 - new Date(ms).getTimezoneOffset() * 60) });
        slots.push({ s, label: s >= 1 ? target : fmtT(ms) });
      }
    } else {
      // the sessions after the last candle up to the target; when the target is the close of the last candle itself
      // (the session in progress), the fan takes one unlabelled slot to the right of it
      const everyDay = DATA.meta?.category === 'crypto', lastDate = rows[rows.length - 1].time;
      for (let d = new Date(lastDate + 'T00:00:00Z'); ;) {
        d = new Date(d.getTime() + 864e5); const ymd = d.toISOString().slice(0, 10);
        if (ymd > h.targetDate) break;
        if (!everyDay && d.getUTCDay() % 6 === 0) continue;
        slots.push({ s: ymd === h.targetDate ? 1 : frac(closeMs(ymd)), label: ymd === h.targetDate ? target : dayName(ymd) });
      }
      if (!slots.length) slots.push({ s: 1, label: target });
    }
    // daily views: a few sessions would be a sliver at the right edge, so the fan gets about a fifth of the visible bars
    // (no dates are put on the axis there; the fan carries its own target label)
    const span = intra ? slots.length : Math.max(slots.length, Math.round((TF_BARS[PC_TF] || 130) * 0.2));
    const at = fcShape(h, L0), end = at(1);
    const colorVar = f.score > 0.15 ? '--up' : f.score < -0.15 ? '--down' : '--neutral';
    return { slots, ws, span, at, end, h, L0, target, squeezed, stretched: span > slots.length, colorVar, targetShort: dayName(h.targetDate), min: intra ? end.l68 : end.l90, max: intra ? end.h68 : end.h90 };
  }
  const withAlpha = (rgb, a) => { const c = (rgb.match(/[\d.]+/g) || [0, 0, 0]).map(Number); return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`; };
  // Lightweight Charts series primitive: shaded bands under the candles, centre line and labels on top, price-axis labels
  class FanPrimitive {
    constructor() { this.d = null; this.on = true; this.req = null; this.axis = []; }
    attached({ chart, series, requestUpdate }) { this.chart = chart; this.series = series; this.req = requestUpdate; }
    detached() { this.chart = this.series = this.req = null; }
    set(d) {
      this.d = d;
      if (d) this.col = { main: rgba(d.colorVar), muted: rgba('--muted'), panel: rgba('--panel'), fg: rgba('--fg'), font: cssVar('--font') || 'sans-serif' };
      this.updateAllViews(); if (this.req) this.req();
    }
    show(on) { this.on = on; this.updateAllViews(); if (this.req) this.req(); }
    autoscaleInfo(from, to) { const d = this.d; return d && this.on && to >= d.start ? { priceRange: { minValue: d.min, maxValue: d.max } } : null; }
    updateAllViews() {
      const d = this.d, S = this.series;
      if (!d || !this.on || !S) { this.axis = []; return; }
      const mk = (price, back, text) => ({ coordinate: () => S.priceToCoordinate(price) ?? -100, text: () => fmtNum(price, DEC), textColor: () => text, backColor: () => back, visible: () => true, tickVisible: () => true });
      this.axis = [mk(d.end.c, this.col.main, this.col.panel)];
    }
    priceAxisViews() { return this.axis; }
    paneViews() {
      return [
        { zOrder: () => 'bottom', renderer: () => ({ draw: (t) => this.draw(t, false) }) },
        { zOrder: () => 'top', renderer: () => ({ draw: (t) => this.draw(t, true) }) }
      ];
    }
    path() { // [{x, v}] sampled along the fan
      const d = this.d, ts = this.chart.timeScale(), x0 = ts.logicalToCoordinate(d.start), x1 = ts.logicalToCoordinate(d.start + 1);
      if (x0 == null || x1 == null) return null;
      const K = d.slots.length, bar = (x1 - x0) * d.span / K, sAt = (u) => { const i = Math.floor(u); if (i >= K) return 1; const a = i ? d.slots[i - 1].s : 0, b = d.slots[i].s; return a + (b - a) * (u - i); };
      const N = Math.max(24, K * 4), out = [];
      for (let j = 0; j <= N; j++) { const u = (K * j) / N; out.push({ x: x0 + u * bar, v: d.at(sAt(u)) }); }
      return out;
    }
    draw(target, top) {
      const d = this.d; if (!d || !this.on || !this.chart || !this.series) return;
      target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
        const pts = this.path(); if (!pts) return;
        const y = (p) => this.series.priceToCoordinate(p);
        const C = this.col, line = (key) => { ctx.beginPath(); pts.forEach((q, i) => { const yy = y(q.v[key]); if (yy == null) return; i ? ctx.lineTo(q.x, yy) : ctx.moveTo(q.x, yy); }); ctx.stroke(); };
        const band = (lo, hi) => { ctx.beginPath(); pts.forEach((q, i) => (i ? ctx.lineTo(q.x, y(q.v[hi])) : ctx.moveTo(q.x, y(q.v[hi])))); for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(pts[i].x, y(pts[i].v[lo])); ctx.closePath(); ctx.fill(); };
        const x0 = pts[0].x, xe = pts[pts.length - 1].x;
        if (!top) {
          // "now" divider, then wide and likely bands
          ctx.save(); ctx.strokeStyle = withAlpha(C.muted, 0.45); ctx.setLineDash([2, 3]); ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(Math.round(x0) + 0.5, 0); ctx.lineTo(Math.round(x0) + 0.5, mediaSize.height); ctx.stroke(); ctx.restore();
          ctx.fillStyle = withAlpha(C.main, 0.12); band('l90', 'h90');
          ctx.fillStyle = withAlpha(C.main, 0.24); band('l68', 'h68');
          return;
        }
        ctx.save();
        ctx.lineWidth = 1; ctx.strokeStyle = withAlpha(C.main, 0.55); ctx.setLineDash([3, 3]); line('h90'); line('l90');
        ctx.setLineDash([]); ctx.strokeStyle = withAlpha(C.main, 0.8); line('h68'); line('l68');
        ctx.lineWidth = 2; ctx.strokeStyle = C.main; line('c');
        // target marker: a bracket over the wide range with a dot on the centre
        const yc = y(d.end.c), y9h = y(d.end.h90), y9l = y(d.end.l90);
        if (yc != null && y9h != null && y9l != null) {
          ctx.lineWidth = 2; ctx.strokeStyle = C.main; ctx.beginPath(); ctx.moveTo(xe, y9h); ctx.lineTo(xe, y9l); ctx.stroke();
          ctx.beginPath(); ctx.arc(xe, yc, 4, 0, 2 * Math.PI); ctx.fillStyle = C.main; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = C.panel; ctx.stroke();
          // labels: target day above the fan, "Now" at the bottom of the divider
          ctx.font = `600 11px ${C.font}`; ctx.textBaseline = 'bottom'; ctx.lineJoin = 'round';
          const y6h = y(d.end.h68), lbl = d.targetShort, rx = Math.min(xe - 6, mediaSize.width - 4), ly = Math.max(14, (y6h ?? y9h) - 6);
          ctx.textAlign = 'right'; ctx.lineWidth = 3; ctx.strokeStyle = C.panel; ctx.strokeText(lbl, rx, ly); ctx.fillStyle = C.main; ctx.fillText(lbl, rx, ly); ctx.textAlign = 'left';
        }
        ctx.font = `500 10px ${C.font}`; ctx.textBaseline = 'bottom';
        const nw = ctx.measureText('Now').width; ctx.lineWidth = 3; ctx.strokeStyle = C.panel; ctx.strokeText('Now', x0 - nw / 2, mediaSize.height - 4); ctx.fillStyle = C.muted; ctx.fillText('Now', x0 - nw / 2, mediaSize.height - 4);
        ctx.restore();
      });
    }
  }
  function drawFcKey(F) {
    const box = $('pc-fckey'); if (!box) return;
    box.replaceChildren(); box.hidden = !F || !PC_SHOW.fc;
    if (!F) return;
    const pct = (v) => sp(100 * (v / F.L0 - 1));
    const bias = DATA.forecast.bias, col = F.colorVar;
    const mk = (tag, cls, text, ...kids) => { const n = el(tag, cls ? { class: cls } : {}, text); n.append(...kids); return n; };
    const b = el('span', {}, bias); b.style.color = `var(${col})`;
    const head = mk('p', 'pc-fck-h', null, el('b', {}, `${H}-day forecast`), ` to ${F.target} · `, b);
    const sw = (kind) => { const s1 = el('i', { class: 'pc-fck-sw ' + kind }); s1.style.setProperty('--c', `var(${col})`); return s1; };
    const item = (kind, name, val, sub) => mk('span', 'pc-fck-i', null, sw(kind), name + ' ', el('b', {}, val), ...(sub ? [el('span', { class: 'pc-fck-s' }, ' ' + sub)] : []));
    const row = mk('div', 'pc-fck-r', null,
      item('c', 'Centre', fmtNum(F.end.c, DEC), pct(F.end.c)),
      item('r68', 'Likely', `${fmtNum(F.end.l68, DEC)} – ${fmtNum(F.end.h68, DEC)}`, '68% of closes'),
      item('r90', 'Wide', `${fmtNum(F.end.l90, DEC)} – ${fmtNum(F.end.h90, DEC)}`, '90%'));
    box.append(head, row);
    if (F.stretched) box.append(el('p', { class: 'pc-fck-n' }, `The fan is drawn wider than ${H === 1 ? 'one day' : H + ' days'} would take on this scale so it can be read; the time axis stops at "Now".`));
    if (F.squeezed) box.append(el('p', { class: 'pc-fck-n' }, 'Right of "Now" the time axis is squeezed so the whole forecast fits; switch to 1M or longer to see it day by day.'));
  }
  function pcSetVisibility() {
    const v = (k, on) => { if (PC.s[k]) PC.s[k].applyOptions({ visible: !!on }); };
    v('ma20', PC_SHOW.ma20); v('ma50', PC_SHOW.ma50); v('ma200', PC_SHOW.ma200);
    ['bbU', 'bbL', 'bbM'].forEach((k) => v(k, PC_SHOW.bb));
    if (PC.fan) PC.fan.show(!!PC_SHOW.fc);
    if ($('pc-fckey')) $('pc-fckey').hidden = !PC_SHOW.fc || !PC.fanData;
    $('pc-rsi-box').hidden = !PC_SHOW.rsi; $('pc-macd-box').hidden = !PC_SHOW.macd;
    document.querySelectorAll('#pc-tools button').forEach((b) => b.setAttribute('aria-pressed', String(!!PC_SHOW[b.dataset.k])));
    document.querySelectorAll('#pc-tf button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tf === PC_TF)));
  }
  function pcRange() {
    if (!PC.main || !PC.n) return;
    if (INTRA[PC_TF]) { PC.main.timeScale().fitContent(); return; }
    const to = PC.n - 1 + PC.future + 2;
    const from = Math.max(-1, PC.n - (TF_BARS[PC_TF] || 130));
    PC.main.timeScale().setVisibleLogicalRange({ from, to });
  }
  const INTRA = { '1D': { ms: 24 * 36e5, bucket: 15 * 60e3, name: '15-minute' }, '1W': { ms: 7 * 864e5, bucket: 60 * 60e3, name: '1-hour' } };
  function intradayRows(samples, cfg) {
    const pts = (samples || []).filter((q) => q && q[1] > 0);
    if (!pts.length) return [];
    const lastT = pts[pts.length - 1][0], buckets = new Map();
    let prev = null;
    for (const s of pts) {
      const [t, c, sh, sl] = s, was = prev; prev = s;
      if (lastT - t > cfg.ms) continue;
      const k = Math.floor(t / cfg.bucket) * cfg.bucket;
      let b = buckets.get(k);
      if (!b) buckets.set(k, b = { k, open: c, high: c, low: c, close: c });
      else { b.high = Math.max(b.high, c); b.low = Math.min(b.low, c); b.close = c; }
      // A sample also carries the session's high and low so far. If one of them moved since the previous sample
      // (same session, at most ~15 minutes earlier), that extreme was traded in between: draw it as this candle's wick.
      if (sh > 0 && sl > 0 && was && was[2] > 0 && was[3] > 0 && t - was[0] <= 16 * 60e3 && sh >= was[2] && sl <= was[3]) {
        if (sh > was[2] && sh < c * 1.25) b.high = Math.max(b.high, sh);
        if (sl < was[3] && sl > c * 0.8) b.low = Math.min(b.low, sl);
      }
    }
    // the chart library draws in UTC; shift so the axis shows this browser's local time
    return [...buckets.values()].sort((x, y) => x.k - y.k)
      .map((r) => ({ time: Math.round(r.k / 1000 - new Date(r.k).getTimezoneOffset() * 60), open: r.open, high: r.high, low: r.low, close: r.close, k: r.k }));
  }
  function pcUpdate() {
    if (pcView() !== 'forecast') return;
    if (!LWC) { $('pc-main').textContent = 'The chart library did not load. Reload the page to try again.'; return; }
    const p = DATA.price, f = DATA.forecast, id = DATA.meta?.id || 'NATGAS';
    const intra = INTRA[PC_TF] || null, mode = intra ? PC_TF : 'daily';
    const bars = (p.daily || []).filter((b) => b.c != null);
    if (!bars.length) return;
    const rebuild = !PC.main || PC.themeKey !== cssVar('--bg') || PC.mode !== mode;
    const keepRange = !rebuild && PC.key === id && PC.h === H ? PC.main.timeScale().getVisibleLogicalRange() : null;
    if (rebuild) { pcBuild(); PC.mode = mode; PC.main.applyOptions({ timeScale: { timeVisible: !!intra, secondsVisible: false } }); }
    let rows, labelOf;
    const note = $('pc-note');
    if (intra) {
      rows = intradayRows(p.intraday, intra);
      const fmtT = (ms) => new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
      labelOf = (r) => fmtT(r.k);
      const span = p.intraday && p.intraday.length ? p.intraday[p.intraday.length - 1][0] - p.intraday[0][0] : 0;
      note.hidden = false;
      note.textContent = rows.length < 4
        ? `${intra.name} candles appear as the server records prices (every few minutes while the market is open). Not enough yet for this view, so check back shortly.`
        : `${intra.name} candles built from the prices recorded every few minutes${rows[0] ? ` since ${fmtT(rows[0].k)}` : ''}. New session highs and lows are drawn as wicks; other moves between recordings are not captured.${PC_TF === '1W' && span < 6 * 864e5 ? ' The week view fills in over the coming days.' : ''}`;
    } else {
      note.hidden = true;
      const okv = (v, c) => (v != null && v > c * 0.5 && v < c * 2 ? v : null); // ignore zero / broken ticks
      rows = bars.map((b) => { const o = okv(b.o, b.c) ?? b.c; return { time: b.date, open: o, high: Math.max(okv(b.h, b.c) ?? b.c, o, b.c), low: Math.min(okv(b.l, b.c) ?? b.c, o, b.c), close: b.c }; });
      const lastRow = rows[rows.length - 1];
      if (p.last != null) { lastRow.close = p.last; lastRow.high = Math.max(lastRow.high, p.last); lastRow.low = Math.min(lastRow.low, p.last); }
      labelOf = (r) => dayName(r.time);
    }
    const closes = rows.map((r) => r.close), times = rows.map((r) => r.time);
    const fan = rows.length ? fanSlots(rows, intra, p, f) : null;
    const ws = fan ? fan.ws : [];
    const asLine = (arr) => arr.map((v, i) => (v == null ? { time: times[i] } : { time: times[i], value: v })).concat(ws);
    PC.s.candles.applyOptions({ priceFormat: { type: 'price', precision: DEC, minMove: 1 / 10 ** DEC } });
    PC.s.candles.setData(rows.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })).concat(ws));
    const ma20 = IND.sma(closes, 20), ma50 = IND.sma(closes, 50), ma200 = IND.sma(closes, 200), bb = IND.bb(closes), rsi = IND.rsi(closes), mac = IND.macd(closes);
    PC.s.ma20.setData(asLine(ma20)); PC.s.ma50.setData(asLine(ma50)); PC.s.ma200.setData(asLine(ma200));
    PC.s.bbU.setData(asLine(bb.up)); PC.s.bbL.setData(asLine(bb.lo)); PC.s.bbM.setData(asLine(bb.mid));
    PC.s.rsi.setData(asLine(rsi));
    PC.s.macd.setData(asLine(mac.line)); PC.s.sig.setData(asLine(mac.sig));
    const upC = CANDLE_UP, dnC = CANDLE_DOWN;
    PC.s.hist.setData(mac.hist.map((v, i) => (v == null ? { time: times[i] } : { time: times[i], value: v, color: v >= 0 ? upC : dnC })).concat(ws));
    // forecast fan (every view): from the latest price to the target close, same numbers as the forecast card
    PC.fanData = fan;
    PC.fan.set(fan ? { ...fan, start: rows.length - 1 } : null);
    drawFcKey(fan);
    // legend lookup
    const map = new Map();
    rows.forEach((r, i) => map.set(String(r.time), { label: labelOf(r), o: r.open, h: r.high, l: r.low, c: r.close, chg: i ? 100 * (r.close / rows[i - 1].close - 1) : null, ma20: ma20[i], ma50: ma50[i], ma200: ma200[i], bbU: bb.up[i], bbL: bb.lo[i], rsi: rsi[i], macd: mac.line[i], sig: mac.sig[i] }));
    if (times.length) map.set('__last', map.get(String(times[times.length - 1])));
    PC.legendMap = map;
    PC.n = rows.length; PC.future = fan ? fan.span : 0; PC.key = id; PC.h = H;
    pcSetVisibility();
    if (keepRange) PC.main.timeScale().setVisibleLogicalRange(keepRange); else pcRange();
    pcLegend(null);
    applyExtraLines();
  }
  document.querySelectorAll('#pc-tf button').forEach((b) => b.addEventListener('click', () => { const was = INTRA[PC_TF] ? PC_TF : 'daily'; PC_TF = b.dataset.tf; keep('pc-tf', PC_TF); const now = INTRA[PC_TF] ? PC_TF : 'daily'; if (DATA) { pcUpdate(); if (was === now) pcRange(); } }));
  document.querySelectorAll('#pc-tools button').forEach((b) => b.addEventListener('click', () => { PC_SHOW[b.dataset.k] = !PC_SHOW[b.dataset.k]; keep('pc-show', PC_SHOW); pcSetVisibility(); pcLegend(null); }));

  // ---------- chart views + live chart (TradingView Advanced Chart widget: free, no key, data included) ----------
  let PC_VIEW = store('pc-view', 'live'); if (!['live', 'forecast'].includes(PC_VIEW)) PC_VIEW = 'live';
  function pcView() { return document.body.classList.contains('nodata') ? 'live' : PC_VIEW; }
  function setView() {
    const v = pcView(), c = $('pc-card');
    c.classList.toggle('view-live', v === 'live'); c.classList.toggle('view-forecast', v === 'forecast');
    document.querySelectorAll('#pc-view button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
  }
  document.querySelectorAll('#pc-view button').forEach((b) => b.addEventListener('click', () => {
    PC_VIEW = b.dataset.v; keep('pc-view', PC_VIEW); setView();
    if (pcView() === 'live') tvUpdate(); else if (DATA && DATA.price) requestAnimationFrame(pcUpdate);
  }));
  // TradingView names for the markets on the watchlist. Futures (NYMEX, ICE) are not in the free widget, so commodities and indices use CFD symbols.
  const TV_EXCH = { NASDAQ: 'NASDAQ', NYSE: 'NYSE', 'NYSE ARCA': 'AMEX', 'NYSE AMERICAN': 'AMEX', AMEX: 'AMEX', CBOE: 'CBOE', BATS: 'CBOE', OTC: 'OTC', XETR: 'XETR', XETRA: 'XETR', LSE: 'LSE', EURONEXT: 'EURONEXT', BVB: 'BVB', SIX: 'SIX', TSX: 'TSX', TSXV: 'TSXV', BME: 'BME', ASX: 'ASX', HKEX: 'HKEX', NSE: 'NSE', BSE: 'BSE' };
  const TV_MAP = { 'XAU/USD': 'OANDA:XAUUSD', 'XAG/USD': 'OANDA:XAGUSD', 'XPT/USD': 'OANDA:XPTUSD', 'XPD/USD': 'OANDA:XPDUSD', HG1: 'OANDA:XCUUSD', 'WTI/USD': 'TVC:USOIL', 'XTI/USD': 'TVC:USOIL', 'BRENT/USD': 'TVC:UKOIL', 'XBR/USD': 'TVC:UKOIL', 'NG/USD': 'OANDA:NATGASUSD',
    SPX: 'FOREXCOM:SPXUSD', NDX: 'FOREXCOM:NSXUSD', DJI: 'FOREXCOM:DJI', GDAXI: 'INDEX:DEU40', FTSE: 'FOREXCOM:UKXGBP', N225: 'INDEX:NKY' };
  function tvDefault(m) {
    if (!m) return '';
    if (m.tv) return String(m.tv);
    if (m.id === 'NATGAS') return 'OANDA:NATGASUSD';
    if (m.id === 'BRENT') return 'TVC:UKOIL';
    const sym = String(m.symbol || '').toUpperCase().trim();
    if (!sym) return '';
    if (TV_MAP[sym]) return TV_MAP[sym];
    const pair = sym.match(/^([A-Z0-9]+)\/([A-Z0-9]+)$/);
    if (pair) {
      const [, b, q] = pair;
      if (m.category === 'crypto') return `BINANCE:${b}${q === 'USD' ? 'USDT' : q}`;
      if (m.category === 'fx') return `FX_IDC:${b}${q}`;
      if (m.category === 'metal') return `OANDA:${b}${q}`;
      return b + q;
    }
    if (!/^[A-Z0-9.\-]+$/.test(sym)) return '';
    const ex = TV_EXCH[String(m.exchange || '').toUpperCase()];
    return ex ? `${ex}:${sym}` : sym;
  }
  const TV_OVR = store('tv-sym', {}); // per-market symbol typed by the user
  const tvMeta = () => (DATA && DATA.meta) || (INDEX && INDEX.markets.find((m) => m.id === CUR_ID)) || { id: CUR_ID };
  const tvSymbolFor = (m) => TV_OVR[m.id] || tvDefault(m);
  const isLight = () => { const c = (rgba('--bg').match(/[\d.]+/g) || [0, 0, 0]).map(Number); return (c[0] + c[1] + c[2]) / 3 > 128; };
  let TV_KEY = '';
  function tvUpdate() {
    const m = tvMeta(), sym = tvSymbolFor(m), box = $('tv-box');
    if (document.activeElement !== $('tv-input')) $('tv-input').value = sym;
    $('tv-reset').hidden = !TV_OVR[m.id];
    if (pcView() !== 'live') return;
    const theme = isLight() ? 'light' : 'dark';
    const key = `${sym}|${theme}`;
    if (key === TV_KEY && box.firstChild) return;
    TV_KEY = key; box.replaceChildren();
    if (!sym) { box.append(el('p', { class: 'note', style: 'padding:16px' }, 'No TradingView symbol is known for this market yet. Type one below (for example NASDAQ:AAPL, OANDA:XAUUSD, FX_IDC:EURUSD) and press Apply.')); return; }
    let tz = 'Etc/UTC'; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || tz; } catch { /* keep UTC */ }
    const wrap = el('div', { class: 'tradingview-widget-container' });
    wrap.append(el('div', { class: 'tradingview-widget-container__widget' }));
    const sc = document.createElement('script');
    sc.type = 'text/javascript'; sc.async = true;
    sc.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    sc.text = JSON.stringify({ autosize: true, symbol: sym, interval: '60', timezone: tz, theme, style: '1', locale: 'en', allow_symbol_change: true, withdateranges: true, hide_side_toolbar: false, save_image: false, calendar: false, details: false, hotlist: false, studies: ['STD;RSI'], support_host: 'https://www.tradingview.com' });
    sc.addEventListener('error', () => { box.replaceChildren(el('p', { class: 'note', style: 'padding:16px' }, 'The TradingView chart could not load (blocked by the network or an ad blocker). The Forecast view still works.')); TV_KEY = ''; });
    wrap.append(sc); box.append(wrap);
  }
  $('tv-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const m = tvMeta(), v = $('tv-input').value.trim().toUpperCase();
    if (!/^[A-Z0-9_.:!&\-]{1,40}$/.test(v)) { $('tv-input').focus(); return; }
    if (v === tvDefault(m)) delete TV_OVR[m.id]; else TV_OVR[m.id] = v;
    keep('tv-sym', TV_OVR); $('tv-input').blur(); tvUpdate();
  });
  $('tv-reset').addEventListener('click', () => { delete TV_OVR[tvMeta().id]; keep('tv-sym', TV_OVR); $('tv-input').blur(); tvUpdate(); });

  // ---------- scheduled events + economic calendar ----------
  const evWhen = (e) => (e.allDay ? dayName(e.date) : new Date(e.at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
  function drawEvents(h) {
    const evs = DATA.events || [], line = $('fc-events');
    const hit = evs.filter((e) => (h.events || []).includes(e.id) && e.date <= h.targetDate);
    line.hidden = !hit.length;
    if (hit.length) line.textContent = `Before this target close: ${hit.map((e) => `${e.name} (${evWhen(e)}${e.note && e.id !== 'earnings' ? `, ${e.note.charAt(0).toLowerCase()}${e.note.slice(1)}` : ''})`).join(' · ')}. ${hit.some((e) => e.id === 'earnings') ? 'The ranges do not include the earnings move, which can be several times a normal day.' : 'Scheduled releases can move the price sharply within minutes.'}`;
    const em = DATA.meta && DATA.meta.earnings, earn = em && em.date;
    $('ev-note').textContent = (evs.length ? 'Known releases for this market in the next 9 days:' : 'No scheduled release is known for this market in the next 9 days.') + (earn && !evs.some((e) => e.id === 'earnings') ? ` Next earnings report expected ${dayName(earn)}.` : em && em.pending && !earn ? ' The next earnings date has not been announced yet.' : '');
    $('ev-list').replaceChildren(...evs.map((e) => { const li = el('li'); li.append(el('span', { class: 'when' }, evWhen(e)), el('span', {}, e.name)); if (e.note) li.append(el('span', { class: 'nt' }, e.note)); return li; }));
    calUpdate();
  }
  let CAL_KEY = '';
  // TradingView rates the weekly EIA reports as low importance, so the "Main" view (medium and high) never shows them.
  // Energy markets open on "All US" so the gas storage and oil reports are in the calendar; the choice is kept per kind of market.
  const calKind = () => ((DATA && DATA.meta) ? DATA.meta.category : 'energy') === 'energy' ? 'energy' : 'other';
  const calMode = () => (store('cal-mode', {})[calKind()] || (calKind() === 'energy' ? 'all' : 'main'));
  function calUpdate() { // the calendar loads only when the card is open
    const box = $('cal-box');
    if (!$('cal').open) return;
    const theme = isLight() ? 'light' : 'dark', mode = calMode();
    for (const b of $('cal-mode').querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.mode === mode));
    $('cal-note').textContent = mode === 'all'
      ? 'All United States releases, low importance included (EIA gas storage, EIA oil inventories, rig counts), in your local time.'
      : 'Medium and high importance; United States, euro area, United Kingdom, China, in your local time.';
    const key = theme + ':' + mode;
    if (key === CAL_KEY && box.firstChild) return;
    CAL_KEY = key; box.replaceChildren();
    const wrap = el('div', { class: 'tradingview-widget-container' });
    wrap.append(el('div', { class: 'tradingview-widget-container__widget' }));
    const sc = document.createElement('script');
    sc.type = 'text/javascript'; sc.async = true;
    sc.src = 'https://s3.tradingview.com/external-embedding/embed-widget-events.js';
    sc.text = JSON.stringify({ colorTheme: theme, isTransparent: false, width: '100%', height: '100%', locale: 'en', importanceFilter: mode === 'all' ? '-1,0,1' : '0,1', countryFilter: mode === 'all' ? 'us' : 'us,eu,gb,cn' });
    sc.addEventListener('error', () => { box.replaceChildren(el('p', { class: 'note', style: 'padding:16px' }, 'The calendar could not load (blocked by the network or an ad blocker).')); CAL_KEY = ''; });
    wrap.append(sc); box.append(wrap);
  }
  $('cal-mode').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-mode]'); if (!b) return;
    const m = store('cal-mode', {}); m[calKind()] = b.dataset.mode; keep('cal-mode', m); calUpdate();
  });
  $('cal').open = !!store('cal-open', false);
  $('cal').addEventListener('toggle', () => { keep('cal-open', $('cal').open); calUpdate(); });

  // ---------- timeframes (15 minutes, 1 hour, 1 day) ----------
  // the timeframe reading inside the forecast card: verdict, one arrow per timeframe and what it adds to the lean
  function drawFcTimeframes(f) {
    const t = DATA.mtf, box = $('fc-tf'), sig = (f.signals || []).find((s) => s.id === 'mtf');
    box.hidden = !(t && t.verdict && t.tfs);
    if (box.hidden) return;
    box.replaceChildren();
    const v = t.verdict, top = el('div', { class: 'fc-tf-top' });
    top.append(el('span', {}, 'Timeframes'), el('span', { class: 'bias ' + cls(v.dir) }, v.title));
    const row = el('div', { class: 'fc-tf-row' }), word = { up: '▲ up', down: '▼ down', side: '◆ sideways' }, dirOf = { up: 1, down: -1, side: 0 };
    for (const [k, n] of [['15m', '15 min'], ['1h', '1 hour'], ['1d', '1 day']]) {
      const s = t.tfs[k]; if (!s) continue;
      const it = el('span', { class: s.ready ? cls(dirOf[s.label]) : 'flat' });
      it.append(el('small', {}, n), el('b', { class: 'fc-tf-v' }, s.ready ? word[s.label] : 'building')); // icon and word stay on one line
      row.append(it);
    }
    const w = sig ? sig.weight : t.weight || 0, c = sig ? sig.contribution : 0;
    const p = el('p');
    p.append(document.createTextNode(w > 0
      ? `Counts for ${Math.round(w * 100)}% of the lean: ${c > 0 ? '+' : ''}${c.toFixed(2)} of the combined score ${f.score > 0 ? '+' : ''}${f.score.toFixed(2)}. `
      : (Object.values(t.tfs).some((s) => s && s.ready) ? 'Shown only, not counted in the lean. ' : 'Not counted until the charts have enough bars. ')));
    const a = el('a', { href: '#tf-card' }, 'Patterns and hit rates');
    a.addEventListener('click', (e) => { e.preventDefault(); $('tf-card').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    p.append(a);
    box.append(top, row, p);
  }

  function drawTimeframes() {
    const t = DATA.mtf, card = $('tf-card');
    card.hidden = !(t && t.verdict && t.tfs);
    if (card.hidden) return;
    const v = t.verdict;
    $('tf-verdict').textContent = v.title; $('tf-verdict').className = 'bias ' + cls(v.dir);
    $('tf-text').textContent = v.text;
    const names = { '15m': '15 minutes', '1h': '1 hour', '1d': '1 day' }, step = { '15m': 15 * 60e3, '1h': 36e5 };
    const word = { up: 'Up', down: 'Down', side: 'Sideways' };
    const rate = (r) => `${Math.round(100 * r[0] / r[1])}% of ${r[1]}`;
    // when a pattern was completed: the close of its bar, in this browser's time (the date for daily bars)
    const when = (k, p) => (k === '1d' ? 'on ' + new Date(p.t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
      : 'at ' + new Date(p.t + step[k]).toLocaleString(undefined, Date.now() - p.t > 20 * 36e5 ? { weekday: 'short', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' }));
    const grid = $('tf-grid'); grid.replaceChildren();
    for (const k of ['15m', '1h', '1d']) {
      const s = t.tfs[k]; if (!s) continue;
      // same row as "What the model sees": name · direction, the score on the right, the shared -1..+1 gauge
      const box = el('div', { class: 'tf sig' });
      box.append(sigTop(s.ready ? `${names[k]} · ${word[s.label]}` : names[k], s.ready ? s.score : null, 'Building history'));
      if (s.ready) {
        box.append(scoreGauge(s.score, names[k]));
      }
      box.append(el('div', { class: 'sig-detail' }, s.text || ''));
      if (s.ready) {
        const R = t.rates && t.rates[k], L = t.live && t.live.pat && t.live.pat[k];
        const ul = el('ul', { class: 'tf-pats' });
        for (const p of s.patterns || []) {
          const li = el('li'), key = p.id + (p.dir > 0 ? '+' : '-'), bt = R && R.pat && R.pat[key], lv = L && L[key];
          li.append(el('span', { class: 'chip ' + (p.dir > 0 ? 'up' : 'down') }, p.name));
          let txt = `${when(k, p)}, price ${usd(p.px)}. `;
          txt += bt && bt[1] >= 10 ? `Right ${rate(bt)} earlier times` : bt ? `Seen ${bt[1]} time${bt[1] > 1 ? 's' : ''} before: too few to judge` : 'Not seen before in this history';
          if (lv && lv[1] >= 5) txt += `; since launch ${rate(lv)}`;
          li.append(document.createTextNode(txt + '.')); ul.append(li);
        }
        if (!ul.children.length) ul.append(el('li', {}, 'No pattern in the last few bars.'));
        box.append(ul);
        if (R && R.all && R.all[1] >= 10) box.append(el('div', { class: 'sig-detail' }, `Scored ${R.ahead} later on ${R.bars} bars: all patterns right ${rate(R.all)}${R.call && R.call[1] >= 10 ? `, the up/down reading right ${rate(R.call)}` : ''}. Coin flip: 50%.`));
      }
      grid.append(box);
    }
    const al = t.deep && t.deep.align, alTxt = al && al.d1 && al.d1[1] >= 10 ? ` Replayed together at the daily close since ${dayName(t.deep.from)}, the three pointed the right way for the next close ${rate(al.d1)} times${al.d3 && al.d3[1] >= 10 ? ` and for the close three sessions on ${rate(al.d3)} times` : ''}.` : '';
    $('tf-note').textContent = `Read on every refresh from ${t.source || 'price data'}. Each timeframe gets a score from −1 to +1: half trend (price against its 20- and 50-bar averages, the sequence of highs and lows), 30% momentum (RSI, MACD) and 20% chart patterns. `
      + 'The verdict follows the triple-screen method: the daily chart sets the direction, the 1-hour chart shows the pullback, the 15-minute chart times the turn. '
      + 'The percentages count how often a pattern was followed by a move its way on this market; near 50% means it has been no better than a coin flip here.' + alTxt
      + (t.weight > 0 ? ` This reading counts for ${Math.round(t.weight * 100)}% of the forecast's lean.` : ' This reading does not move the forecast yet: it is scored first, like every other signal (see "What the model sees").');
  }

  // ---------- track record ----------
  function drawTrack() {
    const t = DATA.track, card = $('track-card');
    card.hidden = !t;
    if (!t) return;
    const zero = { n: 0, dirN: 0, dirHit: 0, in68: 0, in90: 0, mae: null, maeNaive: null };
    const L = (t.live && t.live[H]) || zero, B = (t.backtest && t.backtest[H]) || zero;
    const futures = DATA.meta && DATA.meta.provider === 'cnbc' || !DATA.meta;
    const days = `${H} session${H > 1 ? 's' : ''}`;
    const open = (t.open || []).filter((f) => f.h === H).sort((a, b) => (a.target < b.target ? -1 : 1));
    $('track-note').textContent = `How the ${H}-day forecast has done. Published: every trading day at the close the site writes down its forecast and scores it against the close ${days} later${t.since ? ` (logging since ${dayName(t.since)})` : ''}. `
      + `Backtest: the same price signals replayed on the last ${(t.backtest && t.backtest.sessions) || 0} sessions, without news, which cannot be replayed${futures ? '; futures history includes contract-roll jumps' : ''}. `
      + (L.n ? '' : open.length ? `The first published result arrives after the close on ${dayName(open[0].target)}.` : 'The first forecast is logged at the next close.');
    const pct = (a, b) => (b ? Math.round(100 * a / b) + '%' : '—');
    const miss = (x) => (x.n && x.mae != null ? `${x.mae.toFixed(2)}% / ${x.maeNaive.toFixed(2)}%` : '—');
    const st = $('track-stats'); st.replaceChildren();
    // the empty corner cell gets a hidden label for screen readers (el() takes text only, so the span is appended)
    const head = el('tr'), corner = el('th'); corner.append(el('span', { class: 'sr' }, 'Measure')); head.append(corner); [`Published (${L.n})`, `Backtest (${B.n})`, 'Compare with'].forEach((x) => head.append(el('th', {}, x))); st.append(head);
    const row = (label, a, b, ref) => { const tr = el('tr'); const c1 = el('td'), c2 = el('td'); c1.append(el('b', {}, a)); c2.append(el('b', {}, b)); tr.append(el('td', {}, label), c1, c2, el('td', { class: 'ref' }, ref)); st.append(tr); };
    row('Direction right', pct(L.dirHit, L.dirN), pct(B.dirHit, B.dirN), '50% is a coin flip');
    row('Close inside the likely range', pct(L.in68, L.n), pct(B.in68, B.n), '68% when the range is sized right');
    row('Close inside the wide range', pct(L.in90, L.n), pct(B.in90, B.n), '90% when the range is sized right');
    row('Average miss: forecast / no change', miss(L), miss(B), 'The forecast adds value when the first number is smaller');
    const lg = $('track-log'); lg.replaceChildren();
    const done = (t.recent || []).filter((f) => f.h === H).sort((a, b) => (a.target < b.target ? 1 : -1));
    const rows = [...open.slice().reverse(), ...done].slice(0, 8);
    $('track-log-title').hidden = !rows.length; lg.parentNode.hidden = !rows.length;
    if (!rows.length) return;
    const h2 = el('tr'); ['Logged at close', 'Target close', 'From', 'Forecast', 'Likely range', 'Actual', 'Result'].forEach((x) => h2.append(el('th', {}, x))); lg.append(h2);
    for (const f of rows) {
      const tr = el('tr');
      const scored = f.actual != null;
      const res = el('td', { class: 'ref' });
      if (!scored) res.textContent = 'Pending';
      else {
        const flat = f.actual === f.p0 || f.c === f.p0, hit = (f.actual > f.p0) === (f.c > f.p0), inside = f.actual >= f.lo68 && f.actual <= f.hi68;
        if (!flat) res.append(el('span', { class: hit ? 'up' : 'down' }, hit ? 'Right direction' : 'Wrong direction'), document.createTextNode(' · '));
        res.append(el('span', { class: inside ? 'up' : 'down' }, inside ? 'inside range' : 'outside range'));
      }
      tr.append(el('td', {}, dayName(f.d0)), el('td', {}, dayName(f.target)), el('td', {}, usd(f.p0)), el('td', {}, `${usd(f.c)} (${sp(100 * (f.c / f.p0 - 1))})`),
        el('td', {}, `${usd(f.lo68)} – ${usd(f.hi68)}`), el('td', {}, scored ? `${usd(f.actual)} (${sp(100 * (f.actual / f.p0 - 1))})` : '—'), res);
      lg.append(tr);
    }
  }

  // ---------- intraday ----------
  function drawIntraday() {
    const box = $('intra'); box.replaceChildren();
    const p = DATA.price;
    const raw = (p.daily || []).at(-1) || {};
    const okb = (v) => (v != null && raw.c && v > raw.c * 0.5 && v < raw.c * 2 ? v : null);
    const bar = raw.c ? { ...raw, o: okb(raw.o), h: okb(raw.h), l: okb(raw.l) } : {};
    const last = p.last, prev = p.prevClose;
    const lo = Math.min(...[bar.l, last, prev].filter((v) => v != null && isFinite(v)));
    const hi = Math.max(...[bar.h, last, prev].filter((v) => v != null && isFinite(v)));
    const W = Math.max(280, box.clientWidth);
    const up = prev == null || last >= prev;
    const col = up ? 'var(--up)' : 'var(--down)';

    // 1) Day range bar: low ... high, with open, previous settlement and live price marked
    const H1 = 92, padX = 14, y0 = 40;
    const x = (v) => padX + ((v - lo) / Math.max(1e-6, hi - lo)) * (W - 2 * padX);
    const svg = el('svg:svg', { viewBox: `0 0 ${W} ${H1}`, width: '100%' }); box.append(svg);
    svg.append(el('svg:rect', { x: padX, y: y0 - 4, width: W - 2 * padX, height: 8, rx: 4, fill: 'var(--track)' }));
    if (bar.l != null && bar.h != null) svg.append(el('svg:rect', { x: x(bar.l), y: y0 - 4, width: Math.max(2, x(bar.h) - x(bar.l)), height: 8, rx: 4, fill: 'var(--track-strong)' }));
    if (prev != null) {
      svg.append(el('svg:rect', { x: Math.min(x(prev), x(last)), y: y0 - 4, width: Math.abs(x(last) - x(prev)), height: 8, fill: col, 'fill-opacity': '0.55' }));
      svg.append(el('svg:line', { x1: x(prev), x2: x(prev), y1: y0 - 14, y2: y0 + 14, stroke: 'var(--ref)', 'stroke-dasharray': '3 2' }));
    }
    if (bar.o != null) svg.append(el('svg:line', { x1: x(bar.o), x2: x(bar.o), y1: y0 - 9, y2: y0 + 9, stroke: 'var(--tick-open)', 'stroke-width': 2 }));
    svg.append(el('svg:circle', { cx: x(last), cy: y0, r: 7, fill: col, stroke: 'var(--panel)', 'stroke-width': 2 }));
    // labels above (live, prev) and below (low, high, open) with collision avoidance
    const placeRow = (items, y, anchorEdges) => {
      const placed = [];
      for (const it of items) {
        const t = el('svg:text', { x: x(it.v), y, 'text-anchor': 'middle', class: 'tick', fill: it.fill || null, 'font-weight': it.bold ? '700' : null }, it.text);
        svg.append(t);
        let bb = t.getBBox();
        if (bb.x < 0) { t.setAttribute('x', bb.width / 2 + 1); bb = t.getBBox(); }
        if (bb.x + bb.width > W) { t.setAttribute('x', W - bb.width / 2 - 1); bb = t.getBBox(); }
        if (placed.some((q) => !(bb.x + bb.width + 6 < q.x || q.x + q.width + 6 < bb.x))) { t.remove(); continue; }
        placed.push(bb);
      }
    };
    placeRow([
      { v: last, text: 'Now ' + usd(last), fill: col, bold: true },
      ...(prev != null ? [{ v: prev, text: 'Prev ' + usd(prev, 2) }] : [])
    ], y0 - 20);
    placeRow([
      ...(bar.l != null ? [{ v: bar.l, text: 'Low ' + usd(bar.l) }] : []),
      ...(bar.h != null ? [{ v: bar.h, text: 'High ' + usd(bar.h) }] : []),
      ...(bar.o != null ? [{ v: bar.o, text: 'Open ' + usd(bar.o) }] : [])
    ], y0 + 30);

    // 2) Intraday line, only once enough samples exist
    const lastS = (p.intraday || []).at(-1)?.[0] || 0;
    const pts = (p.intraday || []).filter((q) => q && isFinite(q[1]) && lastS - q[0] < 24 * 36e5);
    const span = pts.length > 1 ? pts.at(-1)[0] - pts[0][0] : 0;
    if (pts.length < 6 || span < 30 * 60e3) {
      box.append(el('p', { class: 'note', style: 'margin:8px 0 0' }, 'The intraday line appears once the server has collected about 30 minutes of prices (one point every few minutes while the market is open).'));
      return;
    }
    const Ht = 140, m = 6, rPad = 56;
    let a = Math.min(...pts.map((q) => q[1])), b = Math.max(...pts.map((q) => q[1]));
    const showPrev = prev != null && prev >= a - (b - a) * 0.6 && prev <= b + (b - a) * 0.6;
    if (showPrev) { a = Math.min(a, prev); b = Math.max(b, prev); }
    const pad = (b - a) * 0.12 || 0.01; a -= pad; b += pad;
    const t0 = pts[0][0], t1 = pts.at(-1)[0];
    const xs = (t) => m + ((t - t0) / Math.max(1, t1 - t0)) * (W - m - rPad);
    const ys = (v) => m + (1 - (v - a) / (b - a)) * (Ht - 2 * m - 16);
    const s2 = el('svg:svg', { viewBox: `0 0 ${W} ${Ht}`, width: '100%', style: 'margin-top:8px' }); box.append(s2);
    if (showPrev) {
      s2.append(el('svg:line', { x1: m, x2: W - rPad, y1: ys(prev), y2: ys(prev), stroke: 'var(--ref-soft)', 'stroke-dasharray': '3 3' }));
      s2.append(el('svg:text', { x: W - rPad + 6, y: ys(prev), dy: '0.32em', class: 'tick' }, 'Prev'));
    }
    s2.append(el('svg:path', { d: 'M' + pts.map((q) => `${xs(q[0])},${ys(q[1])}`).join('L'), fill: 'none', stroke: col, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    const lp = pts.at(-1);
    s2.append(el('svg:circle', { cx: xs(lp[0]), cy: ys(lp[1]), r: 3.5, fill: col }));
    const lastY = ys(lp[1]);
    s2.append(el('svg:text', { x: W - rPad + 6, y: Math.abs(lastY - (showPrev ? ys(prev) : -99)) < 13 ? lastY + (lastY < ys(prev) ? -8 : 8) : lastY, dy: '0.32em', class: 'tick', fill: col }, usd(lp[1])));
    // The line covers up to the last 24 hours, so on a market that trades round the clock both ends can show
    // nearly the same clock time (10:40 PM … 10:35 PM). Name the day on each end when they fall on different dates.
    const twoDays = new Date(t0).toDateString() !== new Date(t1).toDateString();
    const fmtT = (t) => new Date(t).toLocaleString(undefined, twoDays ? { weekday: 'short', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' });
    s2.append(el('svg:text', { x: m, y: Ht - 2, class: 'tick' }, fmtT(t0)));
    s2.append(el('svg:text', { x: W - rPad, y: Ht - 2, 'text-anchor': 'end', class: 'tick' }, fmtT(t1)));
    const tip = el('div', { class: 'tip' }); tip.hidden = true; box.append(tip);
    // a guide line and dot mark the point the tip describes, since a finger hides the line under it
    const guide = el('svg:line', { y1: m, y2: Ht - 2 * m - 16 + m, stroke: 'var(--ref-soft)', 'stroke-width': 1, 'stroke-dasharray': '2 2', visibility: 'hidden' });
    const dot = el('svg:circle', { r: 4, fill: col, stroke: 'var(--panel)', 'stroke-width': 1.5, visibility: 'hidden' });
    s2.append(guide, dot);
    chartTip(s2, (ev) => {
      const r = s2.getBoundingClientRect(); const px = (ev.clientX - r.left) * (W / r.width);
      const t = t0 + ((px - m) / (W - m - rPad)) * (t1 - t0);
      const pt = pts.reduce((u, v) => (Math.abs(v[0] - t) < Math.abs(u[0] - t) ? v : u));
      const x = xs(pt[0]);
      guide.setAttribute('x1', x); guide.setAttribute('x2', x); guide.setAttribute('visibility', 'visible');
      dot.setAttribute('cx', x); dot.setAttribute('cy', ys(pt[1])); dot.setAttribute('visibility', 'visible');
      showTip(box, tip, ev, [new Date(pt[0]).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }), usd(pt[1])]);
      return pt[0];
    }, () => { tip.hidden = true; guide.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); });
  }

  // ---------- signals ----------
  // The heading of one reading in "What the model sees": name on the left, the -1..+1 value on the right in its colour.
  // The Timeframes tab uses the same row (sigTop + scoreGauge) so both lists look alike. v = null shows `alt` instead.
  function sigTop(name, v, alt = '') {
    const top = el('div', { class: 'sig-top' });
    top.append(el('span', {}, name), v == null ? el('span', { class: 'flat' }, alt) : el('span', { class: cls(v) }, (v > 0 ? '+' : '') + v.toFixed(2)));
    return top;
  }
  function drawSignals() {
    const f = DATA.forecast;
    $('score-note').textContent = `Combined score ${f.score > 0 ? '+' : ''}${f.score.toFixed(2)} on a −1 (bearish) to +1 (bullish) scale. Daily volatility ${(f.sigmaDaily * 100).toFixed(1)}%.`
      + (f.leanTuned ? ` Weights are self-tuned from the track record (standard weights would give ${f.scoreStd > 0 ? '+' : ''}${f.scoreStd.toFixed(2)}).` : '');
    const box = $('signals'); box.replaceChildren();
    for (const s of f.signals) {
      const row = el('div', { class: 'sig' });
      const top = sigTop(`${s.name} · ${(s.id === 'mtf' || s.id === 'weather') && !s.weight ? 'not counted' : Math.round(s.weight * 100) + '%' + (s.weightStd != null ? ` (learned; standard ${Math.round(s.weightStd * 100)}%)` : '')}`, s.value);
      const bar = scoreGauge(s.value, s.name);
      // RSI: the gauge shows both where RSI sits and whether it counts (the value on the right is what it adds)
      row.append(top, s.gauge ? rsiGauge(s.gauge) : bar, el('div', { class: 'sig-detail' }, s.detail));
      // has this signal earned its weight? right-direction rate in the backtest and in the published log, for the selected horizon
      const tk = DATA.track, bt = tk && tk.backtest && tk.backtest[H] && tk.backtest[H].signals && tk.backtest[H].signals[s.id], lv = tk && tk.live && tk.live[H] && tk.live[H].signals && tk.live[H].signals[s.id];
      const rate = (x) => `${Math.round(100 * x[0] / x[1])}% of ${x[1]}`;
      const parts = [];
      if (s.id === 'news') parts.push('no backtest (old news cannot be replayed)'); else if (s.id === 'weather') parts.push('no backtest (old weather forecasts are not stored)'); else if (bt && bt[1] >= 10) parts.push(`backtest ${s.id === 'mtf' ? '(daily chart only) ' : ''}${rate(bt)}`);
      else if (s.id === 'rsi' && tk && tk.backtest) parts.push(`backtest counted only ${bt ? bt[1] : 0} time${bt && bt[1] === 1 ? '' : 's'}, too few to score`);
      if (lv && lv[1] >= 5) parts.push(`published ${rate(lv)}`); else if (tk) parts.push('published record still building');
      if (tk && parts.length) row.append(el('div', { class: 'sig-detail' }, `Pointed the right way over ${H} session${H > 1 ? 's' : ''}: ${parts.join(' · ')}. 50% is a coin flip.`));
      box.append(row);
    }
  }

  // ---------- gauges: one style for every "where does it sit / which way" bar ----------
  // 10px rounded track, a marker pill at the reading, shaded named zones, scale labels under the track.
  // pos: 0-100 along the track. zones: [[from, to, 'lo'|'hi'|'']]. fill: 'up' | 'down' | 'flat' draws a bar from the
  // centre to the marker (green / red / grey) for readings that go both ways; leave it out for a marker only. labels: [[pos, text, 'end'|'mid'|'']].
  function gauge({ pos, zones = [], fill = '', labels = [], out = false, aria = '' }) {
    const p = Math.min(100, Math.max(0, pos));
    const box = el('div', { class: 'gauge' + (out ? ' out' : ''), role: 'img', 'aria-label': aria });
    const tr = el('div', { class: 'gauge-t' + (fill ? ' mid' : '') });
    for (const [a, b, c] of zones) { const z = el('i', { class: 'z ' + (c || '') }); z.style.left = a + '%'; z.style.width = (b - a) + '%'; tr.append(z); }
    if (fill && Math.abs(p - 50) > 0.05) {
      const f = el('i', { class: 'f ' + fill });
      f.style.left = Math.min(50, p) + '%'; f.style.width = Math.abs(p - 50) + '%'; tr.append(f);
    }
    const mk = el('b'); mk.style.left = p + '%'; tr.append(mk);
    const sc = el('div', { class: 'gauge-s', 'aria-hidden': 'true' });
    for (const [x, t, c] of labels) { const e = el('span', c ? { class: c } : {}, t); e.style.left = x + '%'; sc.append(e); }
    box.append(tr, sc);
    return box;
  }
  // A reading from -1 (bearish) to +1 (bullish): fill from the centre, coloured only when it actually points a way.
  function scoreGauge(v, name, opts = {}) {
    const x = Math.max(-1, Math.min(1, v || 0)), dead = opts.dead || 0;
    return gauge({ pos: 50 + 50 * x, fill: Math.abs(x) > dead ? (x > 0 ? 'up' : 'down') : 'flat',
      labels: opts.labels || [[25, 'bearish', 'end'], [50, '0'], [75, 'bullish', 'end']],
      aria: opts.aria || `${name}: ${x > 0 ? '+' : ''}${x.toFixed(2)} on a −1 (bearish) to +1 (bullish) scale` });
  }
  // RSI on a 0-100 scale: the neutral zone in the middle (counts as 0), the overbought / oversold ends shaded, a marker at
  // today's reading. Built from the forecast's own numbers (gauge: { v, lo, hi }).
  function rsiGauge(g) {
    const out = g.v < g.lo || g.v > g.hi;
    return gauge({ pos: g.v, out, zones: [[0, g.lo, 'lo'], [g.hi, 100, 'hi']],
      labels: [[g.lo / 2, 'oversold', 'end'], [g.lo, String(g.lo)], [(g.lo + g.hi) / 2, 'neutral zone', 'mid'], [g.hi, String(g.hi)], [(100 + g.hi) / 2, 'overbought', 'end']],
      aria: `RSI ${g.v} on a 0 to 100 scale; neutral zone ${g.lo} to ${g.hi}${out ? ', outside it' : ', inside it'}` });
  }

  // ---------- levels ----------
  function drawLevels() {
    const t = $('levels'); t.replaceChildren();
    const last = DATA.price.last;
    const rows = [...DATA.forecast.levels, { label: 'Live price', price: last, kind: 'now' }].sort((a, b) => b.price - a.price);
    for (const l of rows) {
      const tr = el('tr', l.kind === 'now' ? { class: 'now' } : {});
      const k = el('td');
      if (l.kind !== 'now') { const sp1 = el('span', { class: 'k ' + (l.kind === 'support' ? 'up' : 'down') }, l.kind); k.append(sp1); }
      tr.append(el('td', {}, l.label), el('td', { class: 'r' }, usd(l.price)), el('td', { class: 'r flat' }, l.kind === 'now' ? '' : sp(100 * (l.price / last - 1), 1)), k);
      t.append(tr);
    }
  }

  // ---------- news ----------
  // ---------- risk helper ----------
  // XTB contract details. Unconfirmed ones are shown as "to check" until the user confirms them, because brokers
  // differ by up to 30x on lot sizes. NATGAS: from xStation's specification, 12 Nov 2026 (nominal value
  // "Instrument level * 30000", minimum 0.005 lot, maximum 95, leverage 1:10, daily swap long -0.042833% /
  // short -0.021056% of the position value, next rollover 20 Nov 2026). Swaps and rollover dates change: update here.
  const XTB = {
    NATGAS: { sym: 'NATGAS', unit: 'MMBtu', lot: 30000, min: 0.005, step: 0.005, max: 95, margin: 10, sure: true,
      swap: { long: -0.042833, short: -0.021056, asOf: '12 Nov' }, rollovers: ['2026-11-20'] },
    BRENT: { sym: 'OIL', unit: 'barrels', lot: 100, step: 0.01, margin: 10, sure: false }
  };
  function xtbSpec(meta) {
    if (XTB[meta.id]) return XTB[meta.id];
    const c = meta.category;
    if (c === 'equity' || c === 'etf') return { sym: `${meta.symbol}.US`, unit: 'shares', lot: 1, step: 1, margin: 20, sure: true };
    if (c === 'fx') return { sym: (meta.symbol || '').replace('/', ''), unit: 'units', lot: 100000, step: 0.01, margin: /^(EUR|GBP|USD|JPY|CHF|CAD)\/(EUR|GBP|USD|JPY|CHF|CAD)$/.test(meta.symbol || '') ? 3.33 : 5, sure: false };
    if (c === 'crypto') return { sym: (meta.symbol || '').replace('/', ''), unit: 'coins', lot: 1, step: 0.01, margin: 50, sure: false };
    if (c === 'index') return { sym: meta.symbol, unit: 'units', lot: 1, step: 0.01, margin: 5, sure: false };
    return { sym: meta.symbol, unit: 'units', lot: 1, step: 0.01, margin: /XAU|GOLD/i.test(meta.symbol || '') ? 5 : 10, sure: false };
  }
  const rkGet = (k, d) => { try { const v = JSON.parse(localStorage.getItem('rk-' + k)); return v == null ? d : v; } catch { return d; } };
  const rkSet = (k, v) => keep('rk-' + k, v);
  let RK_FX = null; // { date, rates: { EUR, RON } } per 1 USD, ECB reference rates
  function rkLoadFx() {
    const c = rkGet('fx', null);
    if (c && Date.now() - c.at < 12 * 36e5) { RK_FX = c; return; }
    const urls = ['https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,RON', 'https://api.frankfurter.app/latest?from=USD&to=EUR,RON'];
    (async () => {
      for (const u of urls) {
        try { const r = await fetch(u); if (!r.ok) continue; const j = await r.json(); if (j?.rates?.EUR) { RK_FX = { at: Date.now(), date: j.date, rates: j.rates }; rkSet('fx', RK_FX); if (DATA?.price) drawRisk(); return; } } catch { /* next */ }
      }
    })();
  }
  const normCdf = (x) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)); const d = 0.3989423 * Math.exp(-x * x / 2); const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
  function atr14(daily) {
    const bars = daily.slice(0, -1).slice(-60); // completed sessions only
    if (bars.length < 15) return null;
    let a = null;
    for (let i = 1; i < bars.length; i++) {
      const b = bars[i], pc = bars[i - 1].c;
      const h = b.h ?? b.c, l = b.l ?? b.c;
      const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
      a = i <= 14 ? (a ?? 0) + tr / 14 : (a * 13 + tr) / 14;
    }
    return a;
  }
  let RK_ID = null, RK_PCT_OTHER = false;
  const RK_PCTS = ['0.5', '1', '2'];
  // the chip rows mirror the inputs that hold the real values (#rk-pct and the two selects under "More options")
  function rkSyncPicks() {
    const pct = String(Number($('rk-pct').value) || '');
    const other = RK_PCT_OTHER || !RK_PCTS.includes(pct);
    $('rk-pct-pick').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === 'other' ? other : !other && b.dataset.v === pct)));
    $('rk-pct-row').hidden = !other;
    for (const k of ['stop', 'tgt']) {
      const v = $('rk-' + k).value;
      $('rk-' + k + '-pick').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
      $('rk-' + k + '-px').hidden = v !== 'custom';
    }
  }
  function drawRisk() {
    if (!DATA?.price) return;
    const meta = DATA.meta || { id: 'NATGAS', category: 'energy', symbol: 'NG' };
    const id = meta.id || 'NATGAS', spec = xtbSpec(meta), p = DATA.price, f = DATA.forecast;
    const ccy = rkGet('ccy', 'RON');
    const sel = (s, v, d) => { s.value = v; if (s.value !== String(v)) s.value = d; };
    // fill the form when the market changes
    if (RK_ID !== id) {
      RK_ID = id;
      $('rk-bal').value = rkGet('bal', '') ?? '';
      $('rk-ccy').value = ccy;
      $('rk-pct').value = rkGet('pct', 1);
      RK_PCT_OTHER = false;
      const dirSaved = rkGet('dir-' + id, null);
      $('rk-dir').dataset.d = String(dirSaved ?? (f.score < -0.15 ? -1 : 1));
      $('rk-entry').value = '';
      sel($('rk-stop'), rkGet('stop', '1.5'), '1.5');
      $('rk-stop-px').value = '';
      sel($('rk-tgt'), rkGet('tgt', '2'), '2');
      $('rk-tgt-px').value = '';
      $('rk-lot').value = rkGet('lot-' + id, spec.lot);
    }
    rkSyncPicks();
    $('rk-entry').placeholder = fmtNum(p.last, DEC) + ' (live)';
    const lotOk = spec.sure || rkGet('lot-ok-' + id, false);
    $('rk-lot-lbl').textContent = `Units per lot (${spec.unit}) · xStation: ${spec.sym}`;
    const d = Number($('rk-dir').dataset.d) || 1;
    $('rk-dir').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.d) === d)));
    const method = $('rk-stop').value, tMethod = $('rk-tgt').value;
    // currency: prices are in USD (stocks, commodities); currencies are left as quoted
    const quoteUsd = meta.category !== 'fx' || /\/USD$/.test(meta.symbol || '');
    const fxWrap = $('rk-fx-wrap');
    fxWrap.hidden = ccy === 'USD' || !quoteUsd;
    if (!fxWrap.hidden) {
      $('rk-fx-ccy').textContent = ccy;
      const live = RK_FX?.rates?.[ccy];
      const manual = Number(rkGet('fx-' + ccy, 0));
      if (document.activeElement !== $('rk-fx')) $('rk-fx').value = manual || (live ? live.toFixed(4) : '');
      $('rk-fx').title = live ? `ECB reference rate ${RK_FX.date}: ${live.toFixed(4)}` : 'Type the rate if it does not load';
    }
    const fx = ccy === 'USD' || !quoteUsd ? 1 : Number($('rk-fx').value) || null;  // account currency per 1 USD
    const out = (k, v) => { $(k).textContent = v; };
    const lines = $('rk-lines'), info = $('rk-info'); lines.replaceChildren(); info.replaceChildren();
    const order = { bad: 0, warn: 1, '': 2 };
    // "check before you trade": problems first, then plain notes; everything explanatory goes under "How these numbers are worked out"
    const line = (txt, cls = '') => {
      const li = el('li', cls ? { class: cls } : {}, txt); li.dataset.o = order[cls] ?? 2;
      const after = [...lines.children].find((x) => Number(x.dataset.o) > Number(li.dataset.o));
      lines.insertBefore(li, after || null); return li;
    };
    const note = (txt) => { info.append(el('li', {}, txt)); };
    const pctOf = (x) => `${x < 10 ? x.toFixed(1) : Math.round(x)}%`;
    const amt = (usdAmt) => (fx ? `${Math.round(usdAmt * fx).toLocaleString('en-US')} ${ccy === 'USD' ? 'USD' : ccy}` : `$${Math.round(usdAmt).toLocaleString('en-US')}`);
    const money = (usdAmt) => (fx ? `${Math.round(usdAmt * fx).toLocaleString('en-US')} ${ccy}` + (ccy !== 'USD' && quoteUsd ? ` ($${Math.round(usdAmt).toLocaleString('en-US')})` : '') : `$${Math.round(usdAmt).toLocaleString('en-US')}`);
    const money2 = (usdAmt) => { const g = (x) => (Math.abs(x) < 10 ? x.toFixed(2) : Math.round(x).toLocaleString('en-US')); return fx ? `${g(usdAmt * fx)} ${ccy}` : `$${g(usdAmt)}`; };

    const atr = atr14(p.daily || []);
    const typed = Number($('rk-entry').value);
    const entry = typed || p.last;
    let stop = null;
    if (method === 'custom') stop = Number($('rk-stop-px').value) || null;
    else if (method === 'r90') stop = d > 0 ? f.horizons[1].lo90 : f.horizons[1].hi90;
    else if (atr) stop = entry - d * Number(method) * atr;
    const dist = stop != null ? (entry - stop) * d : null;
    // take profit: a multiple of the risk, the model's 3-day range edge or centre, or the user's own price
    let tgt = null;
    if (tMethod === 'custom') tgt = Number($('rk-tgt-px').value) || null;
    else if (tMethod === 'r68') tgt = (d > 0 ? f.horizons[3]?.hi68 : f.horizons[3]?.lo68) ?? null;
    else if (tMethod === 'c3') tgt = f.horizons[3]?.center ?? null;
    else if (dist > 0) tgt = entry + d * Number(tMethod) * dist;
    const tdist = tgt != null ? (tgt - entry) * d : null;
    const bal = Number($('rk-bal').value), pct = Number($('rk-pct').value);
    const lot = Number($('rk-lot').value) || spec.lot;

    // ---- hints under the inputs
    const riskAmt = bal > 0 && pct > 0 ? bal * pct / 100 : null;
    $('rk-pct-hint').textContent = riskAmt ? `= ${Math.round(riskAmt).toLocaleString('en-US')} ${ccy}${pct > 2 ? ' · most traders stay at 1–2%' : ''}` : !(bal > 0) ? 'Enter your balance to see the amount.' : '';
    $('rk-pct-hint').className = 'rk-hint' + (pct > 5 ? ' bad' : pct > 2 ? ' warn' : '');
    const lean = f.score > 0.15 ? 'up' : f.score < -0.15 ? 'down' : null;
    $('rk-dir-hint').textContent = lean ? `The model leans ${lean}${(lean === 'up') === (d > 0) ? '' : ' (the other way)'}. Your call.` : 'The model has no clear lean. Your call.';
    const away = (x) => `${usd(x)} away, ${(100 * x / entry).toFixed(1)}% from the entry`;
    const short = (x) => `${usd(x)} from the entry (${(100 * x / entry).toFixed(1)}%)`;
    const stopName = { 1: '1 normal day', 1.5: '1.5 normal days', 2: '2 normal days', 3: '3 normal days' }[method];
    let sh = '';
    if (stopName && !atr) sh = 'Not enough price history to measure a normal day. Choose "My price".';
    else if (method === 'custom' && !(Number($('rk-stop-px').value) > 0)) sh = `Type the price where you get out${d > 0 ? ' (below the entry)' : ' (above the entry)'}.`;
    else if (dist > 0) sh = `${short(dist)}${stopName ? ` · ${stopName}` : method === 'r90' ? ' · edge of the 1-day 90% range' : ''}`;
    $('rk-stop-hint').textContent = sh;
    let th = '';
    if (tMethod === 'custom' && !(Number($('rk-tgt-px').value) > 0)) th = `Type the price where you take the profit${d > 0 ? ' (above the entry)' : ' (below the entry)'}.`;
    else if (tdist > 0 && dist > 0) th = `${short(tdist)} · wins ${(tdist / dist).toFixed(tdist / dist < 1 ? 2 : 1).replace(/\.0$/, '')}× what you risk${tMethod === 'r68' ? ' · edge of the 3-day range' : tMethod === 'c3' ? ' · model\'s 3-day centre' : ''}`;
    $('rk-tgt-hint').textContent = th;

    // ---- the plan
    const lad = $('rk-ladder');
    lad.classList.toggle('sell', d < 0);
    out('rk-entry-out', usd(entry) + (typed ? '' : ' (live)'));
    out('rk-stop-out', stop != null ? usd(stop) : '—');
    out('rk-tgt-out', tgt != null && tdist > 0 ? usd(tgt) : '—');
    out('rk-ratio', dist > 0 && tdist > 0 ? `win ${(tdist / dist).toFixed(tdist / dist < 1 ? 2 : 1).replace(/\.0$/, '')} : lose 1` : '');
    out('rk-size-verb', d > 0 ? 'Buy' : 'Sell');
    const blank = (msg) => {
      ['rk-size', 'rk-loss', 'rk-margin', 'rk-profit'].forEach((k) => out(k, '—'));
      $('rk-swap-row').hidden = true;
      out('rk-size-sub', msg || '');
      $('rk-result').classList.add('empty');
    };
    $('rk-result').classList.remove('empty');
    $('rk-swap-row').hidden = true;
    if (!lotOk) {
      const li = line(`Check once: in xStation, ${spec.sym} → Specification → "Nominal value of 1 lot" should be price × ${Number(lot).toLocaleString('en-US')}. If not, change it under More options.`, 'warn');
      const b = el('button', { type: 'button' }, 'It matches'); b.addEventListener('click', () => { rkSet('lot-ok-' + id, true); drawRisk(); }); li.append(b);
    }
    if (atr) note(`A normal day: the average daily range (ATR) over the last 14 sessions is ${usd(atr)}, ${(100 * atr / p.last).toFixed(1)}% of the price. Tight, Normal and Wide put the stop 1, 1.5 and 2 of these away.`);
    if (dist == null || !(dist > 0)) {
      blank(stop == null ? 'Choose a stop loss to see the size.' : '');
      if (stop != null) line(d > 0 ? 'For a buy, the stop loss must be below the entry.' : 'For a sell, the stop loss must be above the entry.', 'bad');
      return;
    }
    if (!(bal > 0) || !(pct > 0) || !fx) {
      blank(!(bal > 0) ? 'Enter your account balance below to see how much to trade.' : !fx ? `Enter the USD to ${ccy} rate under More options.` : 'Choose the most you accept to lose.');
      return;
    }
    const riskUsd = (bal * pct / 100) / fx;
    const units = riskUsd / dist;
    const minLot = spec.min ?? spec.step, lotDec = spec.step >= 1 ? 0 : (String(spec.step).split('.')[1] || '').length;
    let lots = Math.round(Math.floor(units / lot / spec.step + 1e-9) * spec.step * 1e6) / 1e6;
    if (lots < minLot) lots = 0;
    const capped = spec.max && lots > spec.max;
    if (capped) lots = spec.max;
    const lotTxt = (x) => spec.step >= 1 ? `${x.toLocaleString('en-US')} ${spec.unit}` : `${x.toFixed(lotDec)} lot${x === 1 ? '' : 's'}`;
    if (pct > 2) line(`The stop loss would cost ${pctOf(pct)} of your account. Most traders risk 1–2% per trade.`, pct > 5 ? 'bad' : 'warn');
    if (lots <= 0) {
      const minLoss = minLot * lot * dist;
      blank('Too small to trade at this stop.');
      out('rk-size', '0');
      line(`Even XTB's smallest size (${lotTxt(minLot)}) would lose ${amt(minLoss)} here (${pctOf(100 * minLoss * fx / bal)}). Use a tighter stop, risk more, or skip it.`, 'bad');
    } else {
      const lossUsd = lots * lot * dist, notional = lots * lot * entry, marginUsd = notional * spec.margin / 100;
      out('rk-size', lotTxt(lots));
      out('rk-size-sub', `${spec.step < 1 ? `${Math.round(lots * lot).toLocaleString('en-US')} ${spec.unit} · ` : ''}in xStation: ${spec.sym}`);
      out('rk-loss', `−${amt(lossUsd)} · ${pctOf(100 * lossUsd * fx / bal)}`);
      out('rk-margin', amt(marginUsd));
      if (tdist > 0) {
        const profitUsd = lots * lot * tdist;
        out('rk-profit', `+${amt(profitUsd)} · ${pctOf(100 * profitUsd * fx / bal)}`);
        note(`In dollars: ${d > 0 ? 'buy' : 'sell'} ${lotTxt(lots)}, lose $${Math.round(lossUsd).toLocaleString('en-US')} at the stop loss, win $${Math.round(profitUsd).toLocaleString('en-US')} at the take profit, margin $${Math.round(marginUsd).toLocaleString('en-US')} (XTB retail margin ${spec.margin}%).`);
      } else out('rk-profit', '—');
      if (marginUsd * fx > bal) line('XTB won\'t open this: the margin is more than your balance. Risk less or use a wider stop.', 'bad');
      if (capped) line(`Capped at XTB's maximum of ${spec.max} lots per position.`, 'warn');
      if (spec.swap) {
        const sw = d > 0 ? spec.swap.long : spec.swap.short, night = notional * sw / 100;
        $('rk-swap-row').hidden = false;
        $('rk-swap-row').firstElementChild.textContent = night < 0 ? 'Overnight cost' : 'Overnight credit';
        out('rk-swap', `${money2(Math.abs(night))} a night`);
        note(`Overnight: XTB swap ${sw}% of the position a day (as of ${spec.swap.asOf}), about ${money2(Math.abs(night) * 7)} a week.`);
      }
      note(`Size of the position: ${money(notional)}, ${(notional * fx / bal).toFixed(1)}× your balance. ${atr ? `A normal day's move (${usd(atr)}) changes it by ${money(lots * lot * atr)}.` : ''}`);
      note(`The size is rounded down to XTB's step of ${lotTxt(spec.step)}, so the loss at the stop is at most what you chose.`);
    }
    // how the stop compares with normal day-to-day noise, from the forecast's daily volatility
    if (f.sigmaDaily) {
      const z = Math.log(1 + dist / entry) / f.sigmaDaily;
      note(`Stop loss ${away(dist)}${atr ? ` (${(dist / atr).toFixed(1)} normal days)` : ''}. The price closes that far against you on about ${Math.round(100 * (1 - normCdf(z)))}% of days; it touches that level during the day more often.`);
      if (z < 1) line('The stop is closer than a normal day\'s move, so everyday ups and downs will likely hit it. Try Normal or Wide.', 'warn');
    }
    // the target: how far, how often a close gets there, and the hit rate needed to come out ahead
    if (tgt != null && !(tdist > 0)) line(tMethod === 'c3' ? 'The model\'s 3-day centre is on the losing side of this entry, so it gives no take profit in this direction. Pick another one.' : d > 0 ? 'For a buy, the take profit must be above the entry.' : 'For a sell, the take profit must be below the entry.', 'bad');
    else if (tdist > 0) {
      const R = tdist / dist, need = 100 / (1 + R);
      let msg = `Take profit ${away(tdist)}. Winning ${R.toFixed(R < 1 ? 2 : 1).replace(/\.0$/, '')}× what you risk means more than ${Math.round(need)}% of trades like this must reach the take profit first to come out ahead, before spread and overnight costs.`;
      if (f.sigmaDaily) {
        const z = Math.log(1 + tdist / entry) / f.sigmaDaily;
        const pc = (x) => (x < 0.01 ? 'under 1' : String(Math.round(100 * x)));
        msg += ` Chance the price closes at or past it, with no direction assumed: ${[1, 3, 5].map((h) => `${h} day${h > 1 ? 's' : ''} ${pc(1 - normCdf(z / Math.sqrt(h)))}%`).join(' · ')}.`;
      }
      note(msg);
      if (R < 1) line('You aim to win less than you risk: you\'d need to be right most of the time.', 'warn');
    }
    // reward compared with risk, using the model's centres for 1, 3 and 5 days
    const rr = [1, 3, 5].map((h) => { const c = f.horizons[h]?.center; return c ? `${h} day${h > 1 ? 's' : ''} ${((c - entry) * d / dist).toFixed(2)}×` : null; }).filter(Boolean);
    if (rr.length) note(`The model's middle forecast, as a multiple of your risk (minus means against you): ${rr.join(' · ')}. The model has shown no reliable sense of direction so far: treat this as background.`);
    const roll = (spec.rollovers || []).find((x) => Date.parse(x + 'T23:59:59Z') >= Date.now());
    if (roll) line(`XTB switches ${spec.sym} to the next contract on ${new Date(roll + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}: the price jumps, so check your stop loss after it.`, 'warn');
    if ((DATA.events || []).some((e) => e.date <= f.horizons[1].targetDate)) line(`Report before the next close (${DATA.events.filter((e) => e.date <= f.horizons[1].targetDate).map((e) => e.name).join(', ')}): the price can jump past your stop.`, 'warn');
    if (!lines.querySelector('.bad, .warn')) line('✓ Nothing unusual.', 'ok');
  }
  ['rk-bal', 'rk-pct', 'rk-entry', 'rk-stop-px', 'rk-tgt-px', 'rk-lot', 'rk-fx'].forEach((k) => $(k).addEventListener('input', () => {
    const v = $(k).value;
    if (k === 'rk-bal') rkSet('bal', v); if (k === 'rk-pct') { rkSet('pct', v); RK_PCT_OTHER = true; }
    if (k === 'rk-lot' && RK_ID) { rkSet('lot-' + RK_ID, Number(v) || null); rkSet('lot-ok-' + RK_ID, true); }
    if (k === 'rk-fx') rkSet('fx-' + $('rk-ccy').value, Number(v) || 0);
    drawRisk();
  }));
  $('rk-ccy').addEventListener('change', () => { rkSet('ccy', $('rk-ccy').value); drawRisk(); });
  // switching to "My price" starts from the price the planner had just worked out
  const rkMethod = (k, v) => {
    const s = $('rk-' + k), px = $('rk-' + k + '-px'), shown = $('rk-' + k + '-out').textContent;
    s.value = v; rkSet(k, v);
    if (v === 'custom' && !px.value && shown !== '—') px.value = shown.replace(/[^0-9.]/g, '');
    drawRisk();
    if (v === 'custom') px.focus();
  };
  $('rk-stop').addEventListener('change', () => rkMethod('stop', $('rk-stop').value));
  $('rk-tgt').addEventListener('change', () => rkMethod('tgt', $('rk-tgt').value));
  for (const k of ['stop', 'tgt']) $('rk-' + k + '-pick').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => rkMethod(k, b.dataset.v)));
  $('rk-pct-pick').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.v === 'other') { RK_PCT_OTHER = true; drawRisk(); $('rk-pct').focus(); $('rk-pct').select(); return; }
    RK_PCT_OTHER = false; $('rk-pct').value = b.dataset.v; rkSet('pct', b.dataset.v); drawRisk();
  }));
  $('rk-dir').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { $('rk-dir').dataset.d = b.dataset.d; if (RK_ID) rkSet('dir-' + RK_ID, Number(b.dataset.d)); drawRisk(); }));
  rkLoadFx();

  // ---------- alerts ----------
  // Telegram switch per market. The page cannot change the repository itself, so the switch opens a pre-filled GitHub issue
  // (like Add / Remove); the watchlist job updates watchlist.json and the next refresh reports the new state back here.
  const TG_PENDING_MIN = 20;
  const tgPend = () => { try { return JSON.parse(localStorage.getItem('tg-pending')) || {}; } catch { return {}; } };
  const tgPendSet = (o) => { try { localStorage.setItem('tg-pending', JSON.stringify(o)); } catch { /* private mode */ } };
  function drawTg() {
    const a = $('tg'), A = DATA && DATA.alerts, id = DATA?.meta?.id || CUR_ID;
    if (!A || !A.telegram) { a.hidden = true; return; } // no bot set up: nothing to switch
    const on = !A.muted, pend = tgPend(), p = pend[id];
    const waiting = p && p.on !== on && Date.now() - p.t < TG_PENDING_MIN * 60e3;
    if (p && !waiting) { delete pend[id]; tgPendSet(pend); }
    const name = id === 'NATGAS' ? 'NATGAS' : DATA.meta?.name || id;
    a.hidden = false;
    a.classList.toggle('pending', !!waiting);
    a.setAttribute('aria-checked', String(waiting ? p.on : on));
    $('tg-lbl').textContent = waiting ? (p.on ? 'Turning on…' : 'Turning off…') : on ? 'Telegram on' : 'Telegram off';
    const want = waiting ? !p.on : !on; // a second click while waiting reverses the request
    a.href = issueUrl(`watchlist: telegram ${want ? 'on' : 'off'} ${id}`, { action: 'telegram', id, telegram: want ? 'on' : 'off' });
    a.title = waiting
      ? `Waiting for GitHub: press Create on the request page if you have not yet. The switch updates on the next refresh after that (about 2 minutes).`
      : `Telegram alerts for ${name} are ${on ? 'on' : 'off'}. Click to turn them ${on ? 'off' : 'on'} (opens a pre-filled request on GitHub: press Create). Alerts keep showing on this page either way.`;
    a.onclick = () => { const q = tgPend(); q[id] = { on: want, t: Date.now() }; tgPendSet(q); setTimeout(drawTg, 0); };
  }

  // ---------- last 24 hours first ----------
  // News and alerts show the last 24 hours; a button under each list shows the older items (alerts go back 7 days).
  // The choice lasts until another market is opened, so the regular refresh does not fold the list back.
  const RECENT_MS = 864e5;
  const isRecent = (t) => { const ms = Date.parse(t); return !Number.isFinite(ms) || Date.now() - ms <= RECENT_MS; };
  const MORE = { id: null, news: false, alerts: false };
  function moreState(key) {
    const id = DATA?.meta?.id || CUR_ID;
    if (MORE.id !== id) { MORE.id = id; MORE.news = false; MORE.alerts = false; }
    return MORE[key];
  }
  function moreRow(list, key, nRecent, nOld, emptyText, redraw) {
    let row = $(list.id + '-more');
    if (!row) {
      row = el('div', { class: 'more-row', id: list.id + '-more' });
      row.append(el('span', { class: 'note' }), el('button', { class: 'btn ghost', type: 'button', 'aria-controls': list.id }));
      list.after(row);
    }
    const [txt, btn] = row.children, open = MORE[key];
    row.hidden = !nOld;
    txt.textContent = !open && !nRecent ? emptyText : '';
    txt.hidden = !txt.textContent;
    btn.textContent = open ? 'Show the last 24 hours only' : `Show ${nOld} older`;
    btn.setAttribute('aria-expanded', String(open));
    btn.onclick = () => { MORE[key] = !MORE[key]; redraw(); btn.focus(); };
  }

  function drawAlerts() {
    drawTg();
    const A = DATA.alerts, list = $('al-list');
    list.replaceChildren();
    const icon = { move: '📈', level: '🧱', flip: '🔄', analyst: '🧠', event: '🗓', step: '', news: '📰', weather: '🌡' };
    const all = (A && A.log) || [], open = moreState('alerts');
    const recent = all.filter((x) => isRecent(x.t));
    const items = open ? all : recent;
    moreRow(list, 'alerts', recent.length, all.length - recent.length, 'No alerts in the last 24 hours.', drawAlerts);
    for (const x of items) {
      const li = el('li');
      li.append(el('span', { class: 'when' }, new Date(x.t).toLocaleString(undefined, { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })), el('span', {}, `${icon[x.type] ?? '•'} ${x.text}`.trim()));
      if (x.link && /^https?:\/\//.test(x.link)) li.lastChild.append(' ', el('a', { href: x.link, target: '_blank', rel: 'noopener noreferrer' }, 'Read'));
      list.append(li);
    }
    const how = 'Alerts cover every 0.5% price move since the previous price alert (▲ / ▼), unusual daily moves, breaks of the 50- and 200-day averages and the 20-session high or low, the model lean flipping between bullish and bearish, the AI analyst switching between bullish and bearish, fresh headlines the AI judges market-moving, and reminders before scheduled reports. Each fires once.';
    $('al-note').textContent = !A ? 'Alerts start with the next refresh.'
      : (all.length ? '' : 'No alerts for this market in the last 7 days. ') + how + (!A.telegram ? ' They can also be sent to Telegram: see the README.' : A.muted ? ' Telegram is switched off for this market (the switch at the top of the page), so they show here only.' : ' They are also sent to Telegram; switch that off for this market at the top of the page.');
  }

  function drawNews() {
    const items = DATA.news.items || [];
    const recent = items.filter((n) => isRecent(n.publishedAt)), open = moreState('news');
    const shown = (open ? items : recent).slice(0, 30);
    const nFull = items.filter((n) => n.read && n.read.status === 'full').length;
    const nPart = items.filter((n) => n.read && n.read.status === 'partial').length;
    const nSum = items.filter((n) => n.read && n.read.status === 'summary').length;
    const nAi = items.filter((n) => n.ai).length, nOff = items.filter((n) => n.ai && n.ai.rel === false).length;
    const sc = DATA.news.scorer;
    const how = nAi
      ? ` ${nAi} stories were scored by an AI model (${(sc && sc.model) || 'gpt-oss on Groq'}) reading the headline, with the keyword score of the article text as a smaller input${nOff ? `; ${nOff === 1 ? '1 story' : nOff + ' stories'} judged not to be about this market ${nOff === 1 ? 'is' : 'are'} greyed out and left out of the forecast` : ''}${nAi < items.length ? '. The rest are scored with keywords until the AI catches up' : ''}.`
      : sc && sc.kind ? ' AI scoring is not available right now, so stories are scored with keywords.' : '';
    $('news-note').textContent = items.length
      ? `${items.length} stories from trusted outlets, fetched ${ago(DATA.news.fetchedAt)}. ${nFull} read in full, ${nPart} partly, ${nSum} paywalled (publisher summary read), the rest blocked to automated readers and scored on the headline only.${how} Tags show how each story was scored for price direction.${open || !recent.length || recent.length === items.length ? '' : ` Showing the ${recent.length === 1 ? 'story' : recent.length + ' stories'} from the last 24 hours.`}`
      : 'No trusted headlines on the last refresh.';
    const ul = $('news'); ul.replaceChildren();
    moreRow(ul, 'news', recent.length, Math.min(items.length, 30) - Math.min(recent.length, 30), 'No stories in the last 24 hours.', () => { drawNews(); document.dispatchEvent(new CustomEvent('mw:news')); });
    for (const n of shown) {
      const li = el('li');
      const href = (n.read && n.read.url) || n.link;
      const a = el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, n.title);
      const meta = el('div', { class: 'meta' });
      const off = n.ai && n.ai.rel === false;
      const tag = off ? ['Not about this market', 'flat'] : n.score > 0.3 ? ['Bullish', 'up'] : n.score < -0.3 ? ['Bearish', 'down'] : ['Neutral', 'flat'];
      const r = n.read || { status: 'headline' };
      const readTxt = r.status === 'full' ? `Full article · ${r.words} words` : r.status === 'partial' ? `Partly read · ${r.words} words` : r.status === 'summary' ? 'Paywalled · summary read' : 'Headline only';
      meta.append(el('span', { class: 'chip ' + tag[1] }, tag[0]));
      if (n.ai) meta.append(el('span', { class: 'aib', title: `Scored by ${n.ai.m || 'AI'}: ${n.ai.s > 0 ? '+' : ''}${n.ai.s} on a -2 to +2 scale` }, 'AI'));
      meta.append(el('span', { class: 'rd rd-' + r.status, title: r.reason || '' }, readTxt), el('span', {}, n.source), el('span', {}, ago(n.publishedAt)));
      // price change since the story was published; a story the price has moved clearly against counts less
      if (n.since != null && !off) meta.append(el('span', { class: 'since' + (n.fade != null ? ' against' : ''), title: n.fade != null ? `The price has moved against this story since it was published, so it counts ${Math.round(100 * n.fade)}% in the news signal` : 'Price change since this story was published' }, `Price since ${n.since > 0 ? '+' : ''}${n.since.toFixed(1)}%${n.fade != null ? ' · already reversed' : ''}`));
      if (off) li.classList.add('off');
      li.append(a, meta);
      if (n.ai && n.ai.why) li.append(el('div', { class: 'kp' }, 'AI: ' + n.ai.why));
      if (r.keyPhrases && r.keyPhrases.length) li.append(el('div', { class: 'kp' }, 'Signals in the text: ' + r.keyPhrases.join(', ')));
      ul.append(li);
    }
  }

  function drawSources() {
    const ul = $('sources'); ul.replaceChildren();
    const ok = DATA.sources.filter((s) => s.ok).length;
    $('src-note').textContent = `${ok} of ${DATA.sources.length} sources answered on the last server refresh (${ago(DATA.generatedAt)}).`;
    for (const s of DATA.sources) ul.append(el('li', s.ok ? {} : { class: 'bad', title: s.error || '' }, s.name + (s.ok ? '' : ' — no answer')));
  }

  // ---------- light / dark theme ----------
  const ICONS = {
    auto: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor"/></svg>',
    light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/></svg>'
  };
  const LABEL = { auto: 'Auto', light: 'Light', dark: 'Dark' };
  let THEME = 'auto'; try { THEME = localStorage.getItem('theme') || 'auto'; } catch { /* storage blocked */ }
  const media = window.matchMedia('(prefers-color-scheme: light)');
  function applyTheme() {
    const root = document.documentElement;
    if (THEME === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', THEME);
    const btn = $('theme');
    btn.innerHTML = ICONS[THEME] + `<span>${LABEL[THEME]}</span>`;
    btn.title = `Theme: ${LABEL[THEME]} (click to change)`;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', getComputedStyle(root).getPropertyValue('--bg').trim() || '#121214');
    render(); // chart area gradients read the theme once per draw
  }
  $('theme').addEventListener('click', () => {
    THEME = { auto: 'light', light: 'dark', dark: 'auto' }[THEME];
    try { localStorage.setItem('theme', THEME); } catch { /* ignore */ }
    applyTheme();
  });
  media.addEventListener?.('change', () => { if (THEME === 'auto') applyTheme(); });
  applyTheme();

  // read a data file with the key this browser already has, never asking for the password (switch health check, Edison Growth extras)
  async function peek(url) {
    const r = await fetchNewest(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = r.j;
    if (j?.enc !== 1) return j;
    const raw = LOCK.raw || storedKey(j.kdf);
    if (!raw) throw new Error('no saved key');
    return openSealed(j, raw);
  }
  window.MW = {
    state: mwState, peek, select: (id) => select(id), openSearch, issueUrl, render: () => render(),
    setLines: (arr) => { EXTRA_LINES = Array.isArray(arr) ? arr : []; applyExtraLines(); },
    refresh, lastFetch: () => lastFetch,
    chartView: () => pcView(), gauge, scoreGauge, fmt: (v, d) => fmtNum(v, d), usd: (v, d) => usd(v, d), ago, dayName, chartTip
  };

  setTabs();
  load();
  setInterval(load, 60 * 1000);
  window.addEventListener('keydown', (e) => { if (e.key === '/' && document.activeElement.tagName !== 'INPUT') { e.preventDefault(); openSearch(); } });
  setInterval(statusLine, 15 * 1000);
  // Coming back to the page (home-screen app reopened, tab shown again, phone unlocked) is handled in pwa.js, which calls refresh().
  // refresh() fetches at once; iOS can wake the app before its connection is ready, so a failed try is repeated a few times.
  let refreshing = null;
  function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      for (let i = 0; i < 4 && !document.hidden; i++) {
        const before = lastFetch;
        await load();
        if (lastFetch !== before || !DATA) break; // fresh data on screen (or a market with no data, where waiting does not help)
        await new Promise((ok) => setTimeout(ok, 1500 * (i + 1)));
      }
    })().finally(() => { refreshing = null; });
    return refreshing;
  }
  window.addEventListener('online', () => refresh());
})();
