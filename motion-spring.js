// Fyzikalni pruzinovy engine inspirovany b3ll/Motion (stiffness, damping, velocity, interruptibility)
// + automaticka synchronizace nativniho iOS UnionTabView tab baru.
(function () {
  const prefersReduced = () =>
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  class MotionSpring {
    constructor({ value = 1, stiffness = 420, damping = 26, mass = 1, onUpdate } = {}) {
      this.value = value;
      this.target = value;
      this.velocity = 0;
      this.stiffness = stiffness;
      this.damping = damping;
      this.mass = mass;
      this.onUpdate = onUpdate || (() => {});
      this._raf = null;
      this._last = 0;
    }

    to(target, { velocity } = {}) {
      this.target = target;
      if (typeof velocity === 'number') this.velocity = velocity;
      if (prefersReduced()) {
        this.value = target;
        this.velocity = 0;
        this.onUpdate(this.value);
        return;
      }
      if (!this._raf) {
        this._last = performance.now();
        this._raf = requestAnimationFrame((now) => this._step(now));
      }
    }

    _step(now) {
      const dt = Math.min((now - this._last) / 1000, 0.032);
      this._last = now;

      const displacement = this.value - this.target;
      const force = -this.stiffness * displacement - this.damping * this.velocity;
      const accel = force / this.mass;
      this.velocity += accel * dt;
      this.value += this.velocity * dt;

      this.onUpdate(this.value);

      if (Math.abs(this.velocity) < 0.0008 && Math.abs(this.value - this.target) < 0.0008) {
        this.value = this.target;
        this.velocity = 0;
        this.onUpdate(this.value);
        this._raf = null;
        return;
      }
      this._raf = requestAnimationFrame((t) => this._step(t));
    }
  }

  // Interruptible pruzinovy stisk na vsech tlacitkach, pilulkach a kartach
  const PRESS_SELECTOR = [
    '.btn',
    '.qa-btn',
    '.ses-action',
    '.ses-add',
    '.ses-nav-btn',
    '.ses-icon-btn',
    '.wk-ex-head',
    '.wk-set-done',
    '.fls-alt-btn',
    '.fls-shutter',
    '.segment-btn',
    '.meal-card.category-header',
    '.dash-plan-card',
    '.nav-fab',
    '.ses-start-btn'
  ].join(',');

  const springMap = new WeakMap();
  let activeEl = null;

  function getSpring(el) {
    let sp = springMap.get(el);
    if (!sp) {
      sp = new MotionSpring({
        value: 1,
        stiffness: 520,
        damping: 28,
        mass: 1,
        onUpdate: (v) => {
          el.style.transform = Math.abs(v - 1) < 0.0005 ? '' : `scale(${v.toFixed(4)})`;
        }
      });
      springMap.set(el, sp);
    }
    return sp;
  }

  document.addEventListener('pointerdown', (e) => {
    if (window.fitaiUiPrefs && window.fitaiUiPrefs.motionSprings === false) return;
    const el = e.target && e.target.closest ? e.target.closest(PRESS_SELECTOR) : null;
    if (!el || el.disabled) return;
    activeEl = el;
    getSpring(el).to(0.955, { velocity: -0.6 });
  }, { passive: true });

  function releaseActive() {
    if (!activeEl) return;
    const el = activeEl;
    activeEl = null;
    getSpring(el).to(1, { velocity: 1.4 });
  }
  document.addEventListener('pointerup', releaseActive, { passive: true });
  document.addEventListener('pointercancel', releaseActive, { passive: true });

  // Synchronizace nativniho iOS 26 UnionTabView tab baru pres Capacitor bridge.
  // Plugin se do window.Capacitor.Plugins muze injektovat az po nacteni
  // tohoto skriptu, takze init zkousime opakovane (250 ms, max 5 s) a az pak
  // pripadne rezignujeme na nativni bar — webove UI funguje dal bez nej.
  let nativeSyncStarted = false;
  function initNativeTabBarSync(startedAt) {
    if (nativeSyncStarted) return;
    const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.NativeTabBar;
    if (!plugin) {
      const started = startedAt || Date.now();
      if (Date.now() - started < 5000) {
        function retry() { initNativeTabBarSync(started); }
        setTimeout(retry, 250);
      }
      return;
    }
    nativeSyncStarted = true;

    document.body.classList.add('native-tab-bar');

    let lastVisible = null;
    let lastTab = null;

    function sync() {
      const loginActive = document.getElementById('screen-login')?.classList.contains('active');
      const addActive = document.getElementById('screen-add')?.classList.contains('active');
      const flsEl = document.getElementById('fls-sheet');
      const flsOpen = !!(flsEl && (flsEl.classList.contains('open') || flsEl.classList.contains('active')));
      const sesEl = document.getElementById('session-overlay') || document.getElementById('workout-session');
      const sesOpen = !!(sesEl && (sesEl.classList.contains('active') || sesEl.classList.contains('open')));

      // Kouč je plná stránka (#screen-coach, jako Přehled/Plán), ne modál —
      // tab bar na něm proto zůstává viditelný a mapuje se níže na 'coach'.
      const shouldShow = !loginActive && !addActive && !flsOpen && !sesOpen;
      document.body.classList.toggle('session-active', sesOpen);
      document.body.classList.toggle('fls-active', flsOpen);
      if (shouldShow !== lastVisible) {
        lastVisible = shouldShow;
        plugin.setVisible({ visible: shouldShow }).catch(() => {});
      }

      let tab = null;
      if (document.getElementById('screen-dashboard')?.classList.contains('active')) tab = 'dashboard';
      else if (document.getElementById('screen-plan')?.classList.contains('active')) tab = 'plan';
      else if (document.getElementById('screen-coach')?.classList.contains('active')) tab = 'coach';
      else if (document.getElementById('screen-settings')?.classList.contains('active')) tab = 'settings';

      if (tab && tab !== lastTab) {
        lastTab = tab;
        plugin.setActiveTab({ tab }).catch(() => {});
      }
    }

    // Jen 'class': 'style' mění pružiny při každém framiku animace, takže by
    // každá z nich budila sync. I tak slučujeme dávku mutací přes rAF flag
    // na jeden sync za frame.
    let syncScheduled = false;
    function scheduleSync() {
      if (syncScheduled) return;
      syncScheduled = true;
      requestAnimationFrame(() => {
        syncScheduled = false;
        sync();
      });
    }
    const obs = new MutationObserver(scheduleSync);
    obs.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class']
    });
    window.addEventListener('DOMContentLoaded', sync);
    setTimeout(sync, 120);
  }

  window.FitAIMotion = { Spring: MotionSpring };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initNativeTabBarSync);
  } else {
    initNativeTabBarSync();
  }
})();
