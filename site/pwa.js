// Edison Growth as a home-screen app (iPhone, iPad, Android): offline worker + a one-time "Add to Home Screen" hint on iOS Safari.
(function () {
  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => { /* the site works without it */ }); });
  }

  // ---------- fresh on open ----------
  // A home-screen app on iPhone is not reloaded when it is opened again: iOS shows the page exactly as it was left,
  // sometimes hours later. So whenever the page comes back into view:
  //  - away for a few minutes, or a newer version of the site is published: reload the whole page (same market and tab, the
  //    address keeps them), as if the logo had been tapped;
  //  - otherwise: fetch fresh data in place at once.
  const RELOAD_AFTER = 5 * 60 * 1000;
  // Timers stop while the app is in the background, so a long gap between two ticks means it was asleep (even if no event said so).
  let tick = Date.now(), hiddenAt = 0, checking = false;
  setInterval(() => { tick = Date.now(); }, 15000);
  const mine = (name) => { const s = document.querySelector(`script[src^="${name}"]`); return s ? s.getAttribute('src') : null; };
  async function newVersion() {
    try {
      const r = await fetch('./?fresh=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) return false;
      const html = await r.text();
      return ['app.js', 'edison.js', 'layout.js', 'pwa.js'].some((n) => {
        const m = html.match(new RegExp('src="(' + n.replace('.', '\\.') + '[^"]*)"'));
        return m && mine(n) && m[1] !== mine(n);
      });
    } catch (e) { return false; } // offline: keep what is on screen
  }
  const busy = () => { const a = document.activeElement; return a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.id !== 'search'; };
  function reload() {
    // Opening the app again starts on the 1-day forecast, like a fresh launch (the market stays).
    try { history.replaceState(null, '', location.href.replace(/\/[135]d$/, '/1d')); } catch (e) { /* keep the address */ }
    const b = document.getElementById('eg-brand');
    if (b && typeof b.click === 'function') b.click(); else location.reload(); // the logo spins, then reloads
  }
  async function cameBack() {
    if (document.hidden || checking) return;
    checking = true;
    try {
      const now = Date.now();
      const away = Math.max(now - tick, hiddenAt ? now - hiddenAt : 0);
      hiddenAt = 0; tick = now;
      if (away < 20000) return; // a quick glance away (or a click back into the window): the every-minute refresh covers it
      if (away > RELOAD_AFTER && !busy()) { reload(); return; }
      const fresh = window.MW?.refresh?.(); // fetch data now, while the version check runs
      if (!busy() && await newVersion()) { reload(); return; }
      await fresh;
    } finally { checking = false; }
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) hiddenAt = Date.now(); else cameBack(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) cameBack(); }); // brought back from the back-forward cache
  window.addEventListener('focus', () => cameBack());

  const standalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  document.documentElement.classList.toggle('is-app', standalone);

  // iOS has no install prompt, so say how once. Only in Safari on iPhone/iPad (other iOS browsers say "CriOS", "FxiOS"…).
  const ua = navigator.userAgent;
  const ios = /iP(hone|ad|od)/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const safari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua);
  let seen = false; try { seen = localStorage.getItem('app-hint') === 'done'; } catch (e) { /* private mode */ }
  if (standalone || !ios || !safari || seen) return;

  const bar = document.querySelector('.eg-bar');
  if (!bar) return;
  const hint = document.createElement('div');
  hint.className = 'app-hint';
  hint.setAttribute('role', 'note');
  hint.innerHTML =
    '<img src="apple-touch-icon.png" alt="" width="40" height="40">' +
    '<p><b>Install Edison as an app</b><span>Tap <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-label="Share"><path d="M12 15V3M8 7l4-4 4 4"/><path d="M6 11H5v10h14V11h-1"/></svg> Share, then <b>Add to Home Screen</b>. It opens full screen with its own icon.</span></p>' +
    '<button type="button" class="btn icon" aria-label="Hide this tip"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>';
  hint.querySelector('button').addEventListener('click', () => {
    hint.remove();
    try { localStorage.setItem('app-hint', 'done'); } catch (e) { /* this visit only */ }
  });
  bar.after(hint);
})();
